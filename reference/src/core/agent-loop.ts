import type { ModelPort } from "../model/model-port.ts";
import type { ApprovalPort, PermissionPolicy } from "../permissions/policy.ts";
import type { Note } from "../storage/note-workspace.ts";
import type { TranscriptStore } from "../storage/transcript-store.ts";
import { createToolRegistry, type ToolRegistry } from "../tools/tool-registry.ts";
import { runTool } from "../tools/tool-runner.ts";
import { readUntilAborted } from "./abort.ts";
import type { AgentEvent, ToolCall, ToolResult } from "./protocol.ts";
import { createSession, type Session } from "./session.ts";

export interface RunTurnInput {
  readonly prompt: string;
  readonly model: ModelPort;
  readonly notes: Readonly<Record<string, Note>>;
  readonly signal: AbortSignal;
  readonly session?: Session;
  readonly registry?: ToolRegistry;
  readonly policy?: PermissionPolicy;
  readonly approval?: ApprovalPort;
  readonly maxModelRounds?: number;
  readonly transcript?: TranscriptStore;
}

export const DEFAULT_MAX_MODEL_ROUNDS = 8;

export async function* runAgentLoop(input: RunTurnInput): AsyncGenerator<AgentEvent> {
  const maxModelRounds = input.maxModelRounds ?? DEFAULT_MAX_MODEL_ROUNDS;
  if (!Number.isSafeInteger(maxModelRounds) || maxModelRounds < 0) {
    throw new RangeError("maxModelRounds 需要非负安全整数。");
  }
  const session = input.session ?? createSession("local");
  const registry = input.registry ?? createToolRegistry([]);
  const settledCalls = new Map<string, { call: ToolCall; result: ToolResult }>();
  const { signal } = input;
  const firstNewMessage = session.messages.length;

  try {
    signal.throwIfAborted();
    session.append({ role: "user", content: input.prompt });

    for (let round = 0; round < maxModelRounds; round++) {
      signal.throwIfAborted();
      let assistantText = "";
      let modelEnded = false;
      const calls = new Map<string, ToolCall>();
      const frames = input.model.stream({
        messages: session.messages,
        toolSchemas: registry.schemas(),
        signal,
      });

      for await (const frame of readUntilAborted(frames, signal)) {
        if (frame.type === "model_end") {
          modelEnded = true;
          break;
        }
        if (frame.type === "text_delta") {
          assistantText += frame.text;
          yield { type: "text_delta", text: frame.text };
        } else if (!calls.has(frame.call.callId)) {
          const id = frame.call.callId;
          calls.set(id, settledCalls.get(id)?.call ?? frame.call);
        }
      }

      signal.throwIfAborted();
      if (!modelEnded) throw new Error("模型流在收到 model_end 前结束。");
      session.append({ role: "assistant", content: assistantText, toolCalls: [...calls.values()] });
      if (calls.size === 0) {
        if (input.transcript !== undefined) {
          await input.transcript.appendTurn(session.id, session.messages.slice(firstNewMessage));
        }
        yield { type: "turn_end", reason: "completed" };
        return;
      }

      for (const call of calls.values()) {
        let result = settledCalls.get(call.callId)?.result;
        if (result === undefined) {
          if (!signal.aborted) yield { type: "tool_requested", call };
          result = await runTool(call, {
            registry,
            policy: input.policy,
            approval: input.approval,
            signal,
          });
          settledCalls.set(call.callId, { call, result });
        }
        session.append({ role: "tool", result });
        yield { type: "tool_result", result };
      }
      signal.throwIfAborted();
    }
    yield { type: "turn_end", reason: "budget_exhausted" };
  } catch (error) {
    if (!signal.aborted) throw error;
    yield { type: "turn_end", reason: "cancelled" };
  }
}
