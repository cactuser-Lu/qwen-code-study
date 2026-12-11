import { useEffect, useRef } from "react";
import type { Message } from "../../../src/core/protocol.ts";
import type { PendingTurn } from "./useConversation.ts";
import { Markdown } from "./Markdown.tsx";
import { ToolApproval } from "./ToolApproval.tsx";

const suggestions = ["读取我的入职笔记", "用 Markdown 展示学习任务", "列出工作区文件"];

function Bubble({ author, content, streaming = false }: {
  author: "user" | "assistant"; content: string; streaming?: boolean;
}) {
  return <article className={`message ${author}`}>
    {author === "assistant" && <span className="avatar" aria-hidden="true">Q</span>}
    <div>
      {author === "assistant" ? <><strong>助手</strong><Markdown text={content} /></> : <p>{content}</p>}
      {streaming && <span className="cursor" aria-hidden="true" />}
    </div>
  </article>;
}

export function Conversation({ messages, pending, loading, suggest, deciding, decide, remote }: {
  messages: readonly Message[]; pending?: PendingTurn; loading: boolean; suggest: (text: string) => void;
  deciding: boolean; decide: (approved: boolean) => void; remote: boolean;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const pane = scroll.current;
    if (pane && follow.current) pane.scrollTop = pane.scrollHeight;
  }, [messages, pending]);
  return <div className="chat-scroll" ref={scroll} onScroll={(event) => {
    const pane = event.currentTarget;
    follow.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 80;
  }}>
    <section className="chat-width conversation" aria-label="对话记录">
      {loading && <p className="loading" role="status">正在加载会话…</p>}
      {!loading && messages.length === 0 && !pending && <div className="welcome">
        <span className="welcome-mark" aria-hidden="true">Q</span>
        <h2>今天想讨论什么？</h2>
        <div className="suggestions">
          {suggestions.map((text) => <button key={text} type="button" onClick={() => suggest(text)}>{text}</button>)}
        </div>
      </div>}
      {messages.map((message, index) => message.role !== "tool" && message.content &&
        <Bubble key={index} author={message.role} content={message.content} />)}
      {pending && <>
        <Bubble author="user" content={pending.prompt} />
        <Bubble author="assistant" content={pending.reply || pending.activity || "正在回复…"} streaming />
        {pending.approval && <ToolApproval request={pending.approval} deciding={deciding} decide={decide} remote={remote} />}
        <span className="sr-only" role="status">{pending.activity || "正在回复"}</span>
      </>}
    </section>
  </div>;
}
