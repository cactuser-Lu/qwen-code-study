import type { Message, ModelFrame, ToolCall } from "../core/protocol.ts";
import { readSseData } from "./chat-sse.ts";
import type { ModelPort } from "./model-port.ts";

export interface ChatCompletionsOptions {
  readonly endpoint: URL;
  readonly model: string;
  readonly apiKey?: string;
}

function toChatMessage(message: Message) {
  switch (message.role) {
    case "user":
      return message;
    case "assistant":
      return {
        role: "assistant",
        content: message.content,
        ...(message.toolCalls.length > 0 && {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.callId,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.arguments ?? null) },
          })),
        }),
      };
    case "tool":
      return {
        role: "tool",
        tool_call_id: message.result.callId,
        content: JSON.stringify(message.result),
      };
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PendingCall {
  id?: string;
  name?: string;
  arguments: string;
}

function readIdentity(previous: string | undefined, next: unknown): string | undefined {
  if (next === undefined || next === null) return previous;
  if (typeof next !== "string" || !next || (previous !== undefined && next !== previous)) {
    throw new Error("工具调用的 ID 或名称无效。");
  }
  return next;
}

function collectToolDeltas(calls: Map<number, PendingCall>, deltas: unknown) {
  if (!Array.isArray(deltas)) throw new Error("tool_calls 分片格式无效。");
  for (const delta of deltas) {
    if (!isObject(delta) || typeof delta.index !== "number" ||
        !Number.isSafeInteger(delta.index) || delta.index < 0 ||
        (delta.type != null && delta.type !== "function")) {
      throw new Error("工具调用分片无效。");
    }
    const pending = calls.get(delta.index) ?? { arguments: "" };
    pending.id = readIdentity(pending.id, delta.id);
    if (delta.function != null) {
      if (!isObject(delta.function)) throw new Error("工具函数分片无效。");
      pending.name = readIdentity(pending.name, delta.function.name);
      const fragment = delta.function.arguments;
      if (fragment != null) {
        if (typeof fragment !== "string") throw new Error("工具参数分片必须是字符串。");
        pending.arguments += fragment;
      }
    }
    calls.set(delta.index, pending);
  }
}

function completeCalls(calls: Map<number, PendingCall>): ToolCall[] {
  return [...calls.entries()].sort(([a], [b]) => a - b).map(([, pending]) => {
    if (!pending.id || !pending.name) throw new Error("工具调用缺少 ID 或名称。");
    let args: unknown;
    try {
      args = JSON.parse(pending.arguments);
    } catch (cause) {
      throw new Error(`工具调用 ${pending.id} 的参数不是完整 JSON。`, { cause });
    }
    if (!isObject(args)) throw new Error(`工具调用 ${pending.id} 的参数必须是 JSON 对象。`);
    return { callId: pending.id, name: pending.name, arguments: args };
  });
}

export function createChatCompletionsModel(options: ChatCompletionsOptions): ModelPort {
  return {
    async *stream(request): AsyncGenerator<ModelFrame> {
      const response = await fetch(options.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
        },
        redirect: options.apiKey ? "error" : "follow",
        signal: request.signal,
        body: JSON.stringify({
          model: options.model,
          stream: true,
          messages: request.messages.map(toChatMessage),
          ...(request.toolSchemas.length > 0 && {
            tools: request.toolSchemas.map(({ name, description, inputSchema }) => ({
              type: "function",
              function: { name, description, parameters: inputSchema },
            })),
          }),
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Chat Completions 请求失败（HTTP ${response.status}）。`);
      }
      const mediaType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      if (!response.body || mediaType !== "text/event-stream") {
        await response.body?.cancel();
        throw new Error("Chat Completions 响应必须是 SSE 流。");
      }

      const calls = new Map<number, PendingCall>();
      let finishReason: "stop" | "tool_calls" | undefined;
      for await (const data of readSseData(response.body)) {
        request.signal.throwIfAborted();
        if (data === "[DONE]") {
          if (finishReason === "tool_calls" && calls.size > 0) {
            for (const call of completeCalls(calls)) yield { type: "tool_call", call };
          } else if (finishReason !== "stop" || calls.size > 0) {
            throw new Error("Chat Completions 结束状态与工具分片不一致。");
          }
          yield { type: "model_end" };
          return;
        }

        const chunk: unknown = JSON.parse(data);
        if (!isObject(chunk)) throw new Error("Chat Completions 分片无效。");
        if (chunk.error != null) {
          const message = isObject(chunk.error) && typeof chunk.error.message === "string"
            ? chunk.error.message : "未知错误";
          const safeMessage = options.apiKey ? message.replaceAll(options.apiKey, "[已隐藏]") : message;
          throw new Error(`Chat Completions 流错误：${safeMessage}`);
        }
        if (!Array.isArray(chunk.choices)) throw new Error("Chat Completions 分片缺少 choices。");
        if (chunk.choices.length === 0) continue;
        const choice: unknown = chunk.choices[0];
        if (!isObject(choice) || choice.index !== 0 || finishReason !== undefined ||
            !isObject(choice.delta)) {
          throw new Error("Chat Completions choice 分片无效。");
        }
        const delta = choice.delta;
        if (delta.tool_calls != null) collectToolDeltas(calls, delta.tool_calls);
        if (typeof delta.content === "string" && delta.content.length > 0) {
          yield { type: "text_delta", text: delta.content };
        }
        if (choice.finish_reason != null) {
          if (choice.finish_reason !== "stop" && choice.finish_reason !== "tool_calls") {
            throw new Error(`Chat Completions 未正常结束：${String(choice.finish_reason)}。`);
          }
          finishReason = choice.finish_reason;
        }
      }
      throw new Error("Chat Completions 流在收到 [DONE] 前结束。");
    },
  };
}
