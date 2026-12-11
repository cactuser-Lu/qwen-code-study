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
