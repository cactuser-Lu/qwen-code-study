# 第 01 章 · 单轮流式文本

本章从 [第 00 章骨架](00-environment.md) 出发。提交「请概括入职笔记」时，CLI 调用一次脚本模型，把两个文本增量逐块写到终端。模型轮结束后，内存会话里应有一条用户消息与一条完整的助手消息。

```text
CLI → runAgentLoop → ModelPort.stream → ScriptedModel
CLI ← text_delta (两次)，turn_end (一次) ← runAgentLoop
```

脚本响应来自 [onboarding 夹具](../fixtures/onboarding.json)。模型接收真实的用户输入，但返回预设帧，因此可以离线重复验证请求、事件顺序和会话记录。

## 阅读地图

在本地 Qwen Code 提交 `e24ee67af6` 中，`packages/core/src/core/contentGenerator.ts:40` 定义模型接口，`packages/core/src/core/turn.ts:984、1072` 分别产出内容与结束事件，`packages/core/src/core/agent-loop.ts:421、470` 拉取并转发模型事件。课程把这几层压缩为 `ModelPort`、`ScriptedModel` 和一个异步生成器。

学习版的 CLI 在每个 `text_delta` 到达时就写 stdout。上游这份 checkout 的普通无头 text 路径经 `packages/cli/src/nonInteractiveCli.ts:605` 选择输出适配器，`packages/cli/src/nonInteractive/io/JsonOutputAdapter.ts:116–127` 在生成结果时汇总输出。这里的逐块展示是为了让你观察 Core 的流式边界。

## 1. 在内存会话里记录消息

编辑 `handlewriting/src/core/session.ts`，将文件替换为下面的实现。会话负责追加消息。每次读取 `messages` 时交出当前数组的快照，这样轮末追加助手消息时，模型收到的请求历史仍只有当时已经存在的用户消息。

```ts
import type { Message } from "./protocol.ts";

export interface Session {
  readonly id: string;
  readonly messages: readonly Message[];
  append(message: Message): void;
}

export function createSession(id: string): Session {
  const messages: Message[] = [];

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

## 2. 让脚本模型逐个产出帧

编辑 `handlewriting/src/model/scripted-model.ts`，将文件替换为下面的实现。每次消费 `stream()` 时，先记下请求，再按请求序号取对应的脚本轮次。生成器每次只交出一帧，Core 决定何时继续拉取。脚本轮次用完时应报错，方便发现意外的重复请求。

```ts
import type { ModelFrame } from "../core/protocol.ts";
import type { ModelPort, ModelRequest } from "./model-port.ts";

export type ScriptedRounds = readonly (readonly ModelFrame[])[];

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
    const frames = this.rounds[roundNumber - 1];

    if (frames === undefined) {
      throw new Error(`脚本模型没有第 ${roundNumber} 轮的响应。`);
    }

    for (const frame of frames) {
      yield frame;
    }
  }
}
```

## 3. 把一轮模型流接入 Agent 循环

编辑 `handlewriting/src/core/agent-loop.ts`，将文件替换为下面的实现。先记录用户消息，再以空工具声明发起一次 `model.stream()`。收到文本后立即 `yield` 给 CLI，同时保留累积文本，供会话记录完整的助手消息。

`model_end` 表示当前模型轮结束。本章只运行文本轮，所以此时追加助手消息、产出 `turn_end` 并退出。第 02 章会处理工具调用和下一次模型请求。本章收到工具调用或缺失 `model_end` 时明确报错。

```ts
import type { ModelPort } from "../model/model-port.ts";
import type { Note } from "../storage/note-workspace.ts";
import type { AgentEvent } from "./protocol.ts";
import { createSession, type Session } from "./session.ts";

export interface RunTurnInput {
  readonly prompt: string;
  readonly model: ModelPort;
  readonly notes: Readonly<Record<string, Note>>;
  readonly signal: AbortSignal;
  readonly session?: Session;
}

export async function* runAgentLoop(input: RunTurnInput): AsyncGenerator<AgentEvent> {
  const session = input.session ?? createSession("local");
  session.append({ role: "user", content: input.prompt });

  const frames = input.model.stream({
    messages: session.messages,
    toolSchemas: [],
    signal: input.signal,
  });
  let assistantText = "";

  // TODO(04) 接入取消和整次用户请求的模型轮数上限。
  for await (const frame of frames) {
    switch (frame.type) {
      case "text_delta":
        assistantText += frame.text;
        yield { type: "text_delta", text: frame.text };
        break;
      case "tool_call":
        // TODO(02) 执行工具批次并回填带相同 callId 的结果，再请求下一模型轮。
        throw new Error("第 01 章仅支持文本，工具调用将在第 02 章实现。");
      case "model_end":
        session.append({ role: "assistant", content: assistantText, toolCalls: [] });
        yield { type: "turn_end", reason: "completed" };
        return;
    }
  }

  throw new Error("模型流在收到 model_end 前结束。");
}
```

原有 CLI 已经通过 `for await` 消费 `runAgentLoop`，收到文本增量后立即写 stdout。完成上面三个文件即可运行，无需额外接线。

## 验收

在项目根目录执行。参考版可以先跑一次，完成练习后再运行手写版。

```powershell
npm run study:reference -- --prompt "请概括入职笔记"
npm run study:handwriting -- --prompt "请概括入职笔记"
npm run test:chapter-01
npm run test:chapter-01 -- handlewriting
npm run typecheck
```

两条演示命令都应成功退出，正文如下。输出在正常终端可能紧接着出现，流式时序由自动验收判断。

```text
先配置开发环境，然后阅读说明并运行本地测试。
```

两次章节验收分别加载本地参考版和手写版，各通过 5 项。检查覆盖 CLI 输出、恰好一次请求、两个文本增量与一次完成事件、历史快照，以及模型流缺少结束帧或报错时的行为。时序用例只在消费者已经拿到第一段时才允许模型继续产出第二段。若首段测试失败，检查是否先把模型流遍历完才 `yield`。

若仍看到 `TODO(01)`，先确认编辑的是 `handlewriting/src/` 下的三个文件，并核对报错来自哪一个模块。`npm run test:starter` 用于验证第 00 章的初始手写骨架。

完成后进入 [第 02 章 · 读取笔记与工具回填](02-read-note-tool-loop.md)。
