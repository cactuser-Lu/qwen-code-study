# 第 10 章 · 模型下拉框与真实 API

完成[第 09 章](09-react-web-shell.md)后，页面可以流式对话，但真实供应方只能在启动时配置。本章让页面可以在本地模拟和一个或多个真实模型间切换。Qwen Code 的 `packages/web-shell/client/modelManagement.ts` 与 `hooks/useModelConfigurations.ts` 把配置后的候选项交给模型选择器。学习版沿用这个职责划分，由本地服务保存供应方配置。

## 先体验

在项目根目录运行 `npm run web`，打开 `http://127.0.0.1:4173`。先使用下拉框中的「本地模拟」发一条消息。接入供应方时打开「模型设置」，填写 **完整的 Chat Completions 请求地址**、供应方账号可用的模型 ID 和 API Key。多个模型 ID 用逗号或换行分开。保存后，选择一个真实模型，再发一条提问。使用阿里云百炼时，端点与可用模型以账号开通的区域及工作空间为准。[Qwen Code 官方架构](https://qwenlm.github.io/qwen-code-docs/zh/developers/architecture/) · [阿里云兼容接口文档](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope)

网页输入的密钥和供应方设置仅保留在当前服务进程，刷新页面可以继续使用。需要每次启动自动加载时，在终端环境设置 `QWEN_STUDY_CHAT_ENDPOINT`、`QWEN_STUDY_CHAT_API_KEY` 和 `QWEN_STUDY_CHAT_MODELS`。后者以逗号分隔，也兼容第 08 章的单数变量 `QWEN_STUDY_CHAT_MODEL`。建议通过本机的环境配置提供密钥，勿把密钥放进会话内容或仓库。

## 实现顺序

1. 在 `src/server/web-protocol.ts` 增加公开模型配置结构，在会话摘要加可选的 `modelId`，让历史会话 JSON 仍可读取。扩展会话仓库的 `save`，重命名时保留已保存的模型选择。
2. 新建 `src/server/model-catalog.ts`。给模拟和供应方模型不同的 ID 命名空间。由 `settings` 投影公开配置，由 `select` 在每轮开始时锁定一个 `ModelPort`。更新配置时先完整校验再替换。换接口域名时，旧密钥不会随新端点发送。
3. 在 server 增加 `GET/PUT/DELETE /api/model-settings`，以及 `POST /turns` 的可选 `modelId`。先校验并选择模型再写 SSE 响应头。完整对话才把所选模型写回会话元数据。入口把环境变量作为初始配置交给服务。适配器仍沿用第 06 章的 SSE 契约。
4. 在 `web/src/api.ts` 增加模型配置请求，在网页添加 `ModelSettingsDialog` 与模型下拉框。密码输入只用于提交，公开接口只返回 `hasKey`。同时保存多模型后，切换模型仍沿用当前会话历史。

## 验收

```powershell
npm run test:chapter-10
npm run test:chapter-10 -- handlewriting
npm run typecheck
npm run typecheck:web
```

回环测试验证真实分支收到 Bearer 密钥、正确的模型 ID 和对话历史，两段 SSE 文本被转发。切回模拟后，供应方请求计数保持原值。浏览器如收到 HTTP 401，先核对密钥及端点区域。浏览器如只显示模拟，检查是否已保存至少一个模型。

## 手写实现补丁

从第 09 章完成态开始。按上面的步骤在 `handlewriting/` 中实现，或把以下代码块完整保存为 UTF-8 无 BOM 的 `chapter-10.patch`，从项目根目录执行 `git apply --check chapter-10.patch`、`git apply chapter-10.patch`。也可以逐段按补丁核对手写代码。完成后继续[第 11 章](11-web-shell-react-markdown.md)。

````diff
--- a/handlewriting/src/model/chat-completions.ts
+++ b/handlewriting/src/model/chat-completions.ts
@@ -141,7 +141,8 @@
         if (chunk.error != null) {
           const message = isObject(chunk.error) && typeof chunk.error.message === "string"
             ? chunk.error.message : "未知错误";
-          throw new Error(`Chat Completions 流错误：${message}`);
+          const safeMessage = options.apiKey ? message.replaceAll(options.apiKey, "[已隐藏]") : message;
+          throw new Error(`Chat Completions 流错误：${safeMessage}`);
         }
         if (!Array.isArray(chunk.choices)) throw new Error("Chat Completions 分片缺少 choices。");
         if (chunk.choices.length === 0) continue;
--- a/handlewriting/src/server/main.ts
+++ b/handlewriting/src/server/main.ts
@@ -1,7 +1,6 @@
 import { readFile } from "node:fs/promises";
 import { basename, resolve } from "node:path";
 import { fileURLToPath } from "node:url";
-import { createChatCompletionsModel } from "../model/chat-completions.ts";
 import type { Note } from "../storage/note-workspace.ts";
 import { createStudyServer } from "./study-server.ts";
 
@@ -12,13 +11,10 @@
 };
 const endpoint = process.env.QWEN_STUDY_CHAT_ENDPOINT;
 const chat = endpoint ? {
-  endpoint: new URL(endpoint),
-  model: process.env.QWEN_STUDY_CHAT_MODEL || "study-model",
+  endpoint,
+  models: (process.env.QWEN_STUDY_CHAT_MODELS || process.env.QWEN_STUDY_CHAT_MODEL || "study-model").split(","),
   apiKey: process.env.QWEN_STUDY_CHAT_API_KEY,
 } : undefined;
-if (chat && !["http:", "https:"].includes(chat.endpoint.protocol)) {
-  throw new Error("QWEN_STUDY_CHAT_ENDPOINT 需要 HTTP 或 HTTPS URL。");
-}
 const port = Number(process.env.QWEN_STUDY_WEB_PORT ?? 4173);
 if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Web Shell 端口无效。");
 
@@ -26,7 +22,7 @@
   dataDirectory: resolve(project, process.env.QWEN_STUDY_WEB_DATA ?? `.web-shell/${variant}`),
   webDirectory: resolve(project, `dist/web-${variant}`),
   notes,
-  createModel: chat ? () => createChatCompletionsModel(chat) : undefined,
+  provider: chat,
 });
 server.listen(port, "127.0.0.1", () => {
   const address = server.address();
--- /dev/null
+++ b/handlewriting/src/server/model-catalog.ts
@@ -0,0 +1,76 @@
+import { createChatCompletionsModel } from "../model/chat-completions.ts";
+import type { ModelPort } from "../model/model-port.ts";
+import { createWebDemoModel } from "../model/web-demo-model.ts";
+import { HttpError } from "./http.ts";
+import type { ModelSettings } from "./web-protocol.ts";
+
+export interface ProviderSeed {
+  readonly endpoint: string;
+  readonly models: readonly string[];
+  readonly apiKey?: string;
+}
+
+function validate(seed: ProviderSeed) {
+  let endpoint: URL;
+  try {
+    endpoint = new URL(seed.endpoint);
+  } catch {
+    throw new HttpError(400, "请填写完整的 Chat Completions URL。");
+  }
+  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
+  if ((endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && loopback)) ||
+    endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
+    throw new HttpError(400, "接口需要 HTTPS 或本机 HTTP 地址，URL 中不能写凭据、查询参数或片段。");
+  }
+  const models = [...new Set(seed.models.map((name) => name.trim()))];
+  if (models.length < 1 || models.length > 12 || models.some((name) => !/^[\w][\w./:@-]{0,127}$/.test(name))) {
+    throw new HttpError(400, "请输入 1 至 12 个有效的模型 ID。");
+  }
+  if (seed.apiKey && !/^[\x21-\x7E]{1,2048}$/.test(seed.apiKey)) {
+    throw new HttpError(400, "API Key 格式无效。");
+  }
+  return { endpoint, models, apiKey: seed.apiKey };
+}
+
+const remoteId = (name: string) => `chat:${name}`;
+
+export function createModelCatalog(seed?: ProviderSeed, demo: () => ModelPort = createWebDemoModel) {
+  let provider = seed ? validate(seed) : undefined;
+  const startModel = provider ? remoteId(provider.models[0]) : "demo";
+  return {
+    settings(): ModelSettings {
+      return {
+        defaultModelId: provider?.models.some((name) => remoteId(name) === startModel) ? startModel : "demo",
+        options: [
+          { id: "demo", label: "本地模拟", source: "demo" },
+          ...(provider?.models ?? []).map((name) => ({ id: remoteId(name), label: name, source: "provider" as const })),
+        ],
+        provider: provider ? {
+          endpoint: provider.endpoint.href, modelNames: provider.models, hasKey: Boolean(provider.apiKey),
+        } : undefined,
+      };
+    },
+    configure(input: Record<string, unknown>) {
+      const { endpoint, models, apiKey, clearKey } = input;
+      if (typeof endpoint !== "string" || endpoint.length > 2048 || !Array.isArray(models) ||
+        models.length > 12 || !models.every((name) => typeof name === "string") ||
+        (apiKey !== undefined && (typeof apiKey !== "string" || !apiKey.trim())) ||
+        (clearKey !== undefined && typeof clearKey !== "boolean")) {
+        throw new HttpError(400, "模型配置格式无效。");
+      }
+      const next = validate({ endpoint, models, apiKey: typeof apiKey === "string" ? apiKey.trim() : undefined });
+      const preserved = !clearKey && provider?.endpoint.origin === next.endpoint.origin ? provider?.apiKey : undefined;
+      if (!clearKey && !next.apiKey && provider?.apiKey && !preserved) {
+        throw new HttpError(400, "更换接口域名时，请重新填写 API Key 或勾选清除。");
+      }
+      provider = { ...next, apiKey: clearKey ? undefined : next.apiKey ?? preserved };
+    },
+    remove() { provider = undefined; },
+    select(id: string) {
+      if (id === "demo") return demo();
+      const model = provider?.models.find((name) => remoteId(name) === id);
+      if (!provider || !model) throw new HttpError(400, "所选模型不可用，请重新选择。");
+      return createChatCompletionsModel({ endpoint: provider.endpoint, model, apiKey: provider.apiKey });
+    },
+  };
+}
--- a/handlewriting/src/server/session-store.ts
+++ b/handlewriting/src/server/session-store.ts
@@ -35,8 +35,8 @@
     }
   }
 
-  async function save(id: string, title: string): Promise<SessionSummary> {
-    const summary = { id, title, updatedAt: new Date().toISOString() };
+  async function save(id: string, title: string, modelId?: string): Promise<SessionSummary> {
+    const summary = { id, title, updatedAt: new Date().toISOString(), modelId };
     await mkdir(directory, { recursive: true });
     const path = file(id, "json");
     const temporary = `${path}.${randomUUID()}.tmp`;
--- a/handlewriting/src/server/study-server.ts
+++ b/handlewriting/src/server/study-server.ts
@@ -2,11 +2,11 @@
 import { runAgentLoop } from "../core/agent-loop.ts";
 import { createSession } from "../core/session.ts";
 import type { ModelPort } from "../model/model-port.ts";
-import { createWebDemoModel } from "../model/web-demo-model.ts";
 import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
 import { createReadNoteTool } from "../tools/read-note.ts";
 import { createToolRegistry } from "../tools/tool-registry.ts";
 import { HttpError, readJson, sendJson, serveWeb, writeEvent } from "./http.ts";
+import { createModelCatalog, type ProviderSeed } from "./model-catalog.ts";
 import { createSessionStore, sessionIdPattern, UNTITLED } from "./session-store.ts";
 import type { SessionSummary } from "./web-protocol.ts";
 
@@ -15,6 +15,7 @@
   readonly webDirectory?: string;
   readonly notes: Readonly<Record<string, Note>>;
   readonly createModel?: () => ModelPort;
+  readonly provider?: ProviderSeed;
 }
 
 function field(value: unknown, name: string, limit: number): string {
@@ -27,7 +28,7 @@
 export function createStudyServer(options: StudyServerOptions) {
   const sessions = createSessionStore(options.dataDirectory);
   const occupied = new Set<string>();
-  const createModel = options.createModel ?? createWebDemoModel;
+  const models = createModelCatalog(options.provider, options.createModel);
 
   async function requireSession(id: string) {
     const session = await sessions.get(id);
@@ -35,7 +36,9 @@
     return session;
   }
 
-  async function streamTurn(response: ServerResponse, summary: SessionSummary, prompt: string) {
+  async function streamTurn(
+    response: ServerResponse, summary: SessionSummary, prompt: string, modelId: string, model: ModelPort,
+  ) {
     const transcript = sessions.transcript(summary.id);
     const history = await transcript.load(summary.id);
     if (response.destroyed) return;
@@ -51,7 +54,7 @@
     try {
       for await (const event of runAgentLoop({
         prompt,
-        model: createModel(),
+        model,
         notes: options.notes,
         registry: createToolRegistry([createReadNoteTool(createNoteWorkspace(options.notes))]),
         session: createSession(summary.id, history),
@@ -63,7 +66,7 @@
           const title = history.length === 0 && summary.title === UNTITLED
             ? [...prompt.replace(/\s+/g, " ")].slice(0, 36).join("")
             : summary.title;
-          await sessions.save(summary.id, title);
+          await sessions.save(summary.id, title, modelId);
         }
         await writeEvent(response, event, controller.signal);
       }
@@ -90,6 +93,17 @@
     }
     const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
     const method = request.method;
+    if (pathname === "/api/model-settings") {
+      if (method === "GET") return sendJson(response, 200, models.settings());
+      if (method === "PUT") {
+        models.configure(await readJson(request));
+        return sendJson(response, 200, models.settings());
+      }
+      if (method === "DELETE") {
+        models.remove();
+        return sendJson(response, 200, models.settings());
+      }
+    }
     if (pathname === "/api/sessions") {
       if (method === "GET") return sendJson(response, 200, await sessions.list());
       if (method === "POST") {
@@ -117,9 +131,13 @@
           }
           const body = await readJson(request);
           if (turns) {
-            await streamTurn(response, session, field(body.prompt, "消息", 4000));
+            const modelId = body.modelId === undefined
+              ? session.modelId ?? models.settings().defaultModelId
+              : field(body.modelId, "模型", 140);
+            const model = models.select(modelId);
+            await streamTurn(response, session, field(body.prompt, "消息", 4000), modelId, model);
           } else {
-            sendJson(response, 200, await sessions.save(id, field(body.title, "标题", 80)));
+            sendJson(response, 200, await sessions.save(id, field(body.title, "标题", 80), session.modelId));
           }
         } finally {
           occupied.delete(id);
--- a/handlewriting/src/server/web-protocol.ts
+++ b/handlewriting/src/server/web-protocol.ts
@@ -4,6 +4,17 @@
   readonly id: string;
   readonly title: string;
   readonly updatedAt: string;
+  readonly modelId?: string;
+}
+
+export interface ModelSettings {
+  readonly defaultModelId: string;
+  readonly options: readonly { readonly id: string; readonly label: string; readonly source: "demo" | "provider" }[];
+  readonly provider?: {
+    readonly endpoint: string;
+    readonly modelNames: readonly string[];
+    readonly hasKey: boolean;
+  };
 }
 
 export interface WebSession {
--- a/handlewriting/web/src/App.tsx
+++ b/handlewriting/web/src/App.tsx
@@ -1,7 +1,8 @@
 import { useEffect, useRef, useState } from "react";
 import type { FormEvent, KeyboardEvent } from "react";
-import type { SessionSummary, WebSession } from "../../src/server/web-protocol.ts";
-import { createSession, deleteSession, listSessions, loadSession, renameSession, streamTurn } from "./api.ts";
+import type { ModelSettings, SessionSummary, WebSession } from "../../src/server/web-protocol.ts";
+import { createSession, deleteSession, getModelSettings, listSessions, loadSession, renameSession, streamTurn } from "./api.ts";
+import { ModelSettingsDialog } from "./ModelSettingsDialog.tsx";
 
 const suggestions = ["读取我的入职笔记", "帮我梳理第一个学习任务"];
 const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
@@ -23,18 +24,24 @@
   const [booting, setBooting] = useState(true);
   const [working, setWorking] = useState(false);
   const [editing, setEditing] = useState<string>();
+  const [models, setModels] = useState<ModelSettings>();
+  const [modelChoice, setModelChoice] = useState<string>();
+  const [settingsOpen, setSettingsOpen] = useState(false);
   const scroll = useRef<HTMLDivElement>(null);
   const composer = useRef<HTMLTextAreaElement>(null);
   const stream = useRef<AbortController | undefined>(undefined);
   const active = sessions.find(({ id }) => id === selected);
   const current = detail?.session.id === selected ? detail : undefined;
   const busy = working || pending !== undefined;
+  const preferred = modelChoice ?? active?.modelId ?? models?.defaultModelId;
+  const modelId = models?.options.some(({ id }) => id === preferred) ? preferred as string : "demo";
 
   useEffect(() => {
     const controller = new AbortController();
-    void listSessions(controller.signal).then((items) => {
+    void Promise.all([listSessions(controller.signal), getModelSettings(controller.signal)]).then(([items, settings]) => {
       setSessions(items);
       setSelected(items[0]?.id);
+      setModels(settings);
     }).catch((failure: unknown) => {
       if (!controller.signal.aborted) setError(errorText(failure));
     }).finally(() => {
@@ -62,6 +69,7 @@
 
   function select(id?: string) {
     setSelected(id);
+    setModelChoice(undefined);
     setEditing(undefined);
     setDraft("");
     setError("");
@@ -125,7 +133,7 @@
         setSessions((items) => [session, ...items]);
         setSelected(id);
       }
-      const reason = await streamTurn(id, prompt, controller.signal, (event) => {
+      const reason = await streamTurn(id, prompt, modelId, controller.signal, (event) => {
         if (event.type === "text_delta") {
           setPending((turn) => turn && { ...turn, reply: turn.reply + event.text, activity: "" });
         } else if (event.type === "tool_requested") {
@@ -178,6 +186,7 @@
           ))}
           {!booting && sessions.length === 0 && <p className="empty-list">暂无会话</p>}
         </nav>
+        <button className="settings-toggle" type="button" disabled={busy || booting} onClick={() => setSettingsOpen(true)}>模型设置</button>
       </aside>
       <main className="main">
         <header className="chat-header">
@@ -240,9 +249,20 @@
               )}
             </form>
             <p className="keyboard-hint">Enter 发送 · Shift + Enter 换行</p>
+            <label className="model-picker">模型
+              <select value={modelId} onChange={(event) => setModelChoice(event.target.value)} disabled={busy || booting}>
+                {(models?.options ?? [{ id: "demo", label: "本地模拟" }]).map(({ id, label }) =>
+                  <option key={id} value={id}>{label}</option>)}
+              </select>
+            </label>
           </div>
         </div>
       </main>
+      {settingsOpen && <ModelSettingsDialog settings={models} onClose={() => setSettingsOpen(false)} onChange={(next) => {
+        setModels(next);
+        setModelChoice(next.options.find(({ source }) => source === "provider")?.id ?? "demo");
+        setSettingsOpen(false);
+      }} />}
     </div>
   );
 }
--- /dev/null
+++ b/handlewriting/web/src/ModelSettingsDialog.tsx
@@ -0,0 +1,66 @@
+import { useEffect, useRef, useState, type FormEvent } from "react";
+import type { ModelSettings } from "../../src/server/web-protocol.ts";
+import { clearModelSettings, saveModelSettings } from "./api.ts";
+
+export function ModelSettingsDialog({ settings, onChange, onClose }: {
+  settings?: ModelSettings; onChange: (next: ModelSettings) => void; onClose: () => void;
+}) {
+  const dialog = useRef<HTMLDialogElement>(null);
+  const [endpoint, setEndpoint] = useState(settings?.provider?.endpoint ?? "");
+  const [models, setModels] = useState(settings?.provider?.modelNames.join(", ") ?? "");
+  const [key, setKey] = useState("");
+  const [clearKey, setClearKey] = useState(false);
+  const [saving, setSaving] = useState(false);
+  const [error, setError] = useState("");
+
+  useEffect(() => { dialog.current?.showModal(); }, []);
+
+  async function apply(action: () => Promise<ModelSettings>) {
+    setSaving(true);
+    setError("");
+    try {
+      const next = await action();
+      setKey("");
+      onChange(next);
+    } catch (failure) {
+      setError(failure instanceof Error ? failure.message : "配置保存失败。");
+    } finally {
+      setSaving(false);
+    }
+  }
+
+  function save(event: FormEvent) {
+    event.preventDefault();
+    void apply(() => saveModelSettings({
+      endpoint: endpoint.trim(), models: models.split(/[,，\n]+/).map((name) => name.trim()).filter(Boolean),
+      apiKey: key.trim() || undefined, clearKey,
+    }));
+  }
+
+  return (
+    <dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title"
+      onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
+      <form onSubmit={save}>
+        <h2 id="settings-title">模型设置</h2>
+        <p>本地模拟无需配置。真实模型使用兼容 Chat Completions 的接口。</p>
+        <label>接口地址<input type="url" required value={endpoint} onChange={(event) => setEndpoint(event.target.value)}
+          placeholder="https://…/v1/chat/completions" /></label>
+        <label>模型 ID<textarea required rows={2} value={models} onChange={(event) => setModels(event.target.value)}
+          placeholder="qwen-plus, qwen-flash" /></label>
+        <label>API Key<input type="password" autoComplete="off" value={key} disabled={clearKey}
+          onChange={(event) => setKey(event.target.value)} placeholder={settings?.provider?.hasKey ? "已配置，留空保留" : "按供应商要求填写"} /></label>
+        {settings?.provider?.hasKey && <label className="check">
+          <input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />清除已存密钥
+        </label>}
+        <p>逗号或换行可分隔多个模型。网页设置保存在当前服务进程。</p>
+        <p>选择真实模型发送时，当前会话历史和工具结果也会发给供应方。</p>
+        {error && <p role="alert" className="error">{error}</p>}
+        <div className="settings-actions">
+          {settings?.provider && <button type="button" disabled={saving} onClick={() => void apply(clearModelSettings)}>移除供应方</button>}
+          <button type="button" disabled={saving} onClick={onClose}>取消</button>
+          <button type="submit" disabled={saving}>保存配置</button>
+        </div>
+      </form>
+    </dialog>
+  );
+}
--- a/handlewriting/web/src/api.ts
+++ b/handlewriting/web/src/api.ts
@@ -1,10 +1,11 @@
 import type { TurnEndReason } from "../../src/core/protocol.ts";
 import { readSseData } from "../../src/model/chat-sse.ts";
-import type { SessionSummary, WebEvent, WebSession } from "../../src/server/web-protocol.ts";
+import type { ModelSettings, SessionSummary, WebEvent, WebSession } from "../../src/server/web-protocol.ts";
 
 const sessionsPath = "/api/sessions";
 const pathFor = (id: string) => `${sessionsPath}/${encodeURIComponent(id)}`;
 const jsonHeaders = { "Content-Type": "application/json" };
+const modelSettingsPath = "/api/model-settings";
 
 async function checked(response: Response) {
   if (response.ok) return response;
@@ -17,6 +18,13 @@
 }
 
 export const listSessions = (signal?: AbortSignal) => json<SessionSummary[]>(sessionsPath, { signal });
+export const getModelSettings = (signal?: AbortSignal) => json<ModelSettings>(modelSettingsPath, { signal });
+export const saveModelSettings = (settings: {
+  endpoint: string; models: string[]; apiKey?: string; clearKey: boolean;
+}) => json<ModelSettings>(modelSettingsPath, {
+  method: "PUT", headers: jsonHeaders, body: JSON.stringify(settings),
+});
+export const clearModelSettings = () => json<ModelSettings>(modelSettingsPath, { method: "DELETE" });
 export const loadSession = (id: string, signal?: AbortSignal) => json<WebSession>(pathFor(id), { signal });
 export const createSession = () => json<SessionSummary>(sessionsPath, {
   method: "POST", headers: jsonHeaders, body: "{}",
@@ -29,12 +37,12 @@
 }
 
 export async function streamTurn(
-  id: string, prompt: string, signal: AbortSignal, onEvent: (event: WebEvent) => void,
+  id: string, prompt: string, modelId: string, signal: AbortSignal, onEvent: (event: WebEvent) => void,
 ): Promise<TurnEndReason> {
   const response = await checked(await fetch(`${pathFor(id)}/turns`, {
     method: "POST",
     headers: { ...jsonHeaders, Accept: "text/event-stream" },
-    body: JSON.stringify({ prompt }),
+    body: JSON.stringify({ prompt, modelId }),
     signal,
   }));
   if (!response.body) throw new Error("服务器未返回对话流。");
--- a/handlewriting/web/src/styles.css
+++ b/handlewriting/web/src/styles.css
@@ -98,3 +98,15 @@
   .composer-area { padding-bottom: 9px; }
   .composer { min-height: 65px; padding: 9px 9px 8px 12px; }
 }
+.model-picker { display: flex; gap: 8px; align-items: center; font-size: .83rem; }
+.model-picker select, .settings-dialog input, .settings-dialog textarea { color: #24213b; background: #fff; border: 1px solid #d8d3e7; border-radius: 8px; padding: 8px 10px; }
+.settings-toggle { padding: 10px; color: #f0edf9; background: #322947; border: 1px solid #49405b; border-radius: 10px; }
+.settings-dialog { width: min(480px, calc(100% - 32px)); border: 1px solid #e2deed; border-radius: 18px; padding: 24px; color: #25223a; }
+.settings-dialog::backdrop { background: #161423a0; }
+.settings-dialog form, .settings-dialog label:not(.check) { display: grid; gap: 8px; }
+.settings-dialog form { gap: 14px; }
+.settings-dialog p, .settings-dialog h2 { margin: 0; }
+.settings-dialog p { color: #5e5674; font-size: .9rem; }
+.settings-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
+.settings-actions button { padding: 7px 12px; border: 1px solid #d8d3e7; border-radius: 8px; background: #f1eef9; color: #31274e; }
+.settings-actions button[type="submit"] { background: #503ba0; color: #fff; border-color: #503ba0; }
````
