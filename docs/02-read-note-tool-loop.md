# 第 02 章 · 读取笔记与工具回填

请先完成[第 01 章](01-single-round-streaming.md)的三个文件，并运行 `npm run test:chapter-01 -- handlewriting`。本章复用同一份 [onboarding 夹具](../fixtures/onboarding.json)，在模型和终端之间加入一个可以实际读取它的工具。

```text
模型第一轮 → tool_call(r1, read_note) → model_end
Agent      → 写入助手调用 → 验证、读取 → 写入 tool 结果(r1)
模型第二轮 ← 用户消息 + 助手调用(r1) + 工具结果(r1)
CLI        ← 两段文本 + turn_end
```

`model_end` 只结束当前的模型轮。只要该轮还留下工具调用，本次用户请求就要等到工具结果回填以及下一轮结束。第二轮响应应随笔记内容变化。

## 对照上游

在本地 Qwen Code 提交 `e24ee67af6` 中，`packages/core/src/tools/tool-registry.ts:1041、1530` 分别提供工具声明与按名称查找，`packages/core/src/tools/read-file.ts:710` 提供读取工具。原版 `packages/core/src/core/agent-loop.ts:421、536` 把模型轮和工具批次分开。课程用内存笔记和串行批次保留这三个边界。写入审批、取消和轮数预算分别留给后续章节。

## 动手实现

以下每一步都给出该文件在本章结束时的完整内容。按顺序替换或新建手写版文件，原有的 `core/protocol.ts` 和会话快照可以继续使用。


### 1. 给笔记工作区实现只读查找

文件 `handlewriting/src/storage/note-workspace.ts`。用 `Map` 保存夹具中的 ID 与笔记，`read(id)` 返回对应内容。标题更新留给第 03 章。

```ts
export interface Note {
  readonly title: string;
  readonly body: string;
}

export interface NoteWorkspace {
  read(id: string): Note | undefined;
  updateTitle(id: string, title: string): Note | undefined;
}

export function createNoteWorkspace(notes: Readonly<Record<string, Note>>): NoteWorkspace {
  const byId = new Map(Object.entries(notes));
  return {
    read(id) {
      return byId.get(id);
    },
    updateTitle() {
      throw new Error("TODO(03) 只在获准执行后更新标题。");
    },
  };
}
```

### 2. 声明并实现 read_note

文件 `handlewriting/src/tools/read-note.ts`。新建文件。工具声明描述模型应发送的参数，运行时再校验 `id`。从工作区读到笔记后，把标题和正文拼成工具输出。

```ts
import type { NoteWorkspace } from "../storage/note-workspace.ts";
import type { Tool } from "./tool-registry.ts";

function readId(args: unknown): string {
  if (
    typeof args !== "object" || args === null || !("id" in args) ||
    typeof args.id !== "string" || !args.id.trim()
  ) {
    throw new Error("read_note 需要非空字符串 id。");
  }
  return args.id.trim();
}

export function createReadNoteTool(workspace: NoteWorkspace): Tool {
  return {
    schema: {
      name: "read_note",
      description: "按 ID 读取笔记的标题和正文。",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", minLength: 1 } },
        required: ["id"],
      },
    },
    validate(args) {
      readId(args);
    },
    async execute(args) {
      const id = readId(args);
      const note = workspace.read(id);
      if (note === undefined) {
        throw new Error(`找不到笔记 ${id}。`);
      }
      return `${note.title}\n${note.body}`;
    },
  };
}
```

### 3. 分开提供工具声明和查找

文件 `handlewriting/src/tools/tool-registry.ts`。`schemas()` 给模型工具声明，`get(name)` 给执行器找实际工具。给每个工具一个唯一的名字，避免查找歧义。

```ts
import type { ToolSchema } from "../core/protocol.ts";

export interface Tool {
  readonly schema: ToolSchema;
  validate(args: unknown): void;
  execute(args: unknown, signal: AbortSignal): Promise<string>;
}

export interface ToolRegistry {
  schemas(): readonly ToolSchema[];
  get(name: string): Tool | undefined;
}

export function createToolRegistry(tools: readonly Tool[]): ToolRegistry {
  const byName = new Map<string, Tool>();
  for (const tool of tools) {
    const name = tool.schema.name;
    if (byName.has(name)) throw new Error(`重复注册工具 ${name}。`);
    byName.set(name, tool);
  }

  return {
    schemas: () => Array.from(byName.values(), (tool) => tool.schema),
    get: (name) => byName.get(name),
  };
}
```

### 4. 在执行器里保留原 callId

文件 `handlewriting/src/tools/tool-runner.ts`。按名称查找、验证参数，再执行工具。无论成功、找不到工具还是参数错误，返回给 Agent 的结果都沿用请求的 `callId`。这样第二轮才能把结果配对到对应调用。

```ts
import type { ToolCall, ToolResult } from "../core/protocol.ts";
import type { ApprovalPort, PermissionPolicy } from "../permissions/policy.ts";
import type { ToolRegistry } from "./tool-registry.ts";

export interface ToolRunnerOptions {
  readonly registry: ToolRegistry;
  readonly policy?: PermissionPolicy;
  readonly approval?: ApprovalPort;
  readonly signal: AbortSignal;
}

export async function runTool(call: ToolCall, options: ToolRunnerOptions): Promise<ToolResult> {
  const tool = options.registry.get(call.name);
  if (tool === undefined) {
    return { callId: call.callId, status: "error", message: `未知工具 ${call.name}。` };
  }

  try {
    tool.validate(call.arguments);
    // TODO(03) 在执行变更工具前通过权限与宿主审批。
    const output = await tool.execute(call.arguments, options.signal);
    return { callId: call.callId, status: "success", output };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { callId: call.callId, status: "error", message };
  }
}
```

### 5. 允许脚本轮读取它接收的请求

文件 `handlewriting/src/model/scripted-model.ts`。第 01 章的数组脚本仍可逐帧播放。本章加入按请求生成帧的回调，先记录请求再调用回调，让第二轮能够读取实际回填的工具结果。

```ts
import type { ModelFrame } from "../core/protocol.ts";
import type { ModelPort, ModelRequest } from "./model-port.ts";

type ScriptedRound = readonly ModelFrame[] | ((request: ModelRequest) => readonly ModelFrame[]);
export type ScriptedRounds = readonly ScriptedRound[];

export class ScriptedModel implements ModelPort {
  readonly rounds: ScriptedRounds;
  private readonly requestLog: ModelRequest[] = [];

  constructor(rounds: ScriptedRounds) {
    this.rounds = rounds;
  }

  get requests(): readonly ModelRequest[] {
    return this.requestLog.slice();
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelFrame> {
    this.requestLog.push(request);
    const roundNumber = this.requestLog.length;
    const round = this.rounds[roundNumber - 1];

    if (round === undefined) {
      throw new Error(`脚本模型没有第 ${roundNumber} 轮的响应。`);
    }

    const frames = typeof round === "function" ? round(request) : round;
    for (const frame of frames) {
      yield frame;
    }
  }
}
```

### 6. 建立读笔记的两轮脚本

文件 `handlewriting/src/model/read-note-scenario.ts`。新建文件。第一轮要求读取 `onboarding`，调用 ID 固定为 `r1`。第二轮检查末尾的助手调用与工具结果能否按 `r1` 配对，然后根据真正收到的输出或错误生成文本。

```ts
import type { ToolCall } from "../core/protocol.ts";
import { ScriptedModel } from "./scripted-model.ts";

export function createReadNoteModel(): ScriptedModel {
  const call: ToolCall = {
    callId: "r1",
    name: "read_note",
    arguments: { id: "onboarding" },
  };

  return new ScriptedModel([
    [{ type: "tool_call", call }, { type: "model_end" }],
    ({ messages }) => {
      const assistant = messages.at(-2);
      const tool = messages.at(-1);
      if (
        assistant?.role !== "assistant" ||
        !assistant.toolCalls.some((request) => request.callId === call.callId) ||
        tool?.role !== "tool" || tool.result.callId !== call.callId
      ) {
        throw new Error(`第二轮缺少与 ${call.callId} 配对的调用或结果。`);
      }

      const { result } = tool;
      return result.status === "success"
        ? [
            { type: "text_delta", text: "已读取笔记：\n" },
            { type: "text_delta", text: result.output },
            { type: "model_end" },
          ]
        : [
            { type: "text_delta", text: `读取失败：${result.message}` },
            { type: "model_end" },
          ];
    },
  ]);
}
```

### 7. 在 Agent 里连上工具回环

文件 `handlewriting/src/core/agent-loop.ts`。每轮用最新的会话快照请求模型。文本仍逐块转发。工具调用先收集，等 `model_end` 再提交助手消息，并按收到的顺序逐个执行。先追加工具结果，再开始下一轮。只在完整模型轮没有工具调用时发出 `turn_end`。

```ts
import type { ModelPort } from "../model/model-port.ts";
import type { Note } from "../storage/note-workspace.ts";
import { createToolRegistry, type ToolRegistry } from "../tools/tool-registry.ts";
import { runTool } from "../tools/tool-runner.ts";
import type { AgentEvent, ToolCall } from "./protocol.ts";
import { createSession, type Session } from "./session.ts";

export interface RunTurnInput {
  readonly prompt: string;
  readonly model: ModelPort;
  readonly notes: Readonly<Record<string, Note>>;
  readonly signal: AbortSignal;
  readonly session?: Session;
  readonly registry?: ToolRegistry;
}

export async function* runAgentLoop(input: RunTurnInput): AsyncGenerator<AgentEvent> {
  const session = input.session ?? createSession("local");
  const registry = input.registry ?? createToolRegistry([]);
  session.append({ role: "user", content: input.prompt });

  // TODO(04) 接入取消和整次用户请求的模型轮数上限。
  while (true) {
    let assistantText = "";
    let modelEnded = false;
    const calls: ToolCall[] = [];
    const frames = input.model.stream({
      messages: session.messages,
      toolSchemas: registry.schemas(),
      signal: input.signal,
    });

    for await (const frame of frames) {
      if (frame.type === "model_end") {
        modelEnded = true;
        break;
      }
      if (frame.type === "text_delta") {
        assistantText += frame.text;
        yield { type: "text_delta", text: frame.text };
      } else {
        calls.push(frame.call);
      }
    }

    if (!modelEnded) throw new Error("模型流在收到 model_end 前结束。");
    session.append({ role: "assistant", content: assistantText, toolCalls: calls });
    if (calls.length === 0) {
      yield { type: "turn_end", reason: "completed" };
      return;
    }

    for (const call of calls) {
      yield { type: "tool_requested", call };
      const result = await runTool(call, { registry, signal: input.signal });
      session.append({ role: "tool", result });
      yield { type: "tool_result", result };
    }
  }
}
```

### 8. 把工具场景接入 CLI

文件 `handlewriting/src/cli/main.ts`。解析 `--scenario read-note` 时，将工作区、已注册的工具和两轮脚本接入同一个 Agent 入口。不指定场景时继续用第 01 章的单轮脚本。

```ts
import { readFile } from "node:fs/promises";
import { runAgentLoop } from "../core/agent-loop.ts";
import { createReadNoteModel } from "../model/read-note-scenario.ts";
import { ScriptedModel, type ScriptedRounds } from "../model/scripted-model.ts";
import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
import { createReadNoteTool } from "../tools/read-note.ts";
import { createToolRegistry } from "../tools/tool-registry.ts";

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
].join("\n");

const [option, prompt, ...extra] = process.argv.slice(2);
const readNote = extra.length === 2 && extra[0] === "--scenario" && extra[1] === "read-note";
if (option === undefined || option === "--help") {
  console.log(help);
} else if (option !== "--prompt" || !prompt?.trim() || (extra.length > 0 && !readNote)) {
  console.error(`[${variant}] 请使用 --prompt <text> 提供一段提示词。\n${help}`);
  process.exitCode = 2;
} else {
  try {
    const fixturePath = new URL("../../../fixtures/onboarding.json", import.meta.url);
    const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as OnboardingFixture;
    const model = readNote ? createReadNoteModel() : new ScriptedModel(fixture.model.rounds);
    const registry = readNote
      ? createToolRegistry([createReadNoteTool(createNoteWorkspace(fixture.notes))])
      : undefined;

    for await (const event of runAgentLoop({
      prompt,
      model,
      notes: fixture.notes,
      registry,
      signal: new AbortController().signal,
    })) {
      if (event.type === "text_delta") process.stdout.write(event.text);
    }
    process.stdout.write("\n");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${variant}] ${message}`);
    process.exitCode = 1;
  }
}
```

## 验收

在项目根目录执行。先看参考版演示，完成上面八步后再运行手写版。

```powershell
npm run study:reference -- --prompt "读取入职笔记" --scenario read-note
npm run study:handwriting -- --prompt "读取入职笔记" --scenario read-note
npm run test:chapter-02
npm run test:chapter-02 -- handlewriting
npm run test:chapter-01 -- handlewriting
npm run typecheck
```

两版演示均应成功退出，正文如下。

```text
已读取笔记：
入职笔记
第一天配置开发环境，阅读项目说明，并完成一次本地测试。
```

第 02 章的 6 项检查覆盖 CLI、一次读取和两轮请求、`r1` 配对、替换正文后的第二轮输出、双调用配对、错误参数与未知工具、模型轮未结束时零读取。追问用例还确认新的用户轮收到之前的调用和结果。第 01 章的 5 项检查应继续通过。

若第二轮提示缺少配对结果，依次检查助手消息是否包含原调用、工具结果是否保留同一 `callId`，以及两条消息是否在发第二次请求前已入历史。若 CLI 只打印了第 01 章的答案，检查命令是否带了 `--scenario read-note`。

完成后进入 [第 03 章 · 写入笔记与权限审批](03-update-note-approval.md)。
