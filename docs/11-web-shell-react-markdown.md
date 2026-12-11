# 第 11 章 · React 分层与流式 Markdown

完成[第 10 章](10-web-shell-model-settings.md)后，相同的页面已可切换真实模型和模拟数据。本章拆分页面职责，用同一个渲染组件显示 SSE 临时文本和保存后的会话。上游可对照 `packages/web-shell/client/daemon/session/DaemonSessionProvider.tsx`、`hooks/useScopedSessions.ts` 与 `components/messages/EnhancedMarkdownTable.tsx`，观察会话状态、列表和消息渲染如何独立演进。

```mermaid
flowchart LR
  App --> Sidebar["SessionSidebar"]
  App --> Sessions["useSessions"]
  App --> Chat["useConversation"]
  App --> Composer
  Chat --> API["api.ts / SSE"]
  Sessions --> API
  Chat --> Pending["PendingTurn"]
  Pending --> Conversation
  Sessions --> Conversation
  Conversation --> Markdown
```

## 实现顺序

1. 在项目根目录运行 `npm ci`，安装已锁定的 `react-markdown` 与 `remark-gfm`。在 `web/src/sessions/` 里把会话列表、详情加载、四种会话操作集中到 `useSessions`。详情请求随会话切换取消，侧栏筛选使用已加载的标题，保留快捷的服务端读取和删除后的切换。
2. 在 `web/src/chat/useConversation.ts` 把 SSE 事件投影到 `PendingTurn`。用函数式状态更新追加文本，以同一个 `AbortController` 终止请求。轮次结束从服务端重读历史，使临时状态和提交状态在一处交接。
3. 把 `Composer`、`Conversation` 和 `Markdown` 独立出来。对话使用目前收到的整段 Markdown 渲染，因此围栏和表格语法可以随片段完整而就位。用户原文按纯文本显示。助手文本启用 GFM 标题、代码块、列表、任务列表和表格，禁止原始 HTML 与模型消息里的外链图片，并使用库的 URL 校验处理链接。[react-markdown 指南](https://github.com/remarkjs/react-markdown)
4. 在 `App` 中组合两个状态钩子和页面入口。会话功能、模型设置与聊天各有负责的组件。跟随滚动只在读者仍靠近底部时开启。模拟模型用已有 Markdown 示例提供稳定的流式渲染输入。

## 验收

```powershell
npm run typecheck:web
npm run test:chapter-11
npm run test:chapter-11 -- handlewriting
npm run web:handwriting
```

自动验收在本地流上分别渲染中间文本和最终文本，检查标题先出现，完整表格、代码块和任务列表随后出现，也检查恶意 HTML 与链接协议。浏览器里选「本地模拟」，发送「用 Markdown 展示学习任务」。观察标题先出现，再出现表格和代码块。重命名会话，按标题筛选，在两个会话间切换并刷新确认历史，然后删除一个测试会话。另发一条示例，在内容还在增加时点「停止回复」，确认已保存历史仍在。

## 手写实现补丁

以下补丁从第 10 章完成态更新到本章。可保存为 UTF-8 无 BOM 的 `chapter-11.patch`，从项目根目录运行 `git apply --check chapter-11.patch` 和 `git apply chapter-11.patch`。完成后继续[第 12 章](12-web-shell-local-tools.md)。

````diff
--- a/handlewriting/src/model/web-demo-model.ts
+++ b/handlewriting/src/model/web-demo-model.ts
@@ -1,7 +1,109 @@
 import { setTimeout } from "node:timers/promises";
 import type { ModelPort } from "./model-port.ts";
 
+interface DemoReply {
+  readonly keywords: readonly string[];
+  readonly text: string;
+}
+
+const studyPlanReply = `## 本周学习计划
+
+**目标**：跑通 \`Agent Loop\`，理解 *事件驱动编排* 与 ~~顺序循环~~ 的取舍。
+
+### 任务清单
+
+- [x] 阅读 \`agent-loop.ts\` 的骨架
+- [ ] 手写一个最小 SSE 解析器
+- [ ] 给 Web Shell 接上 Markdown 渲染
+- [ ] 把 \`run_command\` 工具的权限默认设为 ask
+
+### 推荐阅读顺序
+
+1. 先看 \`turn-runtime.ts\` 的类型定义
+2. 对照 \`event-driven-loop.ts\` 逐个事件理解
+3. 最后跑 \`npm test\` 验证行为
+   - 子项：关注 \`budget_exhausted\` 的分支
+   - 子项：确认取消后 transcript 不落盘
+
+### 模型实现对照表
+
+| 实现 | 用途 | 流式 | 工具 |
+| --- | --- | :-: | :-: |
+| ScriptedModel | 离线回放 fixture | ✅ | - |
+| ChatCompletionsModel | 真实 API | ✅ | ✅ |
+| WebDemoModel | Web Shell 演示 | ✅ | ✅ |
+
+> 提示：**ModelPort** 只有一个 \`stream(request)\` 方法，任何新模型都从这里接入，上层的 agent loop 完全不用改。
+
+---
+
+详见 [chapter-07 事件驱动编排](/docs/07-event-driven-orchestration.md)。`;
+
+const markdownShowcaseReply = `# Markdown 渲染验收样例
+
+这段回复覆盖了常用语法，正好用来检查渲染效果。
+
+## 行内元素
+
+普通文本里混用 **加粗**、*斜体*、\`inline code\`、~~删除线~~ 和 [链接](https://nodejs.org)。
+
+## 代码块
+
+\`\`\`ts
+export function createSession(id: string, history: readonly Message[] = []): Session {
+  const messages = [...history];
+  return {
+    id,
+    get messages() {
+      return messages.slice();
+    },
+    append(message) {
+      messages.push(message);
+    },
+  };
+}
+\`\`\`
+
+## 列表
+
+- 无序列表的第一项
+  - 嵌套项 A
+  - 嵌套项 B
+- 无序列表的第二项
+
+1. 有序列表的第一项
+2. 有序列表的第二项
+
+- [ ] 待办任务
+- [x] 已完成任务
+
+## 表格与引用
+
+| 语法 | 示例 | 说明 |
+| --- | --- | --- |
+| 表格 | 如上 | 支持 GFM 扩展 |
+| 引用 | 见下方 | 可多行 |
+
+> 引用块：**TranscriptStore** 只记录完整轮次，
+> 半截回合不允许落盘。
+
+祝渲染顺利 🎉`;
+
+const fallbackReply = (content: string, previous: string | undefined) =>
+  `收到「${content}」。${previous ? `上一条消息是「${previous}」。` : ""}
+
+当前使用本地演示模型，目前支持这些玩法：
+
+- 输入含 **入职笔记**：体验 \`read_note\` 工具调用回填
+- 输入含 **学习计划**：查看一份带表格与任务清单的 Markdown 回复
+- 输入含 **示例** 或 **渲染**：查看覆盖全部常用语法的 Markdown 验收样例`;
+
 export function createWebDemoModel(): ModelPort {
+  const replies: readonly DemoReply[] = [
+    { keywords: ["示例", "渲染", "markdown", "Markdown"], text: markdownShowcaseReply },
+    { keywords: ["计划", "学习", "梳理"], text: studyPlanReply },
+  ];
+
   return {
     async *stream({ messages, signal }) {
       const latest = messages.at(-1);
@@ -14,13 +116,14 @@
       }
 
       const userMessages = messages.filter((message) => message.role === "user");
-      const previous = userMessages.at(-2);
+      const previous = userMessages.at(-2)?.content;
       const text = latest?.role === "tool"
         ? latest.result.status === "success"
-          ? `已读取工作区里的笔记。\n\n${latest.result.output}`
+          ? `已读取工作区里的笔记。\n\n### 入职笔记\n\n> ${latest.result.output.replace("\n", "\n> ")}\n\n接下来可以把正文改写成学习计划，试试发送 **学习计划**。`
           : `读取笔记失败：${latest.result.message}`
         : latest?.role === "user"
-          ? `收到「${latest.content}」。${previous ? `上一条消息是「${previous.content}」。` : ""}\n\n当前使用本地演示模型。你可以让我读取入职笔记，体验流式回复和工具回填。`
+          ? replies.find(({ keywords }) => keywords.some((word) => latest.content.includes(word)))?.text ??
+            fallbackReply(latest.content, previous)
           : "请发送一条消息开始会话。";
       const characters = [...text];
       for (let index = 0; index < characters.length; index += 6) {
--- a/handlewriting/web/src/App.tsx
+++ b/handlewriting/web/src/App.tsx
@@ -1,282 +1,90 @@
 import { useEffect, useRef, useState } from "react";
-import type { FormEvent, KeyboardEvent } from "react";
-import type { ModelSettings, SessionSummary, WebSession } from "../../src/server/web-protocol.ts";
-import { createSession, deleteSession, getModelSettings, listSessions, loadSession, renameSession, streamTurn } from "./api.ts";
+import type { ModelSettings } from "../../src/server/web-protocol.ts";
+import { getModelSettings } from "./api.ts";
 import { ModelSettingsDialog } from "./ModelSettingsDialog.tsx";
+import { Composer } from "./chat/Composer.tsx";
+import { Conversation } from "./chat/Conversation.tsx";
+import { useConversation } from "./chat/useConversation.ts";
+import { SessionSidebar } from "./sessions/SessionSidebar.tsx";
+import { describeError, useSessions } from "./sessions/useSessions.ts";
 
-const suggestions = ["读取我的入职笔记", "帮我梳理第一个学习任务"];
-const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
-const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。";
-
-interface PendingTurn {
-  readonly prompt: string;
-  readonly reply: string;
-  readonly activity: string;
-}
+const noMessages = [] as const;
 
 export function App() {
-  const [sessions, setSessions] = useState<SessionSummary[]>([]);
-  const [selected, setSelected] = useState<string>();
-  const [detail, setDetail] = useState<WebSession>();
   const [draft, setDraft] = useState("");
-  const [pending, setPending] = useState<PendingTurn>();
   const [error, setError] = useState("");
-  const [booting, setBooting] = useState(true);
-  const [working, setWorking] = useState(false);
   const [editing, setEditing] = useState<string>();
   const [models, setModels] = useState<ModelSettings>();
   const [modelChoice, setModelChoice] = useState<string>();
   const [settingsOpen, setSettingsOpen] = useState(false);
-  const scroll = useRef<HTMLDivElement>(null);
-  const composer = useRef<HTMLTextAreaElement>(null);
-  const stream = useRef<AbortController | undefined>(undefined);
-  const active = sessions.find(({ id }) => id === selected);
-  const current = detail?.session.id === selected ? detail : undefined;
-  const busy = working || pending !== undefined;
-  const preferred = modelChoice ?? active?.modelId ?? models?.defaultModelId;
-  const modelId = models?.options.some(({ id }) => id === preferred) ? preferred as string : "demo";
+  const field = useRef<HTMLTextAreaElement>(null);
+  const sessions = useSessions(setError);
+  const chat = useConversation({ addSession: sessions.add, refreshSession: sessions.reload, onError: setError });
+  const busy = sessions.loading || sessions.working || Boolean(chat.pending);
+  const preferred = modelChoice ?? sessions.active?.modelId ?? models?.defaultModelId;
+  const modelId = models?.options.find(({ id }) => id === preferred)?.id ?? "demo";
 
   useEffect(() => {
     const controller = new AbortController();
-    void Promise.all([listSessions(controller.signal), getModelSettings(controller.signal)]).then(([items, settings]) => {
-      setSessions(items);
-      setSelected(items[0]?.id);
-      setModels(settings);
-    }).catch((failure: unknown) => {
-      if (!controller.signal.aborted) setError(errorText(failure));
-    }).finally(() => {
-      if (!controller.signal.aborted) setBooting(false);
+    void getModelSettings(controller.signal).then(setModels).catch((failure: unknown) => {
+      if (!controller.signal.aborted) setError(describeError(failure));
     });
-    return () => {
-      controller.abort();
-      stream.current?.abort();
-    };
+    return () => controller.abort();
   }, []);
 
-  useEffect(() => {
-    if (!selected) return;
-    const controller = new AbortController();
-    void loadSession(selected, controller.signal).then(setDetail).catch((failure: unknown) => {
-      if (!controller.signal.aborted) setError(errorText(failure));
-    });
-    return () => controller.abort();
-  }, [selected]);
-
-  useEffect(() => {
-    const pane = scroll.current;
-    if (pane) pane.scrollTop = pane.scrollHeight;
-  }, [current, pending]);
-
-  function select(id?: string) {
-    setSelected(id);
+  function reset() {
+    setDraft("");
+    setEditing(undefined);
+    setError("");
     setModelChoice(undefined);
-    setEditing(undefined);
-    setDraft("");
-    setError("");
   }
 
-  async function manage(action: () => Promise<void>) {
-    setWorking(true);
-    setError("");
-    try {
-      await action();
-    } catch (failure) {
-      setError(errorText(failure));
-    } finally {
-      setWorking(false);
-    }
+  function submit() {
+    const prompt = draft.trim();
+    if (busy || !prompt || (sessions.selected && !sessions.current)) return;
+    setDraft("");
+    void chat.send(prompt, modelId, sessions.selected);
   }
 
-  function add() {
-    void manage(async () => {
-      const session = await createSession();
-      setSessions((items) => [session, ...items]);
-      select(session.id);
-    });
-  }
-
-  function remove() {
-    if (!active || !window.confirm(`删除「${active.title}」及其对话记录？`)) return;
-    void manage(async () => {
-      await deleteSession(active.id);
-      const remaining = sessions.filter(({ id }) => id !== active.id);
-      setSessions(remaining);
-      select(remaining[0]?.id);
-    });
-  }
-
-  function saveTitle(event: FormEvent) {
-    event.preventDefault();
-    if (busy || !active || !editing?.trim()) return;
-    const title = editing.trim();
-    void manage(async () => {
-      const changed = await renameSession(active.id, title);
-      setSessions((items) => [changed, ...items.filter(({ id }) => id !== changed.id)]);
-      setEditing(undefined);
-    });
-  }
-
-  async function send(event?: FormEvent) {
-    event?.preventDefault();
-    const prompt = draft.trim();
-    if (booting || busy || !prompt || stream.current || (selected && !current)) return;
-    setError("");
-    setDraft("");
-    setPending({ prompt, reply: "", activity: "" });
-    const controller = new AbortController();
-    stream.current = controller;
-    let id = selected;
-    try {
-      if (!id) {
-        const session = await createSession();
-        id = session.id;
-        setSessions((items) => [session, ...items]);
-        setSelected(id);
-      }
-      const reason = await streamTurn(id, prompt, modelId, controller.signal, (event) => {
-        if (event.type === "text_delta") {
-          setPending((turn) => turn && { ...turn, reply: turn.reply + event.text, activity: "" });
-        } else if (event.type === "tool_requested") {
-          setPending((turn) => turn && { ...turn, activity: "正在读取工作区笔记…" });
-        }
-      });
-      if (reason !== "completed" && reason !== "cancelled") setError("本轮未完成，请重新发送。");
-    } catch (failure) {
-      if (!controller.signal.aborted) setError(errorText(failure));
-    } finally {
-      try {
-        if (id) {
-          const [fresh, items] = await Promise.all([loadSession(id), listSessions()]);
-          setDetail(fresh);
-          setSessions(items);
-        }
-      } catch (failure) {
-        setError(errorText(failure));
-      } finally {
-        stream.current = undefined;
-        setPending(undefined);
-      }
-    }
-  }
-
-  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
-    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
-      event.preventDefault();
-      void send();
-    }
-  }
-
-  const messages = current?.messages.filter((message) => message.role === "user" ||
-    (message.role === "assistant" && message.content)) ?? [];
-
-  return (
-    <div className="shell">
-      <aside className="sidebar" aria-label="会话管理">
-        <div className="brand"><span className="brand-mark" aria-hidden="true">Q</span><div><strong>Qwen Study</strong><span>Web Shell</span></div></div>
-        <button className="new-session" type="button" disabled={busy || booting} onClick={add}><span aria-hidden="true">＋</span> 新建会话</button>
-        <h2>会话</h2>
-        <nav className="session-list" aria-label="会话列表">
-          {sessions.map((session) => (
-            <button type="button" key={session.id} disabled={busy} onClick={() => select(session.id)}
-              aria-current={selected === session.id ? "page" : undefined} className="session-button">
-              <span className="session-dot" aria-hidden="true" />
-              <span className="session-title">{session.title}</span>
-              <time dateTime={session.updatedAt}>{dateFormat.format(new Date(session.updatedAt))}</time>
-            </button>
-          ))}
-          {!booting && sessions.length === 0 && <p className="empty-list">暂无会话</p>}
-        </nav>
-        <button className="settings-toggle" type="button" disabled={busy || booting} onClick={() => setSettingsOpen(true)}>模型设置</button>
-      </aside>
-      <main className="main">
-        <header className="chat-header">
-          {editing !== undefined ? (
-            <form className="rename" onSubmit={saveTitle}>
-              <input autoFocus aria-label="会话标题" value={editing} maxLength={80} onChange={(event) => setEditing(event.target.value)} />
-              <button type="submit" disabled={busy || !editing.trim()}>保存</button>
-              <button type="button" disabled={busy} onClick={() => setEditing(undefined)}>取消</button>
-            </form>
-          ) : (
-            <>
-              <h1>{active?.title ?? "对话"}</h1>
-              {active && <div className="header-actions">
-                <button type="button" disabled={busy} onClick={() => setEditing(active.title)}>重命名</button>
-                <button type="button" className="delete" disabled={busy} onClick={remove}>删除</button>
-              </div>}
-            </>
-          )}
-        </header>
-        <div className="chat-scroll" ref={scroll}>
-          <section className="chat-width conversation" aria-label="对话记录">
-            {(booting || (active && !current && !pending && !error)) && <p className="loading" role="status">正在加载会话…</p>}
-            {!booting && (!active || current) && messages.length === 0 && !pending && (
-              <div className="welcome">
-                <span className="welcome-mark" aria-hidden="true">Q</span>
-                <h2>今天想讨论什么？</h2>
-                <div className="suggestions" aria-label="建议的消息">
-                  {suggestions.map((text) => (
-                    <button type="button" key={text} onClick={() => { setDraft(text); composer.current?.focus(); }}>
-                      {text} <span aria-hidden="true">↗</span>
-                    </button>
-                  ))}
-                </div>
-              </div>
-            )}
-            {messages.map((message, index) => message.role !== "tool" && (
-              <Message key={index} author={message.role} content={message.content} />
-            ))}
-            {pending && (
-              <>
-                <Message author="user" content={pending.prompt} />
-                <div aria-live="polite">
-                  <Message author="assistant" content={pending.reply || pending.activity || "正在回复…"} streaming />
-                </div>
-              </>
-            )}
-          </section>
-        </div>
-        <div className="composer-area">
-          <div className="chat-width">
-            {error && <p className="error" role="alert">{error}</p>}
-            <form className="composer" onSubmit={(event) => void send(event)}>
-              <textarea ref={composer} aria-label="消息" placeholder="输入消息…" value={draft} maxLength={4000}
-                rows={2} onChange={(event) => setDraft(event.target.value)} onKeyDown={onComposerKey} />
-              {pending ? (
-                <button type="button" className="send stop" onClick={() => stream.current?.abort()} aria-label="停止回复">■</button>
-              ) : (
-                <button type="submit" className="send" disabled={booting || working || !draft.trim() || Boolean(selected && !current)}
-                  aria-label="发送消息">↑</button>
-              )}
-            </form>
-            <p className="keyboard-hint">Enter 发送 · Shift + Enter 换行</p>
-            <label className="model-picker">模型
-              <select value={modelId} onChange={(event) => setModelChoice(event.target.value)} disabled={busy || booting}>
-                {(models?.options ?? [{ id: "demo", label: "本地模拟" }]).map(({ id, label }) =>
-                  <option key={id} value={id}>{label}</option>)}
-              </select>
-            </label>
-          </div>
-        </div>
-      </main>
-      {settingsOpen && <ModelSettingsDialog settings={models} onClose={() => setSettingsOpen(false)} onChange={(next) => {
-        setModels(next);
-        setModelChoice(next.options.find(({ source }) => source === "provider")?.id ?? "demo");
-        setSettingsOpen(false);
-      }} />}
-    </div>
-  );
+  const current = sessions.active;
+  return <div className="shell">
+    <SessionSidebar sessions={sessions.items} selected={sessions.selected} disabled={busy}
+      loading={sessions.loading} onSelect={(id) => { sessions.select(id); reset(); }}
+      onCreate={() => void sessions.manage(async () => { await sessions.add(); reset(); })}
+      onSettings={() => setSettingsOpen(true)} />
+    <main className="main">
+      <header className="chat-header">
+        {editing !== undefined && current ? <form className="rename" onSubmit={(event) => {
+          event.preventDefault();
+          if (!editing.trim() || busy) return;
+          void sessions.manage(async () => { await sessions.rename(current.id, editing.trim()); setEditing(undefined); });
+        }}>
+          <input autoFocus aria-label="会话标题" value={editing} maxLength={80} onChange={(event) => setEditing(event.target.value)} />
+          <button type="submit" disabled={busy || !editing.trim()}>保存</button>
+          <button type="button" disabled={busy} onClick={() => setEditing(undefined)}>取消</button>
+        </form> : <>
+          <h1>{current?.title ?? "对话"}</h1>
+          {current && <div className="header-actions">
+            <button type="button" disabled={busy} onClick={() => setEditing(current.title)}>重命名</button>
+            <button type="button" className="delete" disabled={busy} onClick={() => {
+              if (window.confirm(`删除「${current.title}」及其对话记录？`)) {
+                void sessions.manage(async () => { await sessions.remove(current.id); reset(); });
+              }
+            }}>删除</button>
+          </div>}
+        </>}
+      </header>
+      <Conversation key={sessions.selected ?? "empty"} messages={sessions.current?.messages ?? noMessages} pending={chat.pending}
+        loading={sessions.loading || Boolean(sessions.selected && !sessions.current && !chat.pending && !error)}
+        suggest={(text) => { setDraft(text); field.current?.focus(); }} />
+      <Composer field={field} draft={draft} onDraft={setDraft} submit={submit} stop={chat.stop}
+        pending={Boolean(chat.pending)} disabled={busy || Boolean(sessions.selected && !sessions.current)}
+        modelId={modelId} models={models} onModel={setModelChoice} error={error} />
+    </main>
+    {settingsOpen && <ModelSettingsDialog settings={models} onClose={() => setSettingsOpen(false)} onChange={(next) => {
+      setModels(next);
+      setModelChoice(next.options.find(({ source }) => source === "provider")?.id ?? "demo");
+      setSettingsOpen(false);
+    }} />}
+  </div>;
 }
-
-function Message({ author, content, streaming = false }: {
-  author: "user" | "assistant"; content: string; streaming?: boolean;
-}) {
-  return (
-    <article className={`message ${author}`}>
-      {author === "assistant" && <span className="avatar" aria-hidden="true">Q</span>}
-      <div>
-        {author === "assistant" && <strong>助手</strong>}
-        <p>{content}{streaming && <span className="cursor" aria-hidden="true" />}</p>
-      </div>
-    </article>
-  );
-}
--- /dev/null
+++ b/handlewriting/web/src/chat/Composer.tsx
@@ -0,0 +1,35 @@
+import type { Ref } from "react";
+import type { ModelSettings } from "../../../src/server/web-protocol.ts";
+
+export function Composer({
+  field, draft, onDraft, submit, stop, pending, disabled, modelId, models, onModel, error,
+}: {
+  field: Ref<HTMLTextAreaElement>; draft: string; onDraft: (text: string) => void; submit: () => void;
+  stop: () => void; pending: boolean; disabled: boolean; modelId: string; models?: ModelSettings;
+  onModel: (id: string) => void; error: string;
+}) {
+  return <div className="composer-area"><div className="chat-width">
+    {error && <p className="error" role="alert">{error}</p>}
+    <form className="composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
+      <textarea ref={field} aria-label="消息" placeholder="输入消息…" value={draft} maxLength={4000}
+        rows={2} onChange={(event) => onDraft(event.target.value)} onKeyDown={(event) => {
+          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
+            event.preventDefault();
+            submit();
+          }
+        }} />
+      {pending
+        ? <button type="button" className="send stop" onClick={stop} aria-label="停止回复">■</button>
+        : <button type="submit" className="send" disabled={disabled || !draft.trim()} aria-label="发送消息">↑</button>}
+    </form>
+    <div className="composer-footer">
+      <label className="model-picker">模型
+        <select value={modelId} onChange={(event) => onModel(event.target.value)} disabled={disabled || pending}>
+          {(models?.options ?? [{ id: "demo", label: "本地模拟" }]).map(({ id, label }) =>
+            <option key={id} value={id}>{label}</option>)}
+        </select>
+      </label>
+      <p className="keyboard-hint">Enter 发送 · Shift + Enter 换行</p>
+    </div>
+  </div></div>;
+}
--- /dev/null
+++ b/handlewriting/web/src/chat/Conversation.tsx
@@ -0,0 +1,51 @@
+import { useEffect, useRef } from "react";
+import type { Message } from "../../../src/core/protocol.ts";
+import type { PendingTurn } from "./useConversation.ts";
+import { Markdown } from "./Markdown.tsx";
+
+const suggestions = ["读取我的入职笔记", "用 Markdown 展示学习任务"];
+
+function Bubble({ author, content, streaming = false }: {
+  author: "user" | "assistant"; content: string; streaming?: boolean;
+}) {
+  return <article className={`message ${author}`}>
+    {author === "assistant" && <span className="avatar" aria-hidden="true">Q</span>}
+    <div>
+      {author === "assistant" ? <><strong>助手</strong><Markdown text={content} /></> : <p>{content}</p>}
+      {streaming && <span className="cursor" aria-hidden="true" />}
+    </div>
+  </article>;
+}
+
+export function Conversation({ messages, pending, loading, suggest }: {
+  messages: readonly Message[]; pending?: PendingTurn; loading: boolean; suggest: (text: string) => void;
+}) {
+  const scroll = useRef<HTMLDivElement>(null);
+  const follow = useRef(true);
+  useEffect(() => {
+    const pane = scroll.current;
+    if (pane && follow.current) pane.scrollTop = pane.scrollHeight;
+  }, [messages, pending]);
+  return <div className="chat-scroll" ref={scroll} onScroll={(event) => {
+    const pane = event.currentTarget;
+    follow.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 80;
+  }}>
+    <section className="chat-width conversation" aria-label="对话记录">
+      {loading && <p className="loading" role="status">正在加载会话…</p>}
+      {!loading && messages.length === 0 && !pending && <div className="welcome">
+        <span className="welcome-mark" aria-hidden="true">Q</span>
+        <h2>今天想讨论什么？</h2>
+        <div className="suggestions">
+          {suggestions.map((text) => <button key={text} type="button" onClick={() => suggest(text)}>{text}</button>)}
+        </div>
+      </div>}
+      {messages.map((message, index) => message.role !== "tool" && message.content &&
+        <Bubble key={index} author={message.role} content={message.content} />)}
+      {pending && <>
+        <Bubble author="user" content={pending.prompt} />
+        <Bubble author="assistant" content={pending.reply || pending.activity || "正在回复…"} streaming />
+        <span className="sr-only" role="status">{pending.activity || "正在回复"}</span>
+      </>}
+    </section>
+  </div>;
+}
--- /dev/null
+++ b/handlewriting/web/src/chat/Markdown.tsx
@@ -0,0 +1,14 @@
+import { memo } from "react";
+import ReactMarkdown from "react-markdown";
+import remarkGfm from "remark-gfm";
+
+const plugins = [remarkGfm];
+const disallowedElements = ["img"];
+
+export const Markdown = memo(function Markdown({ text }: { text: string }) {
+  return <div className="markdown-body"><ReactMarkdown skipHtml disallowedElements={disallowedElements}
+    remarkPlugins={plugins}
+    components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>
+    {text}
+  </ReactMarkdown></div>;
+});
--- /dev/null
+++ b/handlewriting/web/src/chat/useConversation.ts
@@ -0,0 +1,60 @@
+import { useEffect, useRef, useState } from "react";
+import type { WebEvent } from "../../../src/server/web-protocol.ts";
+import { streamTurn } from "../api.ts";
+import { describeError } from "../sessions/useSessions.ts";
+
+export interface PendingTurn {
+  readonly prompt: string;
+  readonly reply: string;
+  readonly activity: string;
+}
+
+export function applyEvent(turn: PendingTurn, event: WebEvent): PendingTurn {
+  switch (event.type) {
+    case "text_delta": return { ...turn, reply: turn.reply + event.text, activity: "" };
+    case "tool_requested": return { ...turn, activity: `正在调用 ${event.call.name}…` };
+    case "tool_result": return { ...turn, activity: `工具结果 · ${event.result.status}` };
+    default: return turn;
+  }
+}
+
+export function useConversation({
+  addSession, refreshSession, onError,
+}: {
+  addSession: () => Promise<string>; refreshSession: (id: string) => Promise<void>; onError: (message: string) => void;
+}) {
+  const [pending, setPending] = useState<PendingTurn>();
+  const active = useRef<AbortController | undefined>(undefined);
+
+  useEffect(() => () => active.current?.abort(), []);
+
+  async function send(prompt: string, modelId: string, sessionId?: string) {
+    if (active.current) return;
+    const controller = new AbortController();
+    active.current = controller;
+    setPending({ prompt, reply: "", activity: "" });
+    onError("");
+    let id = sessionId;
+    try {
+      id ??= await addSession();
+      controller.signal.throwIfAborted();
+      const reason = await streamTurn(id, prompt, modelId, controller.signal, (event) => {
+        setPending((turn) => turn && applyEvent(turn, event));
+      });
+      if (reason !== "completed" && reason !== "cancelled") onError("本轮未完成，请重新发送。");
+    } catch (failure) {
+      if (!controller.signal.aborted) onError(describeError(failure));
+    } finally {
+      try {
+        if (id) await refreshSession(id);
+      } catch (failure) {
+        onError(describeError(failure));
+      } finally {
+        active.current = undefined;
+        setPending(undefined);
+      }
+    }
+  }
+
+  return { pending, send, stop: () => active.current?.abort() };
+}
--- /dev/null
+++ b/handlewriting/web/src/sessions/SessionSidebar.tsx
@@ -0,0 +1,34 @@
+import { useState } from "react";
+import type { SessionSummary } from "../../../src/server/web-protocol.ts";
+
+const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
+
+export function SessionSidebar({ sessions, selected, disabled, loading, onSelect, onCreate, onSettings }: {
+  sessions: readonly SessionSummary[]; selected?: string; disabled: boolean; loading: boolean;
+  onSelect: (id: string) => void; onCreate: () => void; onSettings: () => void;
+}) {
+  const [query, setQuery] = useState("");
+  const visible = sessions.filter(({ title }) => title.toLowerCase().includes(query.trim().toLowerCase()));
+  return (
+    <aside className="sidebar" aria-label="会话管理">
+      <div className="brand"><span className="brand-mark" aria-hidden="true">Q</span><div><strong>Qwen Study</strong><span>Web Shell</span></div></div>
+      <button className="new-session" type="button" disabled={disabled} onClick={onCreate}><span aria-hidden="true">＋</span> 新建会话</button>
+      <div className="session-filter">
+        <h2>会话</h2>
+        <input type="search" aria-label="筛选会话" placeholder="筛选会话…" value={query} onChange={(event) => setQuery(event.target.value)} />
+      </div>
+      <nav className="session-list" aria-label="会话列表">
+        {visible.map((session) => (
+          <button type="button" key={session.id} disabled={disabled} onClick={() => onSelect(session.id)}
+            aria-current={selected === session.id ? "page" : undefined} className="session-button">
+            <span className="session-dot" aria-hidden="true" />
+            <span className="session-title">{session.title}</span>
+            <time dateTime={session.updatedAt}>{dateFormat.format(new Date(session.updatedAt))}</time>
+          </button>
+        ))}
+        {!loading && visible.length === 0 && <p className="empty-list">{query ? "暂无匹配会话" : "暂无会话"}</p>}
+      </nav>
+      <button className="settings-toggle" type="button" disabled={disabled} onClick={onSettings}>模型设置</button>
+    </aside>
+  );
+}
--- /dev/null
+++ b/handlewriting/web/src/sessions/useSessions.ts
@@ -0,0 +1,84 @@
+import { useEffect, useRef, useState } from "react";
+import type { SessionSummary, WebSession } from "../../../src/server/web-protocol.ts";
+import { createSession, deleteSession, listSessions, loadSession, renameSession } from "../api.ts";
+
+export const describeError = (failure: unknown) => failure instanceof Error ? failure.message : "操作失败，请重试。";
+
+export function useSessions(onError: (message: string) => void) {
+  const [items, setItems] = useState<SessionSummary[]>([]);
+  const [selected, setSelected] = useState<string>();
+  const [detail, setDetail] = useState<WebSession>();
+  const [loading, setLoading] = useState(true);
+  const [working, setWorking] = useState(false);
+  const detailRequest = useRef<AbortController | undefined>(undefined);
+  const current = detail?.session.id === selected ? detail : undefined;
+
+  useEffect(() => {
+    const controller = new AbortController();
+    void listSessions(controller.signal).then((next) => {
+      if (controller.signal.aborted) return;
+      setItems(next);
+      setSelected(next[0]?.id);
+    }).catch((error: unknown) => {
+      if (!controller.signal.aborted) onError(describeError(error));
+    }).finally(() => {
+      if (!controller.signal.aborted) setLoading(false);
+    });
+    return () => controller.abort();
+  }, [onError]);
+
+  useEffect(() => {
+    if (!selected) return;
+    const controller = new AbortController();
+    detailRequest.current = controller;
+    void loadSession(selected, controller.signal).then((next) => {
+      if (!controller.signal.aborted) setDetail(next);
+    }).catch((error: unknown) => {
+      if (!controller.signal.aborted) onError(describeError(error));
+    });
+    return () => controller.abort();
+  }, [selected, onError]);
+
+  async function add() {
+    const session = await createSession();
+    setItems((all) => [session, ...all]);
+    setDetail({ session, messages: [] });
+    setSelected(session.id);
+    return session.id;
+  }
+
+  async function reload(id: string) {
+    detailRequest.current?.abort();
+    const [fresh, next] = await Promise.all([loadSession(id), listSessions()]);
+    setDetail(fresh);
+    setItems(next);
+  }
+
+  async function manage(action: () => Promise<void>) {
+    setWorking(true);
+    onError("");
+    try {
+      await action();
+    } catch (failure) {
+      onError(describeError(failure));
+    } finally {
+      setWorking(false);
+    }
+  }
+
+  return {
+    items, selected, current, loading, working,
+    active: items.find(({ id }) => id === selected),
+    select: setSelected, add, reload, manage,
+    async rename(id: string, title: string) {
+      const changed = await renameSession(id, title);
+      setItems((all) => [changed, ...all.filter((session) => session.id !== id)]);
+    },
+    async remove(id: string) {
+      await deleteSession(id);
+      const next = items.filter((session) => session.id !== id);
+      setItems(next);
+      setSelected(next[0]?.id);
+    },
+  };
+}
--- a/handlewriting/web/src/styles.css
+++ b/handlewriting/web/src/styles.css
@@ -64,7 +64,7 @@
 .message > div { min-width: 0; }
 .message.user { justify-content: flex-end; }
 .message.user > div { max-width: min(100%, 85%); padding: 11px 15px; border: 1px solid #e3daf7; border-radius: 15px 15px 4px 15px; background: #ece5fa; }
-.message.assistant strong { display: block; margin: 3px 0 6px; font-size: 13px; }
+.message.assistant > div > strong { display: block; margin: 3px 0 6px; font-size: 13px; }
 .message p { margin: 0; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
 .avatar { width: 32px; height: 32px; border-radius: 10px; color: #5540a4; background: #e9e0ff; font-size: 17px; }
 .cursor { display: inline-block; width: 6px; height: 1em; margin-left: 3px; vertical-align: -.13em; border-radius: 3px; background: #8c76e3; }
@@ -110,3 +110,28 @@
 .settings-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
 .settings-actions button { padding: 7px 12px; border: 1px solid #d8d3e7; border-radius: 8px; background: #f1eef9; color: #31274e; }
 .settings-actions button[type="submit"] { background: #503ba0; color: #fff; border-color: #503ba0; }
+.sidebar .settings-toggle { margin-top: auto; }
+.session-filter { margin: 0 0 9px; }
+.session-filter input { width: 100%; padding: 8px 10px; border: 1px solid #4a405d; border-radius: 8px; color: #f0edf9; background: #252135; font-size: 13px; }
+.session-filter input::placeholder { color: #b6b0c9; }
+.composer-footer { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 9px; }
+.composer-footer .keyboard-hint { margin: 0; }
+.model-picker select { max-width: min(45vw, 250px); }
+.markdown-body { max-width: 100%; overflow-x: auto; color: var(--ink); line-height: 1.7; }
+.markdown-body p { white-space: normal; }
+.markdown-body > * + * { margin-top: .85em; }
+.markdown-body h2, .markdown-body h3 { margin-bottom: .45em; line-height: 1.3; }
+.markdown-body pre { max-width: 100%; overflow-x: auto; padding: 12px 16px; border-radius: 10px; background: #242035; color: #eee9fb; }
+.markdown-body code { font-family: Consolas, monospace; font-size: .86em; }
+.markdown-body :not(pre) > code { background: #ece6f8; border-radius: 5px; padding: .12em .32em; }
+.markdown-body table { border-collapse: collapse; }
+.markdown-body td, .markdown-body th { padding: 6px 10px; border: 1px solid var(--line); }
+.markdown-body blockquote { margin-left: 0; padding-left: 10px; border-left: 3px solid #aa97dc; }
+.markdown-body a { color: #4f3daa; }
+.message.assistant > div { min-width: 0; }
+.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
+@media (max-width: 680px) {
+  .sidebar .settings-toggle { margin: 0; padding: 6px 10px; }
+  .session-filter { grid-column: 1 / -1; margin: 0; }
+  .session-filter input { padding-block: 5px; max-width: 210px; }
+}
````
