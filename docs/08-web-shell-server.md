# 第 08 章 · Web Shell 服务端

完成[第 07 章](07-event-driven-orchestration.md)后，CLI 已经能消费 Agent 事件。本章加入另一个宿主。Node.js 负责接收 HTTP 请求、选择会话和把同样的事件转成 SSE。先用终端验证接口，第 09 章再接 React。

## 先运行参考版

在项目根目录启动服务，默认使用本地演示模型。以下命令只启动 HTTP 服务，能在完成第 09 章之前单独使用。

```powershell
npm run web:server
```

保持服务运行，在另一个 PowerShell 窗口新建会话并发起一轮对话。使用 `curl.exe -N` 关闭 curl 的输出缓冲。

```powershell
$webBase = 'http://127.0.0.1:4173'
$studySession = Invoke-RestMethod "$webBase/api/sessions" -Method Post -ContentType 'application/json' -Body '{}'
curl.exe -N "$webBase/api/sessions/$($studySession.id)/turns" -H "Content-Type: application/json" --data '{"prompt":"读取我的入职笔记"}'
Invoke-RestMethod "$webBase/api/sessions/$($studySession.id)"
```

流中先出现 `tool_requested` 和 `tool_result`，两者共用同一个 `callId`。随后多个 `text_delta` 组成回答，最后收到 `turn_end`，原因是 `completed`。详情接口能取回用户消息、工具调用、工具结果和最终回答。

## 明确 HTTP 和存储边界

| 方法与路径 | 请求体 | 响应 |
| --- | --- | --- |
| `GET /api/sessions` | — | `200`，按更新时间排列的会话 |
| `POST /api/sessions` | `{}` | `201`，新会话的 ID、标题和时间 |
| `GET /api/sessions/:id` | — | `200`，会话元数据和已提交的消息 |
| `PATCH /api/sessions/:id` | `{"title":"复习"}` | `200`，更新后的元数据 |
| `DELETE /api/sessions/:id` | — | `204`，移除元数据和对应日志 |
| `POST /api/sessions/:id/turns` | `{"prompt":"读取我的入职笔记"}` | `200`，SSE 对话流 |

会话元数据是独立的 JSON 文件，按 UUID 查找第 05 章的 JSONL 日志。读详情时只投影已提交的轮次；SSE 中的分片属于正在进行的轮次。每个事件以 `data: <JSON>\n\n` 发送。请求体校验失败时返回 JSON 错误，已经开启流后用 `stream_error` 报告服务端异常。

本地服务固定监听 `127.0.0.1`，校验 Host 与浏览器 Origin。每个会话同时只能进行一个对话或修改请求，冲突返回 `409`。响应连接关闭时取消当前轮次，日志中保留此前已经提交的内容。网页只注册 `read_note`，第 03 章的写入审批仍可从 CLI 学习。

## 1. 添加协议与会话仓库

下面各节在 `handlewriting/` 中操作，确保前 07 章已完成。先让 HTTP 服务与浏览器共享类型，再给每个 UUID 分配独立的元数据和日志。更新元数据时，先写入临时文件，再重命名替换；消息仍由 `TranscriptStore` 提交。

### `handlewriting/src/server/web-protocol.ts`

```ts
import type { AgentEvent, Message } from "../core/protocol.ts";

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
}

export interface WebSession {
  readonly session: SessionSummary;
  readonly messages: readonly Message[];
}

export type WebEvent = AgentEvent | { readonly type: "stream_error"; readonly message: string };
```

### `handlewriting/src/server/session-store.ts`

```ts
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openTranscriptStore } from "../storage/transcript-store.ts";
import type { SessionSummary } from "./web-protocol.ts";

export const UNTITLED = "新会话";
export const sessionIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function remove(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

export function createSessionStore(directory: string) {
  function file(id: string, extension: "json" | "jsonl") {
    if (!sessionIdPattern.test(id)) throw new Error("无效的会话 ID。");
    return join(directory, `${id}.${extension}`);
  }

  async function get(id: string): Promise<SessionSummary | undefined> {
    try {
      return JSON.parse(await readFile(file(id, "json"), "utf8")) as SessionSummary;
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  async function save(id: string, title: string): Promise<SessionSummary> {
    const summary = { id, title, updatedAt: new Date().toISOString() };
    await mkdir(directory, { recursive: true });
    const path = file(id, "json");
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(summary), { encoding: "utf8", flag: "wx" });
    try {
      await rename(temporary, path);
    } finally {
      await remove(temporary);
    }
    return summary;
  }

  return {
    get,
    save,
    create: () => save(randomUUID(), UNTITLED),
    transcript: (id: string) => openTranscriptStore(pathToFileURL(file(id, "jsonl"))),
    async list(): Promise<SessionSummary[]> {
      let entries: string[];
      try {
        entries = await readdir(directory);
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
      const ids = entries.filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -5)).filter((id) => sessionIdPattern.test(id));
      const sessions = (await Promise.all(ids.map(get))).filter((item) => item !== undefined);
      return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async delete(id: string): Promise<void> {
      await remove(file(id, "jsonl"));
      await remove(file(id, "json"));
    },
  };
}
```

## 2. 注入本地演示模型

保留 `ModelPort` 的边界。收到含「入职笔记」的请求时，模型先发一个工具调用。下一次收到该调用的结果后再分片回答。其他输入用当前消息和上一条用户消息演示会话上下文。每次等待都传入同一个取消信号。

### `handlewriting/src/model/web-demo-model.ts`

```ts
import { setTimeout } from "node:timers/promises";
import type { ModelPort } from "./model-port.ts";

export function createWebDemoModel(): ModelPort {
  return {
    async *stream({ messages, signal }) {
      const latest = messages.at(-1);
      if (latest?.role === "user" && latest.content.includes("入职笔记")) {
        yield { type: "tool_call", call: {
          callId: "web-read", name: "read_note", arguments: { id: "onboarding" },
        } };
        yield { type: "model_end" };
        return;
      }

      const userMessages = messages.filter((message) => message.role === "user");
      const previous = userMessages.at(-2);
      const text = latest?.role === "tool"
        ? latest.result.status === "success"
          ? `已读取工作区里的笔记。\n\n${latest.result.output}`
          : `读取笔记失败：${latest.result.message}`
        : latest?.role === "user"
          ? `收到「${latest.content}」。${previous ? `上一条消息是「${previous.content}」。` : ""}\n\n当前使用本地演示模型。你可以让我读取入职笔记，体验流式回复和工具回填。`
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
```

## 3. 实现 HTTP 和 SSE

`http.ts` 收口请求体校验、JSON 响应、SSE 编码和第 09 章会用到的静态资源读取。发送一条 SSE 后，如果 Node.js 写缓冲已满，就等待 `drain`，并让取消信号结束等待。

`study-server.ts` 将每个对话请求投影为一份临时 Agent 会话。用已提交历史初始化它，把工具、模型与取消信号注入 `runAgentLoop`，再逐个转发 `AgentEvent`。业务流程仍由第 07 章的事件驱动运行时负责。

### `handlewriting/src/server/http.ts`

```ts
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { WebEvent } from "./web-protocol.ts";

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

export async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const type = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "请求需要 application/json。");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 32_768) {
      request.resume();
      throw new HttpError(413, "请求体过大。");
    }
    chunks.push(bytes);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Expected a JSON object");
    }
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "请求需要一个 JSON 对象。");
  }
}

export async function writeEvent(response: ServerResponse, event: WebEvent, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!response.write(`data: ${JSON.stringify(event)}\n\n`)) {
    await once(response, "drain", { signal });
  }
}

export async function serveWeb(
  request: IncomingMessage, response: ServerResponse, pathname: string, directory?: string,
) {
  if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(404, "未找到页面。");
  if (pathname === "/favicon.ico") {
    response.writeHead(204).end();
    return;
  }
  if (directory === undefined) throw new HttpError(404, "Web Shell 尚未构建。");
  const asset = /^\/assets\/([\w-][\w.-]*\.(?:js|css))$/.exec(pathname);
  if (pathname !== "/" && !asset) throw new HttpError(404, "未找到页面。");
  const relative = asset ? join("assets", asset[1]) : "index.html";
  const contentType = relative.endsWith(".js") ? "text/javascript" :
    relative.endsWith(".css") ? "text/css" : "text/html";
  const body = await readFile(join(directory, relative)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new HttpError(404, "Web Shell 资源尚未构建或不存在。");
    throw error;
  });
  response.writeHead(200, {
    "Content-Type": `${contentType}; charset=utf-8`,
    "Cache-Control": asset ? "public, max-age=3600" : "no-cache",
  });
  response.end(request.method === "HEAD" ? undefined : body);
}
```

### `handlewriting/src/server/study-server.ts`

```ts
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { runAgentLoop } from "../core/agent-loop.ts";
import { createSession } from "../core/session.ts";
import type { ModelPort } from "../model/model-port.ts";
import { createWebDemoModel } from "../model/web-demo-model.ts";
import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
import { createReadNoteTool } from "../tools/read-note.ts";
import { createToolRegistry } from "../tools/tool-registry.ts";
import { HttpError, readJson, sendJson, serveWeb, writeEvent } from "./http.ts";
import { createSessionStore, sessionIdPattern, UNTITLED } from "./session-store.ts";
import type { SessionSummary } from "./web-protocol.ts";

export interface StudyServerOptions {
  readonly dataDirectory: string;
  readonly webDirectory?: string;
  readonly notes: Readonly<Record<string, Note>>;
  readonly createModel?: () => ModelPort;
}

function field(value: unknown, name: string, limit: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new HttpError(400, `${name}不能为空，长度上限为 ${limit}。`);
  }
  return value.trim();
}

export function createStudyServer(options: StudyServerOptions) {
  const sessions = createSessionStore(options.dataDirectory);
  const occupied = new Set<string>();
  const createModel = options.createModel ?? createWebDemoModel;

  async function requireSession(id: string) {
    const session = await sessions.get(id);
    if (!session) throw new HttpError(404, "会话不存在。");
    return session;
  }

  async function streamTurn(response: ServerResponse, summary: SessionSummary, prompt: string) {
    const transcript = sessions.transcript(summary.id);
    const history = await transcript.load(summary.id);
    if (response.destroyed) return;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    response.once("close", disconnect);
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    });
    response.flushHeaders();

    try {
      for await (const event of runAgentLoop({
        prompt,
        model: createModel(),
        notes: options.notes,
        registry: createToolRegistry([createReadNoteTool(createNoteWorkspace(options.notes))]),
        session: createSession(summary.id, history),
        signal: controller.signal,
        transcript,
        orchestration: "events",
      })) {
        if (event.type === "turn_end" && event.reason === "completed") {
          const title = history.length === 0 && summary.title === UNTITLED
            ? [...prompt.replace(/\s+/g, " ")].slice(0, 36).join("")
            : summary.title;
          await sessions.save(summary.id, title);
        }
        await writeEvent(response, event, controller.signal);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        await writeEvent(response, {
          type: "stream_error", message: error instanceof Error ? error.message : "本轮对话失败。",
        }, controller.signal);
      }
    } finally {
      response.removeListener("close", disconnect);
      if (!response.destroyed) response.end();
    }
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    const host = request.headers.host;
    if (!host || !/^(?:127\.0\.0\.1|localhost)(?::[0-9]+)?$/i.test(host)) {
      throw new HttpError(403, "Web Shell 仅接受本机地址。");
    }
    const origin = request.headers.origin;
    if (origin && origin !== `http://${host}`) {
      throw new HttpError(403, "Web Shell 仅接受同源请求。");
    }
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const method = request.method;
    if (pathname === "/api/sessions") {
      if (method === "GET") return sendJson(response, 200, await sessions.list());
      if (method === "POST") {
        await readJson(request);
        return sendJson(response, 201, await sessions.create());
      }
    }

    const match = /^\/api\/sessions\/([^/]+)(\/turns)?$/.exec(pathname);
    if (match && sessionIdPattern.test(match[1])) {
      const [, id, turns] = match;
      if (!turns && method === "GET") {
        const session = await requireSession(id);
        return sendJson(response, 200, { session, messages: await sessions.transcript(id).load(id) });
      }
      if ((turns && method === "POST") || (!turns && (method === "PATCH" || method === "DELETE"))) {
        if (occupied.has(id)) throw new HttpError(409, "此会话正在处理请求。");
        occupied.add(id);
        try {
          const session = await requireSession(id);
          if (method === "DELETE") {
            await sessions.delete(id);
            response.writeHead(204).end();
            return;
          }
          const body = await readJson(request);
          if (turns) {
            await streamTurn(response, session, field(body.prompt, "消息", 4000));
          } else {
            sendJson(response, 200, await sessions.save(id, field(body.title, "标题", 80)));
          }
        } finally {
          occupied.delete(id);
        }
        return;
      }
    }

    if (pathname.startsWith("/api/")) throw new HttpError(404, "未找到接口或会话。");
    await serveWeb(request, response, pathname, options.webDirectory);
  }

  return createServer((request, response) => {
    void route(request, response).catch((error: unknown) => {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) {
        response.end();
        return;
      }
      if (error instanceof HttpError) sendJson(response, error.status, { error: error.message });
      else {
        console.error(error);
        sendJson(response, 500, { error: "服务暂时无法处理请求。" });
      }
    });
  });
}
```

## 4. 配置入口与模型供应方

在 `handlewriting/src/model/chat-completions.ts` 的 `ChatCompletionsOptions` 中，在 `readonly model: string;` 后添加下面一行。

```ts
readonly apiKey?: string;
```

同一文件中，在请求的 `headers` 对象里保留 `Content-Type` 和 `Accept`，加上条件请求头。再在 `fetch` 选项里加入 `redirect`，发出带密钥的请求时遇到重定向即报错。

```ts
headers: {
  "Content-Type": "application/json",
  Accept: "text/event-stream",
  ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
},
redirect: options.apiKey ? "error" : "follow",
```

入口从 `fixtures/onboarding.json` 加载笔记。数据目录按参考版或手写版分开，方便比较两个实现。

### `handlewriting/src/server/main.ts`

```ts
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createChatCompletionsModel } from "../model/chat-completions.ts";
import type { Note } from "../storage/note-workspace.ts";
import { createStudyServer } from "./study-server.ts";

const project = fileURLToPath(new URL("../../../", import.meta.url));
const variant = basename(fileURLToPath(new URL("../../", import.meta.url)));
const { notes } = JSON.parse(await readFile(resolve(project, "fixtures/onboarding.json"), "utf8")) as {
  notes: Readonly<Record<string, Note>>;
};
const endpoint = process.env.QWEN_STUDY_CHAT_ENDPOINT;
const chat = endpoint ? {
  endpoint: new URL(endpoint),
  model: process.env.QWEN_STUDY_CHAT_MODEL || "study-model",
  apiKey: process.env.QWEN_STUDY_CHAT_API_KEY,
} : undefined;
if (chat && !["http:", "https:"].includes(chat.endpoint.protocol)) {
  throw new Error("QWEN_STUDY_CHAT_ENDPOINT 需要 HTTP 或 HTTPS URL。");
}
const port = Number(process.env.QWEN_STUDY_WEB_PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Web Shell 端口无效。");

const server = createStudyServer({
  dataDirectory: resolve(project, process.env.QWEN_STUDY_WEB_DATA ?? `.web-shell/${variant}`),
  webDirectory: resolve(project, `dist/web-${variant}`),
  notes,
  createModel: chat ? () => createChatCompletionsModel(chat) : undefined,
});
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (typeof address === "object" && address !== null) {
    console.log(`Qwen Study Web Shell http://127.0.0.1:${address.port}`);
  }
});
```

如果要联调兼容 Chat Completions 的模型，在启动服务的 PowerShell 窗口设置 `QWEN_STUDY_CHAT_ENDPOINT` 为供应方的完整接口地址，例如以 `/v1/chat/completions` 结尾的 URL，并设置 `QWEN_STUDY_CHAT_MODEL` 为供应方模型名。接口需要认证时，在同一终端环境中设置 `QWEN_STUDY_CHAT_API_KEY`。该变量由服务端读取并作为 Bearer 请求头发送。默认演示和本章验收均不需要这些变量。

`QWEN_STUDY_WEB_PORT` 可以更换端口，`QWEN_STUDY_WEB_DATA` 可以指定数据目录。相对目录以项目根目录为基准。默认数据位于 `.web-shell/reference/` 或 `.web-shell/handlewriting/`。

## 验收

```powershell
npm run test:chapter-08
npm run test:chapter-08 -- handlewriting
npm run typecheck
```

四项自动验收覆盖会话增删改查与删除文件、文本分片和工具回填及重启恢复、断连取消与同会话冲突、跨源与非法输入。不需要预先启动服务。手写版还可以运行 `npm run web:server:handwriting`，按开头步骤重新体验 curl 演示。完成后继续[第 09 章 · React Web Shell](09-react-web-shell.md)。
