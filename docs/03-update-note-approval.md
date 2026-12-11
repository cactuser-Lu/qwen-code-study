# 第 03 章 · 写入笔记与权限审批

先完成 [第 02 章](02-read-note-tool-loop.md)，并运行 `npm run test:chapter-02 -- handlewriting`。本章继续使用同一份入职笔记和两轮模型交互，把工具从只读扩展到改标题。每条 CLI 命令都新建内存工作区，工具修改的是当次运行中的笔记。

```text
tool_call u1 → 查找工具 → 校验参数 → 权限决定
                                      allow → 执行
                                      ask   → 等待宿主 → 批准时执行
                                      deny、拒绝或无法审批 → 返回 rejected
             ← 成功或拒绝都以 u1 回填 → 模型第二轮
```

工具注册决定模型能看到哪些声明、执行器能查到哪些工具。权限策略决定一次已注册调用能否执行。因此模型见到 `update_note` 声明后，仍须在真正写入前通过审批。

## 对照上游

在本地 Qwen Code 提交 `e24ee67af6` 中，`packages/core/src/core/permissionFlow.ts:64` 的 `evaluatePermissionFlow` 求值权限，`packages/core/src/core/coreToolScheduler.ts:4140` 在调度时使用它。课程保留“校验、权限、执行”的顺序，用工具名规则和可注入的审批宿主重现关键边界。第 04 章再处理取消与预算。

## 动手实现

按顺序替换或新建下面七个手写文件。现有 `ToolResult` 已定义 `success`、`rejected` 和 `error`，可以继续沿用。


### 1. 在工作区增加标题更新

文件 `handlewriting/src/storage/note-workspace.ts`。找到指定 ID 后，用带新标题的对象替换该条内存记录，同时保留正文。找不到 ID 时返回 `undefined`。这个存储接口负责变更数据，调用时机由工具执行器控制。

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
    updateTitle(id, title) {
      const note = byId.get(id);
      if (note === undefined) return undefined;
      const updated = { ...note, title };
      byId.set(id, updated);
      return updated;
    },
  };
}
```

### 2. 声明 update_note 并校验参数

文件 `handlewriting/src/tools/update-note.ts`。新建文件。要求 `id` 和 `title` 都是非空字符串。工具执行时才调用 `workspace.updateTitle`，返回保存后的标题，供模型引用。

```ts
import type { NoteWorkspace } from "../storage/note-workspace.ts";
import type { Tool } from "./tool-registry.ts";

function updateArguments(args: unknown): { id: string; title: string } {
  if (
    typeof args !== "object" || args === null ||
    !("id" in args) || typeof args.id !== "string" || !args.id.trim() ||
    !("title" in args) || typeof args.title !== "string" || !args.title.trim()
  ) {
    throw new Error("update_note 需要非空字符串 id 和 title。");
  }
  return { id: args.id.trim(), title: args.title.trim() };
}

export function createUpdateNoteTool(workspace: NoteWorkspace): Tool {
  return {
    schema: {
      name: "update_note",
      description: "按 ID 修改笔记标题。",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1 },
        },
        required: ["id", "title"],
      },
    },
    validate(args) {
      updateArguments(args);
    },
    async execute(args) {
      const { id, title } = updateArguments(args);
      const note = workspace.updateTitle(id, title);
      if (note === undefined) throw new Error(`找不到笔记 ${id}。`);
      return note.title;
    },
  };
}
```

### 3. 定义权限策略和宿主审批接口

文件 `handlewriting/src/permissions/policy.ts`。先查显式规则，冲突时按 `deny`、`ask`、`allow` 的顺序取结果。无匹配规则时，`read_note` 默认允许，`update_note` 默认询问，其余工具默认拒绝。 `ApprovalPort` 由宿主提供本次调用的异步决定。

```ts
import type { ToolCall } from "../core/protocol.ts";

export type PermissionDecision = "allow" | "ask" | "deny";

export interface PermissionPolicy {
  decide(call: ToolCall): PermissionDecision;
}

export interface ApprovalPort {
  request(call: ToolCall, signal: AbortSignal): Promise<boolean>;
}

export type PermissionRules = Readonly<Partial<Record<PermissionDecision, readonly string[]>>>;

export function createPermissionPolicy(rules: PermissionRules = {}): PermissionPolicy {
  return {
    decide({ name }) {
      if (rules.deny?.includes(name)) return "deny";
      if (rules.ask?.includes(name)) return "ask";
      if (rules.allow?.includes(name)) return "allow";
      if (name === "read_note") return "allow";
      return name === "update_note" ? "ask" : "deny";
    },
  };
}
```

### 4. 在工具执行前完成授权

文件 `handlewriting/src/tools/tool-runner.ts`。保留第 02 章的工具查找和参数校验，再依策略决定。只有直接允许或宿主返回批准才到达 `tool.execute`。规则拒绝、宿主拒绝和宿主缺席都带着原 `callId` 返回 `rejected`。

```ts
import type { ToolCall, ToolResult } from "../core/protocol.ts";
import { createPermissionPolicy, type ApprovalPort, type PermissionPolicy } from "../permissions/policy.ts";
import type { ToolRegistry } from "./tool-registry.ts";

export interface ToolRunnerOptions {
  readonly registry: ToolRegistry;
  readonly policy?: PermissionPolicy;
  readonly approval?: ApprovalPort;
  readonly signal: AbortSignal;
}

const defaultPolicy = createPermissionPolicy();

export async function runTool(call: ToolCall, options: ToolRunnerOptions): Promise<ToolResult> {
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
      if (options.approval === undefined) {
        return { callId: call.callId, status: "rejected", message: "宿主无法提供审批。" };
      }
      const approved = await options.approval.request(call, options.signal);
      if (!approved) {
        return { callId: call.callId, status: "rejected", message: "宿主拒绝审批。" };
      }
    }

    const output = await tool.execute(call.arguments, options.signal);
    return { callId: call.callId, status: "success", output };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { callId: call.callId, status: "error", message };
  }
}
```

### 5. 从宿主把权限能力传进 Agent Loop

文件 `handlewriting/src/core/agent-loop.ts`。把可选策略和审批接口传给每次工具调用。沿用第 02 章的结果入历史顺序，成功或拒绝都先入历史，再发起下一模型轮。

```ts
import type { ModelPort } from "../model/model-port.ts";
import type { ApprovalPort, PermissionPolicy } from "../permissions/policy.ts";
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
  readonly policy?: PermissionPolicy;
  readonly approval?: ApprovalPort;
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
      const result = await runTool(call, {
        registry,
        policy: input.policy,
        approval: input.approval,
        signal: input.signal,
      });
      session.append({ role: "tool", result });
      yield { type: "tool_result", result };
    }
  }
}
```

### 6. 让第二轮模型消费审批结果

文件 `handlewriting/src/model/update-note-scenario.ts`。新建文件。第一轮以 `u1` 请求把标题改为「入职准备清单」。第二轮先确认助手调用与工具结果都对应 `u1`，再根据结果生成成功或未更新的正文。

```ts
import type { ToolCall } from "../core/protocol.ts";
import { ScriptedModel } from "./scripted-model.ts";

export function createUpdateNoteModel(): ScriptedModel {
  const call: ToolCall = {
    callId: "u1",
    name: "update_note",
    arguments: { id: "onboarding", title: "入职准备清单" },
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
      const text = result.status === "success"
        ? `已更新笔记标题：${result.output}`
        : `未更新笔记：${result.message}`;
      return [{ type: "text_delta", text }, { type: "model_end" }];
    },
  ]);
}
```

### 7. 把审批选项接到 CLI

文件 `handlewriting/src/cli/main.ts`。更新场景会注册读写工具。用 `--approval approve` 或 `--approval deny` 注入一条可复现的宿主决定。省略选项时使用没有审批能力的无头宿主。前两章的入口和参数形式继续可用。

```ts
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { runAgentLoop } from "../core/agent-loop.ts";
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
].join("\n");

async function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        help: { type: "boolean" },
        prompt: { type: "string" },
        scenario: { type: "string" },
        approval: { type: "string" },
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
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${variant}] ${message}\n${help}`);
    process.exitCode = 2;
    return;
  }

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

    for await (const event of runAgentLoop({
      prompt: args.prompt,
      model,
      notes: fixture.notes,
      registry: createToolRegistry(tools),
      approval,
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

await main();
```

## 验收

从项目根目录运行以下三个参考版场景。

```powershell
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval approve
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note --approval deny
npm run study:reference -- --prompt "修改入职笔记标题" --scenario update-note
```

三次运行的正文依次如下。拒绝是发送给模型的工具结果，模型处理完该结果后，CLI 正常结束。

```text
已更新笔记标题：入职准备清单
未更新笔记：宿主拒绝审批。
未更新笔记：宿主无法提供审批。
```

做完练习后，把演示命令中的 `study:reference` 改为 `study:handwriting`，再运行分章验收。

```powershell
npm run test:chapter-03
npm run test:chapter-03 -- handlewriting
npm run test:chapter-02 -- handlewriting
npm run typecheck
```

本章 7 项测试覆盖三种 CLI 结果、审批等待、批准后只写一次、宿主拒绝和无审批时零写入、规则冲突、显式允许及参数错误。等待测试会暂停审批，检查标题、写入次数和模型请求数，批准后再核对第二轮历史中的 `u1` 与最终标题。若拒绝后仍有变更，检查 `tool.execute` 是否只位于权限检查之后。若模型第二轮报配对错误，核对工具结果中的 `callId` 和结果入历史的时机。

完成后进入 [第 04 章 · 取消、调用去重与轮次预算](04-cancellation-and-budget.md)。
