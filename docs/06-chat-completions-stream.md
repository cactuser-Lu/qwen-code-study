# 第 06 章 · Chat Completions 流式适配

从 [第 05 章](05-session-transcript.md) 完成后的手写版出发。本章用 Node.js 自带的 `fetch` 接入流式 Chat Completions，回环验收只连接 `127.0.0.1` 的临时端口。

```text
ModelRequest → POST messages + tools + stream:true
返回字节 → UTF-8 解码 → SSE 事件 → delta.content → text_delta
                                     delta.tool_calls → 按 index 拼接参数
           finish_reason + [DONE] → 校验参数 → tool_call → model_end
Core 在 model_end 后执行工具 → 下一次 POST 带 tool_call_id 和实际结果
```

TCP 字节边界、SSE 事件边界和工具参数边界可能各不相同。中文字符可以跨字节块，单条事件也可能跨多次读取。文本随事件转发；函数调用先保存在适配器内，正常结束并校验完整参数后才进入 Agent。即使服务已经发出 `finish_reason: tool_calls`，其后发生的流错误也会终止该模型轮。

## 对照协议和上游

本章使用 `choices[0].delta`、函数工具调用、`finish_reason` 和 `[DONE]` 这一教学范围。工具结果编码为 `role: "tool"`、`tool_call_id` 和字符串 `content`。参考 [OpenAI Chat Completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)。

本地 Qwen Code 提交 `e24ee67af6` 的 `packages/core/src/core/openaiContentGenerator/pipeline.ts:715、955` 分别发起流式请求和转换模型分片。其 `integration-tests/fake-openai-server.ts:132` 提供 OpenAI-compatible 假服务。课程把 HTTP、SSE 和协议转换收在一个模型端口后面。

## 动手实现

按顺序新建或整文件替换下面三个手写文件。完成后，脚本模型场景与 HTTP 场景可以复用同一个 Agent 入口。


### 1. 在字节流上实现 SSE 事件读取

文件 `handlewriting/src/model/chat-sse.ts`。新建文件。用有状态的 TextDecoder 拼接 UTF-8 字节，用缓冲区保留半行，遇到空行才交付整条 SSE 事件。多个 data 行以换行符相连，注释可直接跳过。终止时取消读取并释放 reader。

```ts
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const dataLines: string[] = [];
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        decoder.decode();
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line === "") {
          if (dataLines.length > 0) {
            const data = dataLines.join("\n");
            dataLines.length = 0;
            yield data;
          }
        } else if (line === "data" || line.startsWith("data:")) {
          const data = line.slice(5);
          dataLines.push(data.startsWith(" ") ? data.slice(1) : data);
        }
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // A cancelled or failed fetch can already have closed the stream.
    } finally {
      reader.releaseLock();
    }
  }
}
```

### 2. 在模型端口实现 Chat Completions

文件 `handlewriting/src/model/chat-completions.ts`。新建文件。把用户、助手和工具结果翻译成 Chat Completions 消息，并用 tool_call_id 关联回填。把供应方文本增量立即交给 Core，按工具索引累积函数参数。收到匹配的结束原因和 [DONE] 后，再验证所有参数并交付工具调用。请求复用模型端口的取消信号。

```ts
import type { Message, ModelFrame, ToolCall } from "../core/protocol.ts";
import { readSseData } from "./chat-sse.ts";
import type { ModelPort } from "./model-port.ts";

export interface ChatCompletionsOptions {
  readonly endpoint: URL;
  readonly model: string;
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
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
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
          throw new Error(`Chat Completions 流错误：${message}`);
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
```

### 3. 在 CLI 选择 HTTP 模型端口

文件 `handlewriting/src/cli/main.ts`。加入 --chat-endpoint 和可选的 --chat-model。原场景仍负责选择工具、审批能力和会话，提供 endpoint 时把模型换成 HTTP 适配器。因此无需改动 Agent Loop 的执行、审批或回填逻辑。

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

从项目根目录运行。第 06 章脚本自动启动本地服务，执行真实 CLI 或 Agent 请求，再关闭服务。完成手写后运行同一组验收。

```powershell
npm run test:chapter-06
npm run test:chapter-06 -- handlewriting
npm run test:chapter-05 -- handlewriting
npm run typecheck
```

7 项检查覆盖下面的运行结果。

| 场景 | 预期 |
| --- | --- |
| CLI 接收拆开的 UTF-8、CRLF 和多行 data | 终端正文为「第一段第二段」，请求体包含正确的模型名和用户消息。 |
| 两个工具调用交错发送参数 | 分片等待期间执行次数为零。结束后按索引读两条笔记，第二个 HTTP 请求分别带 `r1` 和 `r2` 及对应的真实笔记内容。 |
| 流中错误、非法参数 JSON、缺少 `[DONE]` | 整个模型轮失败，工具执行次数为零。 |
| 取消和 HTTP 错误 | 取消关闭服务端响应，用户轮报告 `cancelled`。HTTP 429 回传带状态码的错误。两条路径上工具执行次数都为零。 |

连接自己启动的兼容回环服务时，可把完整接口地址传给 CLI，例如 `--chat-endpoint http://127.0.0.1:8123/v1/chat/completions`，并按服务需要追加 `--chat-model`。课程验收脚本每次自行选择端口。如果文字出现乱码，先核对 UTF-8 解码是否跨块保留状态。若工具参数拼接错误，先看同轮的分片索引和结束标记。

完成后进入 [第 07 章 · 单进程事件驱动编排](07-event-driven-orchestration.md)。
