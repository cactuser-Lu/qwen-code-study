# 第 04 章 · 取消、调用去重与轮次预算

先完成 [第 03 章](03-update-note-approval.md)，确认 `npm run test:chapter-03 -- handlewriting` 通过。本章沿用同一个改标题工具，给模型请求、宿主审批和工具执行传递同一个 `AbortSignal`。

| 情况 | 本章行为 |
| --- | --- |
| 模型流中断 | 丢弃还没收到 `model_end` 的工具批次，结束用户轮。 |
| 等待审批时取消 | 立即结束等待，把调用结算为 `cancelled`。迟到的批准不触发执行。 |
| 工具已启动后取消 | 把 signal 交给工具，并记录实际结算。若已经写入就保留该结果，后续工具不启动。 |
| 重复 `callId` | 同一模型轮取首次出现的调用。跨模型轮重复时复用当前用户轮最初的调用和结果。 |
| 模型轮次耗尽 | 默认最多发起 8 次模型请求，预算 0 不发起任何请求。最后一个获准模型轮的工具批次仍可结算。 |

## 对照上游

本地 Qwen Code 提交 `e24ee67af6` 的 `packages/core/src/core/agent-loop.ts:321、344` 将去重状态传给工具批次，`:357` 按 `maxRounds` 停止当前循环，宿主可继续驱动下一轮。课程将预算定义为整次用户请求的模型请求次数，并把去重状态限定在这个用户轮内。第 05 章再加入会话恢复。

## 动手实现

按顺序新建或整文件替换下面四个文件。现有协议已经有工具状态 `cancelled` 和用户轮终态 `cancelled`、`budget_exhausted`。


### 1. 给等待操作加上取消边界

文件 `handlewriting/src/core/abort.ts`。新建文件。用同一个 signal 竞争外部等待并在退出时移除监听器。把模型流适配为逐帧可取消的迭代器，退出时请求关闭底层迭代器。取消发生后，底层模型仍可能在收尾，用户轮可以先结束。

```ts
export async function waitForAbortable<T>(
  signal: AbortSignal,
  start: () => T | PromiseLike<T>,
): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
  });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return start();
    });
    const result = await Promise.race([work, aborted]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function* readUntilAborted<T>(
  source: AsyncIterable<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  let finished = false;
  try {
    while (true) {
      const next = await waitForAbortable(signal, () => iterator.next());
      if (next.done) {
        finished = true;
        return;
      }
      yield next.value;
    }
  } finally {
    if (!finished && iterator.return) {
      const closing = iterator.return();
      // A provider may still have a pending next(). Its cleanup must not block cancellation.
      void closing.catch(() => undefined);
      if (!signal.aborted) await waitForAbortable(signal, () => closing);
    }
  }
}
```

### 2. 在执行器守住审批与执行之间的边界

文件 `handlewriting/src/tools/tool-runner.ts`。调用入口已经取消时直接返回带原 `callId` 的 `cancelled`。等待审批时使用可取消等待，执行前再次检查 signal。工具一旦开始，继续传递 signal 并等待它的实际结果，已完成的写入会如实记录。

```ts
import type { ToolCall, ToolResult } from "../core/protocol.ts";
import { waitForAbortable } from "../core/abort.ts";
import { createPermissionPolicy, type ApprovalPort, type PermissionPolicy } from "../permissions/policy.ts";
import type { ToolRegistry } from "./tool-registry.ts";

export interface ToolRunnerOptions {
  readonly registry: ToolRegistry;
  readonly policy?: PermissionPolicy;
  readonly approval?: ApprovalPort;
  readonly signal: AbortSignal;
}

const defaultPolicy = createPermissionPolicy();

function cancelled(call: ToolCall): ToolResult {
  return { callId: call.callId, status: "cancelled", message: "工具调用已取消。" };
}

export async function runTool(call: ToolCall, options: ToolRunnerOptions): Promise<ToolResult> {
  if (options.signal.aborted) return cancelled(call);
  const tool = options.registry.get(call.name);
  if (tool === undefined) {
    return { callId: call.callId, status: "error", message: `未知工具 ${call.name}。` };
  }

  try {
    tool.validate(call.arguments);
    const decision = (options.policy ?? defaultPolicy).decide(call);
    if (decision === "deny") {
      return { callId: call.callId, status: "rejected", message: "权限规则禁止执行。" };
    }
    if (decision === "ask") {
      const approval = options.approval;
      if (approval === undefined) {
        return { callId: call.callId, status: "rejected", message: "宿主无法提供审批。" };
      }
      const approved = await waitForAbortable(
        options.signal, () => approval.request(call, options.signal),
      );
      if (!approved) {
        return { callId: call.callId, status: "rejected", message: "宿主拒绝审批。" };
      }
    }

    options.signal.throwIfAborted();
    const output = await tool.execute(call.arguments, options.signal);
    return { callId: call.callId, status: "success", output };
  } catch (error) {
    if (options.signal.aborted) return cancelled(call);
    const message = error instanceof Error ? error.message : String(error);
    return { callId: call.callId, status: "error", message };
  }
}
```

### 3. 在 Agent Loop 去重并限制请求次数

文件 `handlewriting/src/core/agent-loop.ts`。用一张表收集本模型轮的唯一 ID，另一张表保存当前用户轮已经结算的原调用与结果。后续模型轮重复同一 ID 时，沿用原调用与结果。用 `for` 循环把预算放在 `model.stream` 之前。已写入历史的调用都结算，取消后的未启动项由执行器直接标为取消，模型只看到配对完整的历史。

```ts
import type { ModelPort } from "../model/model-port.ts";
import type { ApprovalPort, PermissionPolicy } from "../permissions/policy.ts";
import type { Note } from "../storage/note-workspace.ts";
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
```

### 4. 接上 CLI 的 SIGINT 和预算参数

文件 `handlewriting/src/cli/main.ts`。用一个控制器把 Ctrl+C 转成整个用户轮的取消信号，处理结束后移除监听器。读取 `--max-model-rounds <n>` 并传入核心。耗尽预算时 stderr 给出原因并返回退出码 1，取消时退出码为 130。

```ts
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { DEFAULT_MAX_MODEL_ROUNDS, runAgentLoop } from "../core/agent-loop.ts";
import { createReadNoteModel } from "../model/read-note-scenario.ts";
import { ScriptedModel, type ScriptedRounds } from "../model/scripted-model.ts";
import { createUpdateNoteModel } from "../model/update-note-scenario.ts";
import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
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
  `  --max-model-rounds <n>  每次请求的模型轮数上限（默认 ${DEFAULT_MAX_MODEL_ROUNDS}）`,
].join("\n");

async function main() {
  let args;
  let maxModelRounds = DEFAULT_MAX_MODEL_ROUNDS;
  try {
    args = parseArgs({
      options: {
        help: { type: "boolean" },
        prompt: { type: "string" },
        scenario: { type: "string" },
        approval: { type: "string" },
        "max-model-rounds": { type: "string" },
      },
    }).values;
    if (args.help || process.argv.length === 2) {
      console.log(help);
      return;
    }
    if (!args.prompt?.trim()) throw new Error("请使用 --prompt <text> 提供一段提示词。");
    if (args.scenario !== undefined && args.scenario !== "read-note" && args.scenario !== "update-note") {
      throw new Error("未知 --scenario。");
    }
    if (args.approval !== undefined && (
      args.scenario !== "update-note" || (args.approval !== "approve" && args.approval !== "deny")
    )) {
      throw new Error("仅 update-note 接受 --approval approve 或 --approval deny。");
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
    let model = new ScriptedModel(fixture.model.rounds);
    const tools: Tool[] = [];
    if (args.scenario === "read-note") {
      model = createReadNoteModel();
      tools.push(createReadNoteTool(workspace));
    } else if (args.scenario === "update-note") {
      model = createUpdateNoteModel();
      tools.push(createReadNoteTool(workspace), createUpdateNoteTool(workspace));
    }
    const approval = args.approval === undefined ? undefined : {
      request: async () => args.approval === "approve",
    };

    let hasText = false;
    for await (const event of runAgentLoop({
      prompt: args.prompt,
      model,
      notes: fixture.notes,
      registry: createToolRegistry(tools),
      approval,
      signal: controller.signal,
      maxModelRounds,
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

从项目根目录运行同一个改标题场景。第一条只允许一轮模型请求，第二条留出第二轮响应的预算。

```powershell
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve --max-model-rounds 1
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve --max-model-rounds 2
```

预算为 1 时，工具结果已经入历史，stderr 显示「模型轮次预算已耗尽。」并返回退出码 1。预算为 2 时，模型可以读取回填结果并输出「已更新笔记标题：入职准备清单」，正常退出。完成手写后，把命令中的 `study:reference` 换成 `study:handwriting`。

```powershell
npm run test:chapter-04
npm run test:chapter-04 -- handlewriting
npm run test:chapter-03 -- handlewriting
npm run typecheck
```

本章 7 项验收覆盖 CLI 预算提示、最后一轮的工具结算、零预算和预先取消、模型流停滞、审批等待时取消、工具启动后取消，以及同一 ID 在轮内和跨轮重复。审批测试会挂起宿主决定，取消后验证零写入、旧标题、无第二次模型请求，再放行迟到的批准并重查写入次数。CLI 的审批开关会立即给出决定，等待场景使用这个可控的测试宿主重现。

如果取消后仍有写入，先确认测试取消发生在审批阶段还是工具已经启动。前者应为零写入，后者应检查实际结算和后续调用是否被拦住。如果预算为 1 仍发出了第二次请求，检查计数门槛是否放在调用 `model.stream` 之前。

完成后进入 [第 05 章 · JSONL 会话记录与重启恢复](05-session-transcript.md)。
