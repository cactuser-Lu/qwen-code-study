import { setTimeout } from "node:timers/promises";
import type { ToolCall } from "../core/protocol.ts";
import type { ModelPort } from "./model-port.ts";

interface DemoReply {
  readonly keywords: readonly string[];
  readonly text: string;
}

const studyPlanReply = `## 本周学习计划

**目标**：跑通 \`Agent Loop\`，理解 *事件驱动编排* 与 ~~顺序循环~~ 的取舍。

### 任务清单

- [x] 阅读 \`agent-loop.ts\` 的骨架
- [ ] 手写一个最小 SSE 解析器
- [ ] 给 Web Shell 接上 Markdown 渲染
- [ ] 把 \`run_command\` 工具的权限默认设为 ask

### 推荐阅读顺序

1. 先看 \`turn-runtime.ts\` 的类型定义
2. 对照 \`event-driven-loop.ts\` 逐个事件理解
3. 最后跑 \`npm test\` 验证行为
   - 子项：关注 \`budget_exhausted\` 的分支
   - 子项：确认取消后 transcript 不落盘

### 模型实现对照表

| 实现 | 用途 | 流式 | 工具 |
| --- | --- | :-: | :-: |
| ScriptedModel | 离线回放 fixture | ✅ | - |
| ChatCompletionsModel | 真实 API | ✅ | ✅ |
| WebDemoModel | Web Shell 演示 | ✅ | ✅ |

> 提示：**ModelPort** 只有一个 \`stream(request)\` 方法，任何新模型都从这里接入，上层的 agent loop 完全不用改。

---

详见 [chapter-07 事件驱动编排](/docs/07-event-driven-orchestration.md)。`;

const markdownShowcaseReply = `# Markdown 渲染验收样例

这段回复覆盖了常用语法，正好用来检查渲染效果。

## 行内元素

普通文本里混用 **加粗**、*斜体*、\`inline code\`、~~删除线~~ 和 [链接](https://nodejs.org)。

## 代码块

\`\`\`ts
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
\`\`\`

## 列表

- 无序列表的第一项
  - 嵌套项 A
  - 嵌套项 B
- 无序列表的第二项

1. 有序列表的第一项
2. 有序列表的第二项

- [ ] 待办任务
- [x] 已完成任务

## 表格与引用

| 语法 | 示例 | 说明 |
| --- | --- | --- |
| 表格 | 如上 | 支持 GFM 扩展 |
| 引用 | 见下方 | 可多行 |

> 引用块：**TranscriptStore** 只记录完整轮次，
> 半截回合不允许落盘。

祝渲染顺利 🎉`;

const fallbackReply = (content: string, previous: string | undefined) =>
  `收到「${content}」。${previous ? `上一条消息是「${previous}」。` : ""}

当前使用本地演示模型，目前支持这些玩法：

- 输入含 **入职笔记**：体验 \`read_note\` 工具调用回填
- 输入含 **学习计划**：查看一份带表格与任务清单的 Markdown 回复
- 输入含 **示例** 或 **渲染**：查看覆盖全部常用语法的 Markdown 验收样例
- 输入 **列出工作区文件** 或 **读取文件 onboarding.json**：体验本地工具审批`;

const localCommands = new Map([
  ["列出工作区文件", "Get-ChildItem -Name"], ["显示当前目录", "Get-Location"], ["显示当前时间", "Get-Date"],
]);

function localCall(prompt: string): ToolCall | undefined {
  const file = /^读取文件\s+(.+)$/s.exec(prompt.trim());
  if (file) return { callId: "web-file", name: "read_file", arguments: { path: file[1].trim() } };
  const command = localCommands.get(prompt.trim());
  return command ? { callId: "web-command", name: "run_command", arguments: { command } } : undefined;
}

function toolReply(output: string) {
  const preview = output.slice(0, 1200);
  const fence = "`".repeat(Math.max(3, ...Array.from(preview.matchAll(/`+/g), ([part]) => part.length + 1)));
  return `### 工具结果\n\n${fence}text\n${preview}\n${fence}${preview.length < output.length ? "\n\n已省略结果余下部分。" : ""}`;
}

export function createWebDemoModel(): ModelPort {
  const replies: readonly DemoReply[] = [
    { keywords: ["示例", "渲染", "markdown", "Markdown"], text: markdownShowcaseReply },
    { keywords: ["计划", "学习", "梳理"], text: studyPlanReply },
  ];

  return {
    async *stream({ messages, signal, toolSchemas }) {
      const latest = messages.at(-1);
      const local = latest?.role === "user" ? localCall(latest.content) : undefined;
      if (local && toolSchemas.some(({ name }) => name === local.name)) {
        yield { type: "tool_call", call: local };
        yield { type: "model_end" };
        return;
      }
      if (latest?.role === "user" && latest.content.includes("入职笔记")) {
        yield { type: "tool_call", call: {
          callId: "web-read", name: "read_note", arguments: { id: "onboarding" },
        } };
        yield { type: "model_end" };
        return;
      }

      const userMessages = messages.filter((message) => message.role === "user");
      const previous = userMessages.at(-2)?.content;
      const text = latest?.role === "tool"
        ? latest.result.callId !== "web-read"
          ? latest.result.status === "success" ? toolReply(latest.result.output) : `工具未执行或执行失败：${latest.result.message}`
          : latest.result.status === "success"
          ? `已读取工作区里的笔记。\n\n### 入职笔记\n\n> ${latest.result.output.replace("\n", "\n> ")}\n\n接下来可以把正文改写成学习计划，试试发送 **学习计划**。`
          : `读取笔记失败：${latest.result.message}`
        : latest?.role === "user"
          ? replies.find(({ keywords }) => keywords.some((word) => latest.content.includes(word)))?.text ??
            fallbackReply(latest.content, previous)
          : "请发送一条消息开始会话。";
      const characters = [...text];
      for (let index = 0; index < characters.length; index += 6) {
        await setTimeout(20, undefined, { signal });
        yield { type: "text_delta", text: characters.slice(index, index + 6).join("") };
      }
      yield { type: "model_end" };
    },
  };
}
