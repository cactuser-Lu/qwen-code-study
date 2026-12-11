# 第 07 章 · 单进程事件驱动编排

从 [第 06 章](06-chat-completions-stream.md) 完成后的手写版开始。本章给同一个 Agent 加入两个编排方式。模型轮和工具批次各自负责执行，编排器只决定接下来启动哪个阶段。

```text
loop.started ─────────────→ 模型轮 ─→ model.settled
                              ↑              │ 有工具
                              │              ▼
                   tools.settled ←───── 工具批次
model.settled 无工具 → 完成
下一轮开始前检查取消和预算 → 结束时清理 runId 的队列
```

内部事件只在阶段边界流转。对外仍然按原顺序交付 `text_delta`、`tool_requested`、`tool_result` 和 `turn_end`。工具执行失败仍经工具结果回填，未取消的模型错误继续抛给调用方。

## 对照上游

本地 Qwen Code 提交 `e24ee67af6` 里，`packages/core/src/event-bus/adapter.ts:34` 建立总线路径，`llm.ts:53` 和 `tool.ts:55` 调用共享的模型轮与工具批次，`conversation.ts:125、181` 接收批次完成事件并发布终态。课程用同进程中的队列和生成器表达这些阶段边界，保留串行工具批次和消费者的拉取节奏。

## 动手实现

按顺序新建或完整替换五个手写文件。现有协议、权限执行和模型适配器可以直接复用。


### 1. 提取共享的模型轮和工具批次

文件 `handlewriting/src/core/turn-runtime.ts`。新建文件。将一轮读取、逐块交付、工具调用收集与助手消息追加放进 `runModelRound`，让生成器在结束时返回本轮调用列表。`runToolBatch` 保留已有的审批、取消、去重和结果入历史规则。两个编排器共用这两项操作。

```ts
import type { ModelPort } from "../model/model-port.ts";
import type { ApprovalPort, PermissionPolicy } from "../permissions/policy.ts";
import type { Note } from "../storage/note-workspace.ts";
import type { TranscriptStore } from "../storage/transcript-store.ts";
import { createToolRegistry, type ToolRegistry } from "../tools/tool-registry.ts";
import { runTool } from "../tools/tool-runner.ts";
import { readUntilAborted } from "./abort.ts";
import type { AgentEvent, ToolCall, ToolResult } from "./protocol.ts";
import { createSession, type Session } from "./session.ts";

export type Orchestration = "sequential" | "events";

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
  readonly orchestration?: Orchestration;
}

export interface TurnRuntime {
  readonly input: RunTurnInput;
  readonly session: Session;
  readonly registry: ToolRegistry;
  readonly maxModelRounds: number;
  readonly settledCalls: Map<string, { call: ToolCall; result: ToolResult }>;
}

export const DEFAULT_MAX_MODEL_ROUNDS = 8;

export function createTurnRuntime(input: RunTurnInput): TurnRuntime {
  const maxModelRounds = input.maxModelRounds ?? DEFAULT_MAX_MODEL_ROUNDS;
  if (!Number.isSafeInteger(maxModelRounds) || maxModelRounds < 0) {
    throw new RangeError("maxModelRounds 需要非负安全整数。");
  }
  return {
    input,
    maxModelRounds,
    session: input.session ?? createSession("local"),
    registry: input.registry ?? createToolRegistry([]),
    settledCalls: new Map(),
  };
}

export async function* runModelRound(runtime: TurnRuntime): AsyncGenerator<AgentEvent, ToolCall[]> {
  const { input, session, registry, settledCalls } = runtime;
  const { signal } = input;
  signal.throwIfAborted();
  const frames = input.model.stream({
    messages: session.messages,
    toolSchemas: registry.schemas(),
    signal,
  });
  const calls = new Map<string, ToolCall>();
  let assistantText = "";
  let modelEnded = false;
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
  const toolCalls = [...calls.values()];
  session.append({ role: "assistant", content: assistantText, toolCalls });
  return toolCalls;
}

export async function* runToolBatch(
  runtime: TurnRuntime,
  calls: readonly ToolCall[],
): AsyncGenerator<AgentEvent, void> {
  const { input, session, registry, settledCalls } = runtime;
  const { signal } = input;
  for (const call of calls) {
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
```

### 2. 为每个运行建一个事件队列

文件 `handlewriting/src/core/loop-event-bus.ts`。新建文件。事件携带 `runId`。发布时把事件送入对应的队列，消费时只取自己的队列。关闭时移除整个队列，因此晚到的事件找不到可投递的运行。

```ts
import type { ToolCall } from "./protocol.ts";

export type LoopEvent =
  | { readonly runId: string; readonly type: "loop.started" }
  | { readonly runId: string; readonly type: "model.settled"; readonly calls: readonly ToolCall[] }
  | { readonly runId: string; readonly type: "tools.settled" };

export class LoopEventBus {
  private readonly queues = new Map<string, LoopEvent[]>();

  open(runId: string): void {
    if (this.queues.has(runId)) throw new Error(`运行 ${runId} 已打开。`);
    this.queues.set(runId, []);
  }

  publish(event: LoopEvent): boolean {
    const queue = this.queues.get(event.runId);
    if (queue === undefined) return false;
    queue.push(event);
    return true;
  }

  take(runId: string): LoopEvent | undefined {
    return this.queues.get(runId)?.shift();
  }

  close(runId: string): void {
    this.queues.delete(runId);
  }
}
```

### 3. 让事件决定下一项操作

文件 `handlewriting/src/core/event-driven-loop.ts`。新建文件。用 `loop.started` 和 `tools.settled` 推进到下一模型轮，用 `model.settled` 决定完成或执行工具批次。开始模型轮前检查预算。通过 `yield*` 交付原有事件，消费者拉取下一项时才继续。用 `finally` 清理运行队列。

```ts
import { randomUUID } from "node:crypto";
import { LoopEventBus } from "./loop-event-bus.ts";
import type { AgentEvent, TurnEndReason } from "./protocol.ts";
import { runModelRound, runToolBatch, type TurnRuntime } from "./turn-runtime.ts";

const localBus = new LoopEventBus();

export async function* runAgentLoopOnBus(
  runtime: TurnRuntime,
  bus: LoopEventBus = localBus,
): AsyncGenerator<AgentEvent, TurnEndReason> {
  const runId = randomUUID();
  let requests = 0;
  bus.open(runId);
  try {
    bus.publish({ runId, type: "loop.started" });
    while (true) {
      const event = bus.take(runId);
      if (event === undefined) throw new Error("事件编排缺少下一步。");
      switch (event.type) {
        case "loop.started":
        case "tools.settled": {
          runtime.input.signal.throwIfAborted();
          if (requests >= runtime.maxModelRounds) return "budget_exhausted";
          requests++;
          const calls = yield* runModelRound(runtime);
          bus.publish({ runId, type: "model.settled", calls });
          break;
        }
        case "model.settled":
          if (event.calls.length === 0) return "completed";
          yield* runToolBatch(runtime, event.calls);
          bus.publish({ runId, type: "tools.settled" });
          break;
      }
    }
  } finally {
    bus.close(runId);
  }
}
```

### 4. 保留顺序版并统一轮次入口

文件 `handlewriting/src/core/agent-loop.ts`。顺序分支保持模型轮后接工具批次的循环，事件分支从队列推进。公共入口统一记录用户消息、处理取消和完成后的会话提交，并向 CLI 交付同一套终态。

```ts
import { runAgentLoopOnBus } from "./event-driven-loop.ts";
import type { AgentEvent, TurnEndReason } from "./protocol.ts";
import {
  createTurnRuntime, runModelRound, runToolBatch, type RunTurnInput, type TurnRuntime,
} from "./turn-runtime.ts";

export { DEFAULT_MAX_MODEL_ROUNDS } from "./turn-runtime.ts";
export type { RunTurnInput } from "./turn-runtime.ts";

async function* runSequential(runtime: TurnRuntime): AsyncGenerator<AgentEvent, TurnEndReason> {
  for (let round = 0; round < runtime.maxModelRounds; round++) {
    const calls = yield* runModelRound(runtime);
    if (calls.length === 0) return "completed";
    yield* runToolBatch(runtime, calls);
  }
  return "budget_exhausted";
}

export async function* runAgentLoop(input: RunTurnInput): AsyncGenerator<AgentEvent> {
  const runtime = createTurnRuntime(input);
  const { session } = runtime;
  const { signal, transcript } = input;
  const firstNewMessage = session.messages.length;
  let reason: TurnEndReason;
  try {
    signal.throwIfAborted();
    session.append({ role: "user", content: input.prompt });
    const run = input.orchestration === "events"
      ? runAgentLoopOnBus(runtime)
      : runSequential(runtime);
    reason = yield* run;

    if (reason === "completed" && transcript !== undefined) {
      await transcript.appendTurn(session.id, session.messages.slice(firstNewMessage));
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    reason = "cancelled";
  }
  yield { type: "turn_end", reason };
}
```

### 5. 从 CLI 选择编排方式

文件 `handlewriting/src/cli/main.ts`。加入 `--orchestration sequential|events`，把参数传给 Agent 入口。缺省仍采用顺序版，同一组模型、工具、审批和日志参数可以在两种编排里复用。

```ts
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { DEFAULT_MAX_MODEL_ROUNDS, runAgentLoop } from "../core/agent-loop.ts";
import { createSession } from "../core/session.ts";
import { createChatCompletionsModel } from "../model/chat-completions.ts";
import type { ModelPort } from "../model/model-port.ts";
import { createReadNoteModel } from "../model/read-note-scenario.ts";
import { createRecallNoteModel } from "../model/recall-note-scenario.ts";
import { ScriptedModel, type ScriptedRounds } from "../model/scripted-model.ts";
import { createUpdateNoteModel } from "../model/update-note-scenario.ts";
import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
import { openTranscriptStore } from "../storage/transcript-store.ts";
import { createReadNoteTool } from "../tools/read-note.ts";
import { createToolRegistry, type Tool } from "../tools/tool-registry.ts";
import { createUpdateNoteTool } from "../tools/update-note.ts";

interface OnboardingFixture {
  readonly notes: Readonly<Record<string, Note>>;
  readonly model: { readonly rounds: ScriptedRounds };
}

const variant = new URL("../../", import.meta.url).pathname.split("/").at(-2);
const command = `node ${variant}/src/cli/main.ts`;
const help = [
  `qwen-code-study (${variant})`,
  "",
  "用法",
  `  ${command} --help`,
  `  ${command} --prompt "读取入职笔记"`,
  `  ${command} --prompt "读取入职笔记" --scenario read-note`,
  `  ${command} --prompt "修改入职笔记标题" --scenario update-note [--approval approve|deny]`,
  `  ${command} --prompt "上次标题改成了什么" --scenario recall-note --session <id> --transcript <path>`,
  "  --session <id> --transcript <path>  记录完整轮次，并在下次启动时恢复该会话",
  "  --chat-endpoint <url> --chat-model <name>  使用 Chat Completions 流（默认 study-model）",
  "  --orchestration <sequential|events>  选择顺序或事件驱动编排（默认 sequential）",
  `  --max-model-rounds <n>  每次请求的模型轮数上限（默认 ${DEFAULT_MAX_MODEL_ROUNDS}）`,
].join("\n");

async function main() {
  let args;
  let chatEndpoint: URL | undefined;
  let maxModelRounds = DEFAULT_MAX_MODEL_ROUNDS;
  try {
    args = parseArgs({
      options: {
        help: { type: "boolean" },
        prompt: { type: "string" },
        scenario: { type: "string" },
        approval: { type: "string" },
        session: { type: "string" },
        transcript: { type: "string" },
        "chat-endpoint": { type: "string" },
        "chat-model": { type: "string" },
        orchestration: { type: "string" },
        "max-model-rounds": { type: "string" },
      },
    }).values;
    if (args.help || process.argv.length === 2) {
      console.log(help);
      return;
    }
    if (!args.prompt?.trim()) throw new Error("请使用 --prompt <text> 提供一段提示词。");
    if (args.scenario !== undefined && args.scenario !== "read-note" &&
        args.scenario !== "update-note" && args.scenario !== "recall-note") {
      throw new Error("未知 --scenario。");
    }
    if (args.approval !== undefined && (
      args.scenario !== "update-note" || (args.approval !== "approve" && args.approval !== "deny")
    )) {
      throw new Error("仅 update-note 接受 --approval approve 或 --approval deny。");
    }
    if ((args.session !== undefined || args.transcript !== undefined) &&
        (!args.session?.trim() || !args.transcript?.trim())) {
      throw new Error("--session 和 --transcript 需要同时提供。");
    }
    if (args["chat-endpoint"] !== undefined) {
      chatEndpoint = new URL(args["chat-endpoint"]);
      if (chatEndpoint.protocol !== "http:" && chatEndpoint.protocol !== "https:") {
        throw new Error("--chat-endpoint 需要 HTTP 或 HTTPS URL。");
      }
    }
    if (args["chat-model"] !== undefined && (!chatEndpoint || !args["chat-model"].trim())) {
      throw new Error("--chat-model 需要非空模型名，并与 --chat-endpoint 一起使用。");
    }
    if (args.orchestration !== undefined && args.orchestration !== "sequential" &&
        args.orchestration !== "events") {
      throw new Error("--orchestration 可选 sequential 或 events。");
    }
    const rawBudget = args["max-model-rounds"];
    if (rawBudget !== undefined) {
      maxModelRounds = Number(rawBudget);
      if (!/^\d+$/.test(rawBudget) || !Number.isSafeInteger(maxModelRounds)) {
        throw new Error("--max-model-rounds 需要非负安全整数。");
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${variant}] ${message}\n${help}`);
    process.exitCode = 2;
    return;
  }

  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  try {
    const fixturePath = new URL("../../../fixtures/onboarding.json", import.meta.url);
    const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as OnboardingFixture;
    const workspace = createNoteWorkspace(fixture.notes);
    let model: ModelPort = new ScriptedModel(fixture.model.rounds);
    const tools: Tool[] = [];
    if (args.scenario === "read-note") {
      model = createReadNoteModel();
      tools.push(createReadNoteTool(workspace));
    } else if (args.scenario === "update-note") {
      model = createUpdateNoteModel();
      tools.push(createReadNoteTool(workspace), createUpdateNoteTool(workspace));
    } else if (args.scenario === "recall-note") {
      model = createRecallNoteModel();
    }
    if (chatEndpoint !== undefined) {
      model = createChatCompletionsModel({ endpoint: chatEndpoint, model: args["chat-model"] ?? "study-model" });
    }
    const approval = args.approval === undefined ? undefined : {
      request: async () => args.approval === "approve",
    };
    let transcript;
    let session;
    if (args.transcript !== undefined && args.session !== undefined) {
      transcript = openTranscriptStore(pathToFileURL(args.transcript));
      session = createSession(args.session, await transcript.load(args.session));
    }

    let hasText = false;
    for await (const event of runAgentLoop({
      prompt: args.prompt,
      model,
      notes: fixture.notes,
      session,
      transcript,
      registry: createToolRegistry(tools),
      approval,
      signal: controller.signal,
      maxModelRounds,
      orchestration: args.orchestration,
    })) {
      if (event.type === "text_delta") {
        process.stdout.write(event.text);
        hasText = true;
      } else if (event.type === "turn_end") {
        if (hasText) process.stdout.write("\n");
        if (event.reason === "cancelled") {
          console.error("已取消。");
          process.exitCode = 130;
        } else if (event.reason === "budget_exhausted") {
          console.error("模型轮次预算已耗尽。");
          process.exitCode = 1;
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${variant}] ${message}`);
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
}

await main();
```

## 验收

从项目根目录用同一个批准写入场景运行两种编排。

```powershell
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve --orchestration sequential
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve --orchestration events
```

两次都正常退出并输出「已更新笔记标题：入职准备清单」。完成手写后，把演示命令的脚本名改成 `study:handwriting`，再跑同一套验收。

```powershell
npm run test:chapter-07
npm run test:chapter-07 -- handlewriting
npm run test:chapter-06 -- handlewriting
npm run typecheck
```

本章共有 9 项验收。7 个对比场景分别覆盖批准、拒绝、无审批宿主、等审批时取消、预算耗尽、重复调用和模型报错。每个场景用全新的模型、会话与工作区分别运行两种编排，比较请求内容、审批和事件顺序、终态、写入次数、最终标题以及会话提交。另两项检查交错运行的事件隔离与关闭清理，以及 CLI 两种模式的输出。

等待审批被取消的场景应只有一次模型请求，实际写入次数为 0，且终态为 `cancelled`。预算为 1 的场景仍可结算该批工具，但模型请求数应保持为 1。若两版的请求历史不同，先核对助手调用和结果的入历史时机；若输出顺序不同，检查是否用 `yield*` 边消费边转发了执行单元的事件。

完成本章后，可以在 [第 08 章](08-web-shell-server.md)把事件驱动版 Agent 接入本地 HTTP 服务。
