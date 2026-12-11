# 第 09 章 · React Web Shell

完成[第 08 章](08-web-shell-server.md)后，HTTP 和 SSE 已可独立验证。本章把这些接口接到 React，完成会话切换、流式渲染、停止回答，以及刷新后的历史加载。React 通过 Vite 打包，由第 08 章的 Node.js 服务同时提供网页和 API。[React 构建指南](https://react.dev/learn/build-a-react-app-from-scratch) · [Vite 7 指南](https://v7.vite.dev/guide/)

## 先运行参考版

```powershell
npm ci
npm run web
```

打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。如果同端口仍运行第 08 章的服务，先在对应终端按 Ctrl+C。首次启动可以直接发送消息，也可以先点击「新建会话」。

## 1. 启动 React 入口

项目根目录已提供 `vite.config.mjs` 和 `tsconfig.web.json`。参考版与手写版使用同一配置，网页分别从各自的 `web/` 目录构建至 `dist/web-reference/` 与 `dist/web-handlewriting/`。安装依赖后，在 `handlewriting/web/` 下建立入口和各源码文件。

### `handlewriting/web/index.html`

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#171724" />
    <title>Qwen Study · Web Shell</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

### `handlewriting/web/src/main.tsx`

```tsx
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("未找到 Web Shell 的 React 容器。");
createRoot(container).render(<App />);
```

## 2. 封装请求与流

普通会话操作读 JSON。发送消息时用 `fetch` 提交 POST，并用第 06 章的 `readSseData` 从 `Response.body` 增量读取 SSE。收到 `text_delta` 就通知组件，收到 `turn_end` 就结束本轮。流提前断开会变成显式错误。

### `handlewriting/web/src/api.ts`

```ts
import type { TurnEndReason } from "../../src/core/protocol.ts";
import { readSseData } from "../../src/model/chat-sse.ts";
import type { SessionSummary, WebEvent, WebSession } from "../../src/server/web-protocol.ts";

const sessionsPath = "/api/sessions";
const pathFor = (id: string) => `${sessionsPath}/${encodeURIComponent(id)}`;
const jsonHeaders = { "Content-Type": "application/json" };

async function checked(response: Response) {
  if (response.ok) return response;
  const payload = await response.json().catch(() => ({})) as { error?: string };
  throw new Error(payload.error ?? `请求失败（HTTP ${response.status}）。`);
}

async function json<T>(path: string, options?: RequestInit): Promise<T> {
  return (await checked(await fetch(path, options))).json() as Promise<T>;
}

export const listSessions = (signal?: AbortSignal) => json<SessionSummary[]>(sessionsPath, { signal });
export const loadSession = (id: string, signal?: AbortSignal) => json<WebSession>(pathFor(id), { signal });
export const createSession = () => json<SessionSummary>(sessionsPath, {
  method: "POST", headers: jsonHeaders, body: "{}",
});
export const renameSession = (id: string, title: string) => json<SessionSummary>(pathFor(id), {
  method: "PATCH", headers: jsonHeaders, body: JSON.stringify({ title }),
});
export async function deleteSession(id: string): Promise<void> {
  await checked(await fetch(pathFor(id), { method: "DELETE" }));
}

export async function streamTurn(
  id: string, prompt: string, signal: AbortSignal, onEvent: (event: WebEvent) => void,
): Promise<TurnEndReason> {
  const response = await checked(await fetch(`${pathFor(id)}/turns`, {
    method: "POST",
    headers: { ...jsonHeaders, Accept: "text/event-stream" },
    body: JSON.stringify({ prompt }),
    signal,
  }));
  if (!response.body) throw new Error("服务器未返回对话流。");
  for await (const data of readSseData(response.body)) {
    const event = JSON.parse(data) as WebEvent;
    if (event.type === "stream_error") throw new Error(event.message);
    onEvent(event);
    if (event.type === "turn_end") return event.reason;
  }
  throw new Error("连接在本轮对话结束前关闭。");
}
```

## 3. 把对话分成已保存历史和进行中的一轮

`detail` 存放服务器已经提交的历史。`pending` 存放当前用户输入、临时回复和工具提示。流到达时用状态更新函数追加分片，结束后重新读取详情和会话列表。这样同一条消息不会同时作为草稿和历史显示。停止按钮通过 `AbortController` 关闭请求，第 08 章的服务继续向 Agent 和模型传播取消。

组件用当前选中的会话 ID 加载详情。切换时取消旧的加载请求，发送期间暂停会话管理操作，避免误操作正在写日志的会话。工具调用与结果保留在服务器历史里，网页正文显示用户消息和助手文本。

### `handlewriting/web/src/App.tsx`

```tsx
import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { SessionSummary, WebSession } from "../../src/server/web-protocol.ts";
import { createSession, deleteSession, listSessions, loadSession, renameSession, streamTurn } from "./api.ts";

const suggestions = ["读取我的入职笔记", "帮我梳理第一个学习任务"];
const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。";

interface PendingTurn {
  readonly prompt: string;
  readonly reply: string;
  readonly activity: string;
}

export function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<WebSession>();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<PendingTurn>();
  const [error, setError] = useState("");
  const [booting, setBooting] = useState(true);
  const [working, setWorking] = useState(false);
  const [editing, setEditing] = useState<string>();
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const stream = useRef<AbortController | undefined>(undefined);
  const active = sessions.find(({ id }) => id === selected);
  const current = detail?.session.id === selected ? detail : undefined;
  const busy = working || pending !== undefined;

  useEffect(() => {
    const controller = new AbortController();
    void listSessions(controller.signal).then((items) => {
      setSessions(items);
      setSelected(items[0]?.id);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(errorText(failure));
    }).finally(() => {
      if (!controller.signal.aborted) setBooting(false);
    });
    return () => {
      controller.abort();
      stream.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void loadSession(selected, controller.signal).then(setDetail).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(errorText(failure));
    });
    return () => controller.abort();
  }, [selected]);

  useEffect(() => {
    const pane = scroll.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [current, pending]);

  function select(id?: string) {
    setSelected(id);
    setEditing(undefined);
    setDraft("");
    setError("");
  }

  async function manage(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setWorking(false);
    }
  }

  function add() {
    void manage(async () => {
      const session = await createSession();
      setSessions((items) => [session, ...items]);
      select(session.id);
    });
  }

  function remove() {
    if (!active || !window.confirm(`删除「${active.title}」及其对话记录？`)) return;
    void manage(async () => {
      await deleteSession(active.id);
      const remaining = sessions.filter(({ id }) => id !== active.id);
      setSessions(remaining);
      select(remaining[0]?.id);
    });
  }

  function saveTitle(event: FormEvent) {
    event.preventDefault();
    if (busy || !active || !editing?.trim()) return;
    const title = editing.trim();
    void manage(async () => {
      const changed = await renameSession(active.id, title);
      setSessions((items) => [changed, ...items.filter(({ id }) => id !== changed.id)]);
      setEditing(undefined);
    });
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const prompt = draft.trim();
    if (booting || busy || !prompt || stream.current || (selected && !current)) return;
    setError("");
    setDraft("");
    setPending({ prompt, reply: "", activity: "" });
    const controller = new AbortController();
    stream.current = controller;
    let id = selected;
    try {
      if (!id) {
        const session = await createSession();
        id = session.id;
        setSessions((items) => [session, ...items]);
        setSelected(id);
      }
      const reason = await streamTurn(id, prompt, controller.signal, (event) => {
        if (event.type === "text_delta") {
          setPending((turn) => turn && { ...turn, reply: turn.reply + event.text, activity: "" });
        } else if (event.type === "tool_requested") {
          setPending((turn) => turn && { ...turn, activity: "正在读取工作区笔记…" });
        }
      });
      if (reason !== "completed" && reason !== "cancelled") setError("本轮未完成，请重新发送。");
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure));
    } finally {
      try {
        if (id) {
          const [fresh, items] = await Promise.all([loadSession(id), listSessions()]);
          setDetail(fresh);
          setSessions(items);
        }
      } catch (failure) {
        setError(errorText(failure));
      } finally {
        stream.current = undefined;
        setPending(undefined);
      }
    }
  }

  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  const messages = current?.messages.filter((message) => message.role === "user" ||
    (message.role === "assistant" && message.content)) ?? [];

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="会话管理">
        <div className="brand"><span className="brand-mark" aria-hidden="true">Q</span><div><strong>Qwen Study</strong><span>Web Shell</span></div></div>
        <button className="new-session" type="button" disabled={busy || booting} onClick={add}><span aria-hidden="true">＋</span> 新建会话</button>
        <h2>会话</h2>
        <nav className="session-list" aria-label="会话列表">
          {sessions.map((session) => (
            <button type="button" key={session.id} disabled={busy} onClick={() => select(session.id)}
              aria-current={selected === session.id ? "page" : undefined} className="session-button">
              <span className="session-dot" aria-hidden="true" />
              <span className="session-title">{session.title}</span>
              <time dateTime={session.updatedAt}>{dateFormat.format(new Date(session.updatedAt))}</time>
            </button>
          ))}
          {!booting && sessions.length === 0 && <p className="empty-list">暂无会话</p>}
        </nav>
      </aside>
      <main className="main">
        <header className="chat-header">
          {editing !== undefined ? (
            <form className="rename" onSubmit={saveTitle}>
              <input autoFocus aria-label="会话标题" value={editing} maxLength={80} onChange={(event) => setEditing(event.target.value)} />
              <button type="submit" disabled={busy || !editing.trim()}>保存</button>
              <button type="button" disabled={busy} onClick={() => setEditing(undefined)}>取消</button>
            </form>
          ) : (
            <>
              <h1>{active?.title ?? "对话"}</h1>
              {active && <div className="header-actions">
                <button type="button" disabled={busy} onClick={() => setEditing(active.title)}>重命名</button>
                <button type="button" className="delete" disabled={busy} onClick={remove}>删除</button>
              </div>}
            </>
          )}
        </header>
        <div className="chat-scroll" ref={scroll}>
          <section className="chat-width conversation" aria-label="对话记录">
            {(booting || (active && !current && !pending && !error)) && <p className="loading" role="status">正在加载会话…</p>}
            {!booting && (!active || current) && messages.length === 0 && !pending && (
              <div className="welcome">
                <span className="welcome-mark" aria-hidden="true">Q</span>
                <h2>今天想讨论什么？</h2>
                <div className="suggestions" aria-label="建议的消息">
                  {suggestions.map((text) => (
                    <button type="button" key={text} onClick={() => { setDraft(text); composer.current?.focus(); }}>
                      {text} <span aria-hidden="true">↗</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message, index) => message.role !== "tool" && (
              <Message key={index} author={message.role} content={message.content} />
            ))}
            {pending && (
              <>
                <Message author="user" content={pending.prompt} />
                <div aria-live="polite">
                  <Message author="assistant" content={pending.reply || pending.activity || "正在回复…"} streaming />
                </div>
              </>
            )}
          </section>
        </div>
        <div className="composer-area">
          <div className="chat-width">
            {error && <p className="error" role="alert">{error}</p>}
            <form className="composer" onSubmit={(event) => void send(event)}>
              <textarea ref={composer} aria-label="消息" placeholder="输入消息…" value={draft} maxLength={4000}
                rows={2} onChange={(event) => setDraft(event.target.value)} onKeyDown={onComposerKey} />
              {pending ? (
                <button type="button" className="send stop" onClick={() => stream.current?.abort()} aria-label="停止回复">■</button>
              ) : (
                <button type="submit" className="send" disabled={booting || working || !draft.trim() || Boolean(selected && !current)}
                  aria-label="发送消息">↑</button>
              )}
            </form>
            <p className="keyboard-hint">Enter 发送 · Shift + Enter 换行</p>
          </div>
        </div>
      </main>
    </div>
  );
}

function Message({ author, content, streaming = false }: {
  author: "user" | "assistant"; content: string; streaming?: boolean;
}) {
  return (
    <article className={`message ${author}`}>
      {author === "assistant" && <span className="avatar" aria-hidden="true">Q</span>}
      <div>
        {author === "assistant" && <strong>助手</strong>}
        <p>{content}{streaming && <span className="cursor" aria-hidden="true" />}</p>
      </div>
    </article>
  );
}
```

## 4. 添加样式

侧栏显示会话列表，主区域同时容纳滚动对话和底部输入框。窄屏改为上下布局，保留会话入口和当前回复。

### `handlewriting/web/src/styles.css`

```css
:root {
  font-family: "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
  color: #232239;
  background: #f8f7fc;
  font-synthesis: none;
  --ink: #232239;
  --muted: #65637c;
  --line: #e5e2ef;
  --accent: #6353c8;
  --side: #191827;
  --side-text: #f9f7ff;
}

*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; }
button, input, textarea { font: inherit; }
button { cursor: pointer; }
button:disabled { cursor: default; opacity: .48; }
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid #8c76ec; outline-offset: 3px; }

.shell { display: grid; grid-template-columns: 260px minmax(0, 1fr); height: 100dvh; min-height: 360px; }
.sidebar { display: flex; flex-direction: column; min-height: 0; padding: 27px 17px; color: var(--side-text); background: var(--side); }
.brand { display: flex; align-items: center; gap: 12px; min-width: 0; margin: 0 8px 32px; }
.brand-mark, .avatar, .welcome-mark { display: grid; place-items: center; flex: 0 0 auto; font-weight: 750; }
.brand-mark { width: 39px; height: 39px; border-radius: 12px; background: #ac9afb; color: #211740; font-size: 23px; }
.brand strong, .brand div span { display: block; }
.brand strong { font-size: 15px; letter-spacing: .01em; }
.brand div span { color: #b6b0c9; font-size: 12px; margin-top: 4px; }
.new-session { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 10px; min-height: 44px; color: #f5f0ff; background: #31274e; border: 1px solid #4a3d6c; border-radius: 10px; font-weight: 650; }
.new-session:hover:not(:disabled) { background: #423463; }
.new-session span { font-size: 20px; line-height: 1; }
.sidebar h2 { margin: 27px 8px 9px; color: #b6b0c9; font-size: 12px; font-weight: 600; }
.session-list { display: flex; flex-direction: column; gap: 4px; overflow: auto; }
.session-button { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 41px; padding: 8px 9px; color: #eeebf6; background: transparent; border: 1px solid transparent; border-radius: 9px; text-align: left; }
.session-button[aria-current] { border-color: #4a405d; background: #332c46; }
.session-button:hover:not(:disabled) { background: #302b41; }
.session-dot { width: 7px; height: 7px; flex: 0 0 auto; border: 1px solid #aaa1c5; border-radius: 50%; }
.session-button[aria-current] .session-dot { background: #b7a7ff; border-color: #b7a7ff; }
.session-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.session-button time, .empty-list { color: #b6b0c9; font-size: 11px; }
.empty-list { margin: 12px 9px; }

.main { display: grid; grid-template-rows: 69px minmax(0, 1fr) auto; min-height: 0; background: radial-gradient(ellipse at 50% 16%, #f2effe 0, transparent 48%), #faf9fd; }
.chat-header { display: flex; align-items: center; justify-content: space-between; gap: 14px; min-width: 0; padding: 0 28px; border-bottom: 1px solid var(--line); background: #fff; }
.chat-header h1 { margin: 0; font-size: 16px; font-weight: 680; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.header-actions, .rename { display: flex; align-items: center; gap: 8px; }
.header-actions button, .rename button { border: 1px solid var(--line); background: #fff; border-radius: 8px; padding: 7px 11px; color: var(--ink); font-size: 13px; white-space: nowrap; }
.header-actions button:hover:not(:disabled), .rename button:hover:not(:disabled) { background: #f2eefb; }
.header-actions .delete { color: #9d3448; }
.rename { width: min(100%, 520px); }
.rename input { min-width: 0; flex: 1; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; }
.chat-scroll { min-height: 0; overflow-y: auto; }
.chat-width { width: min(100% - 48px, 780px); margin-inline: auto; }
.conversation { padding: 32px 0; }
.welcome { margin: clamp(25px, 12vh, 110px) auto 0; text-align: center; }
.welcome-mark { width: 58px; height: 58px; margin: 0 auto 21px; border-radius: 19px; background: #e9e0ff; color: #5540a4; font-size: 32px; box-shadow: 0 7px 24px #745baa1c; }
.welcome h2 { margin: 0 0 25px; font-size: clamp(24px, 3vw, 36px); letter-spacing: -.04em; font-weight: 720; }
.suggestions { display: flex; justify-content: center; flex-wrap: wrap; gap: 9px; }
.suggestions button { display: flex; align-items: center; gap: 12px; padding: 9px 12px; border: 1px solid var(--line); border-radius: 9px; color: #4b426f; background: #ffffffd9; font-size: 13px; }
.suggestions button:hover { border-color: #aa98df; background: #f4efff; }
.suggestions span { color: var(--accent); }
.loading { color: var(--muted); text-align: center; }
.message { display: flex; gap: 13px; min-width: 0; margin-bottom: 23px; }
.message > div { min-width: 0; }
.message.user { justify-content: flex-end; }
.message.user > div { max-width: min(100%, 85%); padding: 11px 15px; border: 1px solid #e3daf7; border-radius: 15px 15px 4px 15px; background: #ece5fa; }
.message.assistant strong { display: block; margin: 3px 0 6px; font-size: 13px; }
.message p { margin: 0; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.avatar { width: 32px; height: 32px; border-radius: 10px; color: #5540a4; background: #e9e0ff; font-size: 17px; }
.cursor { display: inline-block; width: 6px; height: 1em; margin-left: 3px; vertical-align: -.13em; border-radius: 3px; background: #8c76e3; }
.composer-area { padding: 10px 0 16px; }
.composer { display: flex; align-items: flex-end; gap: 12px; min-height: 83px; padding: 14px 12px 12px 17px; border: 1px solid #d9d1e9; border-radius: 17px; background: #fff; box-shadow: 0 8px 25px #3020480d; }
.composer:focus-within { border-color: #a396e1; }
.composer textarea { flex: 1; min-width: 0; min-height: 49px; max-height: 150px; padding: 0; border: 0; outline: none; resize: vertical; color: var(--ink); line-height: 1.45; background: transparent; }
.composer textarea::placeholder { color: #77718b; }
.send { display: grid; place-items: center; width: 39px; height: 39px; flex: 0 0 auto; border: 0; border-radius: 11px; background: var(--accent); color: #fff; font-size: 24px; line-height: 1; }
.send:hover:not(:disabled) { background: #4e3eaf; }
.stop { font-size: 14px; }
.keyboard-hint { margin: 9px 0 0; color: var(--muted); font-size: 11px; text-align: center; }
.error { margin: 0 0 8px; padding: 8px 11px; border-radius: 8px; color: #8f273e; background: #fbe8ed; font-size: 13px; }

@media (max-width: 670px) {
  .shell { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .sidebar { padding: 9px 13px; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 7px; }
  .brand { margin: 0; gap: 8px; }
  .brand-mark { width: 34px; height: 34px; }
  .brand div span { display: none; }
  .new-session { min-height: 36px; padding: 5px 8px; font-size: 12px; }
  .sidebar h2, .empty-list, .session-button time { display: none; }
  .session-list { grid-column: 1 / -1; flex-direction: row; }
  .session-button { width: auto; max-width: 172px; min-height: 32px; }
  .main { grid-template-rows: 53px minmax(0, 1fr) auto; }
  .chat-header { padding: 0 14px; }
  .header-actions button { padding: 6px 8px; }
  .chat-width { width: calc(100% - 28px); }
  .conversation { padding: 18px 0; }
  .welcome { margin-top: 17px; }
  .composer-area { padding-bottom: 9px; }
  .composer { min-height: 65px; padding: 9px 9px 8px 12px; }
}
```

## 验收

```powershell
npm run typecheck:web
npm run test:chapter-09
npm run test:chapter-09 -- handlewriting
npm run web:handwriting
```

自动验收构建指定版本，在同一个回环服务读取首页、JS、CSS 并发起 SSE 对话。浏览器验收按以下顺序操作。

1. 点击「新建会话」，发送「读取我的入职笔记」。先看到进行中的提示或部分回复，再看到完整笔记。
2. 发送一条较长的消息，在回复进行时点击「停止回复」。中途停止的消息从临时区域移除，前一条完整对话仍在。
3. 把当前会话重命名为「学习记录」。新建第二个会话，确认其历史为空。切回「学习记录」，可见第一轮对话。
4. 刷新页面，重新选择「学习记录」，确认标题和消息一致。停止并重启服务后再次打开。删除第二个会话后，列表和服务端记录不再包含它。

完成本章后，进入[第 10 章 · 模型配置与切换](10-web-shell-model-settings.md)。
