# 第 12 章 · 本地工作区工具与网页审批

完成[第 11 章](11-web-shell-react-markdown.md)后，模型已能流式对话。本章让它提出本地工具调用，并在页面批准后执行。对照 Qwen Code 同一提交下的 `packages/core/src/tools/shell.ts`、`packages/core/src/tools/read-file.ts` 和 `packages/web-shell/client/components/managed/managed-approval.ts`，关注工具执行和宿主确认之间的交接。学习版复用第 03 章的 `ApprovalPort` 与第 07 章的 Agent 事件流。

## 先体验

启动 Web Shell，选择「本地模拟」，发送下表中的消息。使用应用自带的 `fixtures/` 即可体验。要改用自己的练习目录，在启动前将 `QWEN_STUDY_WEB_WORKSPACE` 指向该目录。

| 模拟模型输入 | 工具 | 批准后结果 |
| --- | --- | --- |
| 列出工作区文件 | `run_command` | 执行 PowerShell 的 `Get-ChildItem -Name`，在当前工作区列出条目 |
| 显示当前目录 | `run_command` | 执行 `Get-Location` |
| 显示当前时间 | `run_command` | 执行 `Get-Date` |
| 读取文件 onboarding.json | `read_file` | 读取工作区内的 UTF-8 文本 |

Windows 使用系统自带的 Windows PowerShell，其他平台执行命令需要已安装的 `pwsh`。使用真实模型时也会提供这两种工具的 Schema。供应方须支持工具调用。网页会在真实模型的审批卡上提示，批准执行后，结果会随下一次模型请求发给当前供应方。

## 实现顺序

1. 在 `src/tools/local-workspace.ts` 声明两个 Schema。文件工具先检查相对路径和扩展名，在执行时解析真实路径并检查工作区归属，最多读取 32 KiB UTF-8 文本。PowerShell 工具只接受三条固定命令，把白名单映射到本机脚本，通过 `execFile` 运行，没有用户提供的命令拼接。子进程不开启 Profile，接收取消信号，有 5 秒超时和输出大小限制。
2. 加入 `createApprovalBroker`。当前会话的审批只有一个令牌，随 `approval_requested` 通过 SSE 下发。浏览器通过 `POST /api/sessions/:id/approval` 提交决定。令牌终结后即失效，断连或等待两分钟也会结束审批。相同会话仍保持一轮对话互斥，审批路由单独处理才能在这一轮中解开等待。
3. 在 Agent 宿主入口注册工具，权限策略设为 `ask`。沿用现有 `runTool` 的参数验证、批准、取消与结果回填。扩展本地模拟模型以准确发出示例调用。工具完成后由 `callId` 把结果递交下一模型轮。
4. 在 `useConversation` 消费审批事件，将工具参数呈现给 `ToolApproval`。审批按钮提交时保持对话 SSE 打开，也可点击「停止回复」取消整轮。工具结果和助手回复依然按已有的轮次边界持久化。

## 验收

```powershell
npm run test:chapter-12
npm run test:chapter-12 -- handlewriting
npm run typecheck
npm run typecheck:web
```

自动检查会实际运行 PowerShell，验证等待时没有工具结果、只接收本会话的一次批准、工具结果保留 `callId`，并覆盖拒绝、取消、路径穿越与目录链接。网页自验时先拒绝一次 `读取文件 onboarding.json`，再在另一轮批准它。第三次收到审批卡时点击「停止回复」，刷新后应只有已完成的轮次。最后批准「列出工作区文件」，应看到 `onboarding.json`。

## 手写实现补丁

从第 11 章完成态开始，可以把下方补丁保存为 UTF-8 无 BOM 的 `chapter-12.patch`，在项目根目录运行 `git apply --check chapter-12.patch` 和 `git apply chapter-12.patch`。学完后回到 [README 全量验收](../README.md#整体验收)。

````diff
--- a/handlewriting/src/model/web-demo-model.ts
+++ b/handlewriting/src/model/web-demo-model.ts
@@ -1,4 +1,5 @@
 import { setTimeout } from "node:timers/promises";
+import type { ToolCall } from "../core/protocol.ts";
 import type { ModelPort } from "./model-port.ts";
 
 interface DemoReply {
@@ -96,7 +97,25 @@
 
 - 输入含 **入职笔记**：体验 \`read_note\` 工具调用回填
 - 输入含 **学习计划**：查看一份带表格与任务清单的 Markdown 回复
-- 输入含 **示例** 或 **渲染**：查看覆盖全部常用语法的 Markdown 验收样例`;
+- 输入含 **示例** 或 **渲染**：查看覆盖全部常用语法的 Markdown 验收样例
+- 输入 **列出工作区文件** 或 **读取文件 onboarding.json**：体验本地工具审批`;
+
+const localCommands = new Map([
+  ["列出工作区文件", "Get-ChildItem -Name"], ["显示当前目录", "Get-Location"], ["显示当前时间", "Get-Date"],
+]);
+
+function localCall(prompt: string): ToolCall | undefined {
+  const file = /^读取文件\s+(.+)$/s.exec(prompt.trim());
+  if (file) return { callId: "web-file", name: "read_file", arguments: { path: file[1].trim() } };
+  const command = localCommands.get(prompt.trim());
+  return command ? { callId: "web-command", name: "run_command", arguments: { command } } : undefined;
+}
+
+function toolReply(output: string) {
+  const preview = output.slice(0, 1200);
+  const fence = "`".repeat(Math.max(3, ...Array.from(preview.matchAll(/`+/g), ([part]) => part.length + 1)));
+  return `### 工具结果\n\n${fence}text\n${preview}\n${fence}${preview.length < output.length ? "\n\n已省略结果余下部分。" : ""}`;
+}
 
 export function createWebDemoModel(): ModelPort {
   const replies: readonly DemoReply[] = [
@@ -105,8 +124,14 @@
   ];
 
   return {
-    async *stream({ messages, signal }) {
+    async *stream({ messages, signal, toolSchemas }) {
       const latest = messages.at(-1);
+      const local = latest?.role === "user" ? localCall(latest.content) : undefined;
+      if (local && toolSchemas.some(({ name }) => name === local.name)) {
+        yield { type: "tool_call", call: local };
+        yield { type: "model_end" };
+        return;
+      }
       if (latest?.role === "user" && latest.content.includes("入职笔记")) {
         yield { type: "tool_call", call: {
           callId: "web-read", name: "read_note", arguments: { id: "onboarding" },
@@ -118,7 +143,9 @@
       const userMessages = messages.filter((message) => message.role === "user");
       const previous = userMessages.at(-2)?.content;
       const text = latest?.role === "tool"
-        ? latest.result.status === "success"
+        ? latest.result.callId !== "web-read"
+          ? latest.result.status === "success" ? toolReply(latest.result.output) : `工具未执行或执行失败：${latest.result.message}`
+          : latest.result.status === "success"
           ? `已读取工作区里的笔记。\n\n### 入职笔记\n\n> ${latest.result.output.replace("\n", "\n> ")}\n\n接下来可以把正文改写成学习计划，试试发送 **学习计划**。`
           : `读取笔记失败：${latest.result.message}`
         : latest?.role === "user"
--- /dev/null
+++ b/handlewriting/src/server/approval-broker.ts
@@ -0,0 +1,37 @@
+import { randomUUID } from "node:crypto";
+import type { ApprovalPort } from "../permissions/policy.ts";
+import type { WebApproval } from "./web-protocol.ts";
+
+export function createApprovalBroker() {
+  const pending = new Map<string, { token: string; decide: (approved: boolean) => void }>();
+  function decide(sessionId: string, token: string, approved: boolean) {
+    const request = pending.get(sessionId);
+    if (!request || request.token !== token) return false;
+    pending.delete(sessionId);
+    request.decide(approved);
+    return true;
+  }
+  return {
+    forSession(sessionId: string, publish: (request: WebApproval) => Promise<void>): ApprovalPort {
+      return {
+        async request(call, signal) {
+          signal.throwIfAborted();
+          const token = randomUUID();
+          const decision = new Promise<boolean>((resolve) => pending.set(sessionId, { token, decide: resolve }));
+          const cancel = () => { decide(sessionId, token, false); };
+          signal.addEventListener("abort", cancel, { once: true });
+          const timer = setTimeout(cancel, 120_000);
+          try {
+            await publish({ token, call });
+            return await decision;
+          } finally {
+            clearTimeout(timer);
+            signal.removeEventListener("abort", cancel);
+            if (pending.get(sessionId)?.token === token) pending.delete(sessionId);
+          }
+        },
+      };
+    },
+    resolve: decide,
+  };
+}
--- a/handlewriting/src/server/main.ts
+++ b/handlewriting/src/server/main.ts
@@ -23,6 +23,7 @@
   webDirectory: resolve(project, `dist/web-${variant}`),
   notes,
   provider: chat,
+  workspaceDirectory: resolve(project, process.env.QWEN_STUDY_WEB_WORKSPACE ?? "fixtures"),
 });
 server.listen(port, "127.0.0.1", () => {
   const address = server.address();
--- a/handlewriting/src/server/study-server.ts
+++ b/handlewriting/src/server/study-server.ts
@@ -2,13 +2,16 @@
 import { runAgentLoop } from "../core/agent-loop.ts";
 import { createSession } from "../core/session.ts";
 import type { ModelPort } from "../model/model-port.ts";
+import { createPermissionPolicy } from "../permissions/policy.ts";
 import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
+import { createLocalTools } from "../tools/local-workspace.ts";
 import { createReadNoteTool } from "../tools/read-note.ts";
 import { createToolRegistry } from "../tools/tool-registry.ts";
 import { HttpError, readJson, sendJson, serveWeb, writeEvent } from "./http.ts";
 import { createModelCatalog, type ProviderSeed } from "./model-catalog.ts";
 import { createSessionStore, sessionIdPattern, UNTITLED } from "./session-store.ts";
 import type { SessionSummary } from "./web-protocol.ts";
+import { createApprovalBroker } from "./approval-broker.ts";
 
 export interface StudyServerOptions {
   readonly dataDirectory: string;
@@ -16,6 +19,7 @@
   readonly notes: Readonly<Record<string, Note>>;
   readonly createModel?: () => ModelPort;
   readonly provider?: ProviderSeed;
+  readonly workspaceDirectory?: string;
 }
 
 function field(value: unknown, name: string, limit: number): string {
@@ -29,6 +33,10 @@
   const sessions = createSessionStore(options.dataDirectory);
   const occupied = new Set<string>();
   const models = createModelCatalog(options.provider, options.createModel);
+  const approvals = createApprovalBroker();
+  const localTools = options.workspaceDirectory ? createLocalTools(options.workspaceDirectory) : [];
+  const registry = createToolRegistry([createReadNoteTool(createNoteWorkspace(options.notes)), ...localTools]);
+  const policy = createPermissionPolicy({ ask: localTools.map(({ schema }) => schema.name) });
 
   async function requireSession(id: string) {
     const session = await sessions.get(id);
@@ -56,7 +64,10 @@
         prompt,
         model,
         notes: options.notes,
-        registry: createToolRegistry([createReadNoteTool(createNoteWorkspace(options.notes))]),
+        registry,
+        policy,
+        approval: approvals.forSession(summary.id, (request) =>
+          writeEvent(response, { type: "approval_requested", request }, controller.signal)),
         session: createSession(summary.id, history),
         signal: controller.signal,
         transcript,
@@ -112,14 +123,24 @@
       }
     }
 
-    const match = /^\/api\/sessions\/([^/]+)(\/turns)?$/.exec(pathname);
+    const match = /^\/api\/sessions\/([^/]+)(\/turns|\/approval)?$/.exec(pathname);
     if (match && sessionIdPattern.test(match[1])) {
-      const [, id, turns] = match;
-      if (!turns && method === "GET") {
+      const [, id, action] = match;
+      if (action === "/approval" && method === "POST") {
+        const { token, approved } = await readJson(request);
+        if (typeof token !== "string" || typeof approved !== "boolean") {
+          throw new HttpError(400, "审批参数无效。");
+        }
+        if (!approvals.resolve(id, token, approved)) throw new HttpError(409, "该审批已失效。");
+        response.writeHead(204).end();
+        return;
+      }
+      const turns = action === "/turns";
+      if (!action && method === "GET") {
         const session = await requireSession(id);
         return sendJson(response, 200, { session, messages: await sessions.transcript(id).load(id) });
       }
-      if ((turns && method === "POST") || (!turns && (method === "PATCH" || method === "DELETE"))) {
+      if ((turns && method === "POST") || (!action && (method === "PATCH" || method === "DELETE"))) {
         if (occupied.has(id)) throw new HttpError(409, "此会话正在处理请求。");
         occupied.add(id);
         try {
--- a/handlewriting/src/server/web-protocol.ts
+++ b/handlewriting/src/server/web-protocol.ts
@@ -1,4 +1,4 @@
-import type { AgentEvent, Message } from "../core/protocol.ts";
+import type { AgentEvent, Message, ToolCall } from "../core/protocol.ts";
 
 export interface SessionSummary {
   readonly id: string;
@@ -22,4 +22,11 @@
   readonly messages: readonly Message[];
 }
 
-export type WebEvent = AgentEvent | { readonly type: "stream_error"; readonly message: string };
+export interface WebApproval {
+  readonly token: string;
+  readonly call: ToolCall;
+}
+
+export type WebEvent = AgentEvent
+  | { readonly type: "approval_requested"; readonly request: WebApproval }
+  | { readonly type: "stream_error"; readonly message: string };
--- /dev/null
+++ b/handlewriting/src/tools/local-workspace.ts
@@ -0,0 +1,107 @@
+import { execFile } from "node:child_process";
+import { open, realpath, stat } from "node:fs/promises";
+import { isAbsolute, join, relative, resolve, sep } from "node:path";
+import { promisify } from "node:util";
+import type { Tool } from "./tool-registry.ts";
+
+const run = promisify(execFile);
+const maxBytes = 32_768;
+const textFile = /\.(md|txt|json|jsonl|csv|ya?ml|ts|tsx|js|mjs|jsx|css|html)$/i;
+export const operations = {
+  "Get-ChildItem -Name": "Get-ChildItem -LiteralPath . -Name",
+  "Get-Location": "(Get-Location).Path",
+  "Get-Date": "Get-Date -Format o",
+} as const;
+
+function readPath(input: unknown) {
+  const path = readField(input, "path");
+  if (typeof path !== "string" || path.length > 240 ||
+    /[:*?"<>|\u0000-\u001f]/.test(path) ||
+    path.split(/[\\/]/).some((part) => !part || part.startsWith(".") || /[. ]$/.test(part)) ||
+    !textFile.test(path)) {
+    throw new Error("请输入工作区内可读文本的相对路径，例如 onboarding.json。");
+  }
+  return path;
+}
+
+function readField(value: unknown, name: string): unknown {
+  return value !== null && typeof value === "object" ? Reflect.get(value, name) : undefined;
+}
+
+function command(input: unknown): keyof typeof operations {
+  const value = readField(input, "command");
+  if (typeof value !== "string" || !Object.hasOwn(operations, value)) {
+    throw new Error("请选择 Get-ChildItem -Name、Get-Location 或 Get-Date。");
+  }
+  return value as keyof typeof operations;
+}
+
+export function createLocalTools(rootPath: string): Tool[] {
+  return [
+    {
+      schema: {
+        name: "read_file",
+        description: "读取工作区内的 UTF-8 文本，例如 onboarding.json。需要用户批准。",
+        inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
+      },
+      validate: readPath,
+      async execute(input, signal) {
+        const path = readPath(input);
+        const root = await realpath(rootPath);
+        const target = await realpath(resolve(root, path));
+        const inside = relative(root, target);
+        if (isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`)) {
+          throw new Error("文件必须位于工作区内。");
+        }
+        readPath({ path: inside });
+        if (!(await stat(target)).isFile()) throw new Error("只支持普通文本文件。");
+        signal.throwIfAborted();
+        const file = await open(target, "r");
+        try {
+          if (!(await file.stat()).isFile()) throw new Error("只支持普通文本文件。");
+          const buffer = Buffer.alloc(maxBytes + 1);
+          let used = 0;
+          while (used < buffer.length) {
+            signal.throwIfAborted();
+            const { bytesRead } = await file.read(buffer, used, buffer.length - used, null);
+            if (!bytesRead) break;
+            used += bytesRead;
+          }
+          if (used > maxBytes) throw new Error("文件超过 32 KiB。");
+          if (buffer.subarray(0, used).includes(0)) throw new Error("文件不是 UTF-8 文本。");
+          return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
+        } finally {
+          await file.close();
+        }
+      },
+    },
+    {
+      schema: {
+        name: "run_command",
+        description: "用本机 PowerShell 查看工作区列表、当前目录或时间。需要用户批准。",
+        inputSchema: {
+          type: "object", properties: { command: { type: "string", enum: Object.keys(operations) } },
+          required: ["command"], additionalProperties: false,
+        },
+      },
+      validate: command,
+      async execute(input, signal) {
+        const fixedScript = operations[command(input)];
+        const cwd = await realpath(rootPath);
+        const executable = process.platform === "win32"
+          ? join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
+          : "pwsh";
+        const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop'; ${fixedScript}`;
+        const systemRoot = process.env.SystemRoot;
+        signal.throwIfAborted();
+        const { stdout } = await run(executable, [
+          "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
+        ], {
+          cwd, signal, maxBuffer: maxBytes, timeout: 5000, windowsHide: true,
+          env: { PATH: process.env.PATH, ...(systemRoot ? { SystemRoot: systemRoot } : {}) },
+        });
+        return stdout.trim() || "命令完成，未返回输出。";
+      },
+    },
+  ];
+}
--- a/handlewriting/web/src/App.tsx
+++ b/handlewriting/web/src/App.tsx
@@ -75,6 +75,7 @@
         </>}
       </header>
       <Conversation key={sessions.selected ?? "empty"} messages={sessions.current?.messages ?? noMessages} pending={chat.pending}
+        deciding={chat.deciding} decide={(approved) => void chat.decide(approved)} remote={modelId !== "demo"}
         loading={sessions.loading || Boolean(sessions.selected && !sessions.current && !chat.pending && !error)}
         suggest={(text) => { setDraft(text); field.current?.focus(); }} />
       <Composer field={field} draft={draft} onDraft={setDraft} submit={submit} stop={chat.stop}
--- a/handlewriting/web/src/api.ts
+++ b/handlewriting/web/src/api.ts
@@ -36,6 +36,12 @@
   await checked(await fetch(pathFor(id), { method: "DELETE" }));
 }
 
+export async function replyToApproval(id: string, token: string, approved: boolean): Promise<void> {
+  await checked(await fetch(`${pathFor(id)}/approval`, {
+    method: "POST", headers: jsonHeaders, body: JSON.stringify({ token, approved }),
+  }));
+}
+
 export async function streamTurn(
   id: string, prompt: string, modelId: string, signal: AbortSignal, onEvent: (event: WebEvent) => void,
 ): Promise<TurnEndReason> {
--- a/handlewriting/web/src/chat/Conversation.tsx
+++ b/handlewriting/web/src/chat/Conversation.tsx
@@ -2,8 +2,9 @@
 import type { Message } from "../../../src/core/protocol.ts";
 import type { PendingTurn } from "./useConversation.ts";
 import { Markdown } from "./Markdown.tsx";
+import { ToolApproval } from "./ToolApproval.tsx";
 
-const suggestions = ["读取我的入职笔记", "用 Markdown 展示学习任务"];
+const suggestions = ["读取我的入职笔记", "用 Markdown 展示学习任务", "列出工作区文件"];
 
 function Bubble({ author, content, streaming = false }: {
   author: "user" | "assistant"; content: string; streaming?: boolean;
@@ -17,8 +18,9 @@
   </article>;
 }
 
-export function Conversation({ messages, pending, loading, suggest }: {
+export function Conversation({ messages, pending, loading, suggest, deciding, decide, remote }: {
   messages: readonly Message[]; pending?: PendingTurn; loading: boolean; suggest: (text: string) => void;
+  deciding: boolean; decide: (approved: boolean) => void; remote: boolean;
 }) {
   const scroll = useRef<HTMLDivElement>(null);
   const follow = useRef(true);
@@ -44,6 +46,7 @@
       {pending && <>
         <Bubble author="user" content={pending.prompt} />
         <Bubble author="assistant" content={pending.reply || pending.activity || "正在回复…"} streaming />
+        {pending.approval && <ToolApproval request={pending.approval} deciding={deciding} decide={decide} remote={remote} />}
         <span className="sr-only" role="status">{pending.activity || "正在回复"}</span>
       </>}
     </section>
--- /dev/null
+++ b/handlewriting/web/src/chat/ToolApproval.tsx
@@ -0,0 +1,20 @@
+import type { WebApproval } from "../../../src/server/web-protocol.ts";
+
+export function ToolApproval({ request, deciding, decide, remote }: {
+  request: WebApproval; deciding: boolean; decide: (approved: boolean) => void; remote: boolean;
+}) {
+  const { call } = request;
+  const command = call.name === "run_command";
+  const args = call.arguments as { path?: string; command?: string };
+  return <section className="tool-approval" aria-label="工具审批">
+    <div>
+      <h3>{command ? "运行 PowerShell 命令" : "读取工作区文件"}</h3>
+      <code>{command ? args.command : args.path}</code>
+      {remote && <p>批准后，工具结果会发给当前模型供应方。</p>}
+    </div>
+    <div className="tool-approval-actions">
+      <button type="button" disabled={deciding} onClick={() => decide(false)}>拒绝</button>
+      <button type="button" disabled={deciding} onClick={() => decide(true)}>批准一次</button>
+    </div>
+  </section>;
+}
--- a/handlewriting/web/src/chat/useConversation.ts
+++ b/handlewriting/web/src/chat/useConversation.ts
@@ -1,19 +1,22 @@
 import { useEffect, useRef, useState } from "react";
-import type { WebEvent } from "../../../src/server/web-protocol.ts";
-import { streamTurn } from "../api.ts";
+import type { WebApproval, WebEvent } from "../../../src/server/web-protocol.ts";
+import { replyToApproval, streamTurn } from "../api.ts";
 import { describeError } from "../sessions/useSessions.ts";
 
 export interface PendingTurn {
   readonly prompt: string;
   readonly reply: string;
   readonly activity: string;
+  readonly approval?: WebApproval;
+  readonly sessionId?: string;
 }
 
 export function applyEvent(turn: PendingTurn, event: WebEvent): PendingTurn {
   switch (event.type) {
     case "text_delta": return { ...turn, reply: turn.reply + event.text, activity: "" };
     case "tool_requested": return { ...turn, activity: `正在调用 ${event.call.name}…` };
-    case "tool_result": return { ...turn, activity: `工具结果 · ${event.result.status}` };
+    case "approval_requested": return { ...turn, approval: event.request, activity: "等待工具审批" };
+    case "tool_result": return { ...turn, approval: undefined, activity: `工具结果 · ${event.result.status}` };
     default: return turn;
   }
 }
@@ -24,6 +27,7 @@
   addSession: () => Promise<string>; refreshSession: (id: string) => Promise<void>; onError: (message: string) => void;
 }) {
   const [pending, setPending] = useState<PendingTurn>();
+  const [deciding, setDeciding] = useState(false);
   const active = useRef<AbortController | undefined>(undefined);
 
   useEffect(() => () => active.current?.abort(), []);
@@ -39,7 +43,7 @@
       id ??= await addSession();
       controller.signal.throwIfAborted();
       const reason = await streamTurn(id, prompt, modelId, controller.signal, (event) => {
-        setPending((turn) => turn && applyEvent(turn, event));
+        setPending((turn) => turn && applyEvent({ ...turn, sessionId: id }, event));
       });
       if (reason !== "completed" && reason !== "cancelled") onError("本轮未完成，请重新发送。");
     } catch (failure) {
@@ -56,5 +60,18 @@
     }
   }
 
-  return { pending, send, stop: () => active.current?.abort() };
+  async function decide(approved: boolean) {
+    if (!pending?.approval || !pending.sessionId || deciding) return;
+    const controller = active.current;
+    setDeciding(true);
+    try {
+      await replyToApproval(pending.sessionId, pending.approval.token, approved);
+    } catch (failure) {
+      if (controller && !controller.signal.aborted && active.current === controller) onError(describeError(failure));
+    } finally {
+      setDeciding(false);
+    }
+  }
+
+  return { pending, send, deciding, decide, stop: () => active.current?.abort() };
 }
--- a/handlewriting/web/src/styles.css
+++ b/handlewriting/web/src/styles.css
@@ -130,6 +130,13 @@
 .markdown-body a { color: #4f3daa; }
 .message.assistant > div { min-width: 0; }
 .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
+.tool-approval { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin: 0 0 24px 45px; padding: 16px; color: #3b2f49; background: #fff7e9; border: 1px solid #eed8af; border-radius: 12px; }
+.tool-approval h3, .tool-approval p { margin: 0 0 5px; font-size: .9rem; }
+.tool-approval p { margin: 6px 0 0; }
+.tool-approval code { overflow-wrap: anywhere; }
+.tool-approval-actions { display: flex; gap: 8px; }
+.tool-approval-actions button { padding: 6px 11px; border: 1px solid #dfccac; border-radius: 7px; background: #fff; color: #483653; }
+.tool-approval-actions button:last-child { color: #fff; border-color: #58419c; background: #58419c; }
 @media (max-width: 680px) {
   .sidebar .settings-toggle { margin: 0; padding: 6px 10px; }
   .session-filter { grid-column: 1 / -1; margin: 0; }
````
