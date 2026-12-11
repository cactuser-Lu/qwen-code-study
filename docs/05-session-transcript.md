# 第 05 章 · JSONL 会话记录与重启恢复

先完成 [第 04 章](04-cancellation-and-budget.md)。本章让第一次运行的工具调用、结果和最终回答进入 JSONL，第二次运行能直接用这些消息回答追问。

```text
进程 A   模型调用 → update_note → u1 工具结果 → 最终回答
         └─ 追加一行 { type: "turn_end", sessionId, messages } + LF
进程 B   读取该会话的已提交行 → 初始化 Session → 新问题 + 旧历史进入模型
```

## 提交边界

一条带换行的完整 `turn_end` 记录代表一个已提交的用户轮。记录里包含该轮的用户消息、零个或多个助手工具调用及对应结果，以及最后一条无工具调用的助手消息。读取只采用最后一个换行之前的字节。末尾就算碰巧是一段可解析的 JSON，只要缺少换行，也视为未提交。已提交区域出现坏行则报出行号。

本章的持久化对象是模型会话。新的工作区仍由夹具初始化，历史中的工具结果只作为结构化消息恢复。不同会话 ID 可以共用日志文件，写入顺序由单个写入者管理。

## 对照上游

本地 Qwen Code 提交 `e24ee67af6` 的 `packages/core/src/services/chatRecordingService.ts:3790、4252、4419` 分别记录用户、助手和工具结果，`sessionService.ts:3914` 加载会话，`session-api-history.ts:604` 从会话记录重建模型历史。课程把提交简化为每个用户轮一条 JSONL。

## 动手实现

按顺序新建或整文件替换下面五个手写文件。工具执行器沿用第 04 章的实现。


### 1. 让内存会话接收已恢复的消息

文件 `handlewriting/src/core/session.ts`。在创建时复制历史数组。运行中的追加与模型请求快照继续沿用第 01 章的接口。恢复过程只初始化消息，执行器只处理当前模型流新产出的调用。

```ts
import type { Message } from "./protocol.ts";

export interface Session {
  readonly id: string;
  readonly messages: readonly Message[];
  append(message: Message): void;
}

export function createSession(id: string, history: readonly Message[] = []): Session {
  const messages = [...history];

  return {
    id,
    get messages() {
      return messages.slice();
    },
    append(message) {
      messages.push(message);
    },
  };
}
```

### 2. 用一行 JSONL 提交一个完整用户轮

文件 `handlewriting/src/storage/transcript-store.ts`。验证用户消息、助手调用和工具结果顺序，最后必须有一条不再调用工具的助手消息。把该轮写为一条带有会话 ID 的记录。读取时以最后一个 LF 字节为边界，再解码 UTF-8。下次追加时先移除该边界之后的未提交字节，再追加一条新记录并刷新到文件。

```ts
import { open, readFile, truncate } from "node:fs/promises";
import type { Message } from "../core/protocol.ts";

export interface TranscriptStore {
  appendTurn(sessionId: string, messages: readonly Message[]): Promise<void>;
  load(sessionId: string): Promise<readonly Message[]>;
}

interface TurnRecord {
  readonly type: "turn_end";
  readonly sessionId: string;
  readonly messages: readonly Message[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMessage(value: unknown): value is Message {
  if (!isObject(value)) return false;
  switch (value.role) {
    case "user":
      return typeof value.content === "string";
    case "assistant":
      return typeof value.content === "string" && Array.isArray(value.toolCalls) &&
        value.toolCalls.every((call: unknown) => isObject(call) &&
          typeof call.callId === "string" && typeof call.name === "string" && "arguments" in call);
    case "tool": {
      const result = value.result;
      return isObject(result) && typeof result.callId === "string" && (
        (result.status === "success" && typeof result.output === "string") ||
        ((result.status === "rejected" || result.status === "cancelled" || result.status === "error") &&
          typeof result.message === "string")
      );
    }
    default:
      return false;
  }
}

function isCompletedTurn(value: unknown): value is readonly Message[] {
  if (!Array.isArray(value) || !value.every(isMessage) || value[0]?.role !== "user") {
    return false;
  }
  let index = 1;
  while (index < value.length) {
    const assistant = value[index++];
    if (assistant?.role !== "assistant") return false;
    if (assistant.toolCalls.length === 0) return index === value.length;
    for (const call of assistant.toolCalls) {
      const tool = value[index++];
      if (tool?.role !== "tool" || tool.result.callId !== call.callId) return false;
    }
  }
  return false;
}

function committedBytes(buffer: Buffer): number {
  return buffer.lastIndexOf(0x0a) + 1;
}

async function readTranscript(file: URL): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch (error) {
    if (isObject(error) && error.code === "ENOENT") return Buffer.alloc(0);
    throw error;
  }
}

function isTurnRecord(record: unknown): record is TurnRecord {
  return isObject(record) && record.type === "turn_end" &&
    typeof record.sessionId === "string" && !!record.sessionId.trim() &&
    isCompletedTurn(record.messages);
}

function parseRecord(line: string, lineNumber: number): TurnRecord {
  const error = `无法恢复会话日志第 ${lineNumber} 行。`;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch (cause) {
    throw new Error(error, { cause });
  }
  if (!isTurnRecord(record)) throw new Error(error);
  return record;
}

export function openTranscriptStore(file: URL): TranscriptStore {
  return {
    async appendTurn(sessionId, messages) {
      const record: TurnRecord = { type: "turn_end", sessionId, messages };
      const line = JSON.stringify(record) + "\n";
      if (!isTurnRecord(JSON.parse(line))) throw new Error("只能记录已完成的用户轮。");
      const previous = await readTranscript(file);
      const boundary = committedBytes(previous);
      if (boundary !== previous.length) await truncate(file, boundary);
      const handle = await open(file, "a");
      try {
        await handle.appendFile(line, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
    async load(sessionId) {
      const buffer = await readTranscript(file);
      const committed = buffer.subarray(0, committedBytes(buffer)).toString("utf8");
      const lines = committed.split("\n");
      const messages: Message[] = [];
      for (let index = 0; index < lines.length - 1; index++) {
        const record = parseRecord(lines[index], index + 1);
        if (record.sessionId === sessionId) {
          for (const message of record.messages) messages.push(message);
        }
      }
      return messages;
    },
  };
}
```

### 3. 只提交本次新增的完成轮

文件 `handlewriting/src/core/agent-loop.ts`。先记下历史长度。在正常完成的分支中提交新增消息，存储返回后再发出 completed 事件。取消、预算耗尽和模型报错都沿原分支结束，保留之前已提交的记录。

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
```

### 4. 写一个真正依赖恢复结果的追问脚本

文件 `handlewriting/src/model/recall-note-scenario.ts`。新建文件。从最近的历史开始寻找 update_note 的助手调用和对应工具消息。只有拿到同一个 callId 的成功结果时，才引用它记录的新标题。模型本轮只产出文本。

```ts
import type { Message } from "../core/protocol.ts";
import { ScriptedModel } from "./scripted-model.ts";

function lastUpdatedTitle(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const assistant = messages[index];
    if (assistant.role !== "assistant") continue;
    for (let part = assistant.toolCalls.length - 1; part >= 0; part--) {
      const call = assistant.toolCalls[part];
      const reply = messages[index + part + 1];
      if (call.name === "update_note" && reply?.role === "tool" &&
          reply.result.callId === call.callId && reply.result.status === "success") {
        return reply.result.output;
      }
    }
  }
  return undefined;
}

export function createRecallNoteModel(): ScriptedModel {
  return new ScriptedModel([
    ({ messages }) => {
      const title = lastUpdatedTitle(messages);
      const text = title === undefined
        ? "当前会话没有已提交的标题更新。"
        : `会话记录中的新标题：${title}`;
      return [{ type: "text_delta", text }, { type: "model_end" }];
    },
  ]);
}
```

### 5. 在 CLI 里选择日志文件和会话

文件 `handlewriting/src/cli/main.ts`。成对接收 --session 与 --transcript。先读取该会话的已提交历史，再构造内存会话并交给 Agent。两次独立启动使用相同的会话 ID 和文件路径即可完成恢复。

```ts
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { DEFAULT_MAX_MODEL_ROUNDS, runAgentLoop } from "../core/agent-loop.ts";
import { createSession } from "../core/session.ts";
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
        session: { type: "string" },
        transcript: { type: "string" },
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
    } else if (args.scenario === "recall-note") {
      model = createRecallNoteModel();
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

在项目根目录执行。先生成一个独立的日志文件，更新标题后刻意追加一个不完整的尾部，再启动第二个进程。

```powershell
$studyLog = Join-Path ([IO.Path]::GetTempPath()) ("qwen-study-" + [guid]::NewGuid() + ".jsonl")
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve --session onboarding-demo --transcript "$studyLog"
[IO.File]::AppendAllText($studyLog, '{"type":"turn_end","messages":[')
npm run study:reference -- --prompt "上次标题改成了什么" --scenario recall-note --session onboarding-demo --transcript "$studyLog"
Get-Content -Encoding UTF8 -LiteralPath $studyLog
```

第一次应输出「已更新笔记标题：入职准备清单」。第二次应输出「会话记录中的新标题：入职准备清单」。日志最后有两行可解析的 JSON，第一行保留 `u1` 工具结果，第二行只含本次追问与助手回答。工作目录可以改变，只要两次启动指向同一日志文件。想试手写版时，重新生成日志路径，再将两条 npm 命令的脚本名改为 `study:handwriting`。

```powershell
npm run test:chapter-05
npm run test:chapter-05 -- handlewriting
npm run test:chapter-04 -- handlewriting
npm run typecheck
```

本章 6 项测试覆盖两次 CLI 启动、新进程的模型请求和零工具执行、截断 UTF-8 后继续追加、会话 ID 隔离与缺失换行、预算耗尽时保留原日志，以及拒绝不匹配的结果或已损坏的提交行。若追问看不到上一次结果，核对两次运行的会话 ID 和文件路径，再确认第一行含完整的工具调用、对应结果及最终回答。若追加后出现乱码，确认用最后一个 LF 的**字节位置**截断尾部。

完成后进入 [第 06 章 · Chat Completions 流式适配](06-chat-completions-stream.md)。
