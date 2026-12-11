import { useState } from "react";
import type { SessionSummary } from "../../../src/server/web-protocol.ts";

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });

export function SessionSidebar({ sessions, selected, disabled, loading, onSelect, onCreate, onSettings }: {
  sessions: readonly SessionSummary[]; selected?: string; disabled: boolean; loading: boolean;
  onSelect: (id: string) => void; onCreate: () => void; onSettings: () => void;
}) {
  const [query, setQuery] = useState("");
  const visible = sessions.filter(({ title }) => title.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <aside className="sidebar" aria-label="会话管理">
      <div className="brand"><span className="brand-mark" aria-hidden="true">Q</span><div><strong>Qwen Study</strong><span>Web Shell</span></div></div>
      <button className="new-session" type="button" disabled={disabled} onClick={onCreate}><span aria-hidden="true">＋</span> 新建会话</button>
      <div className="session-filter">
        <h2>会话</h2>
        <input type="search" aria-label="筛选会话" placeholder="筛选会话…" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <nav className="session-list" aria-label="会话列表">
        {visible.map((session) => (
          <button type="button" key={session.id} disabled={disabled} onClick={() => onSelect(session.id)}
            aria-current={selected === session.id ? "page" : undefined} className="session-button">
            <span className="session-dot" aria-hidden="true" />
            <span className="session-title">{session.title}</span>
            <time dateTime={session.updatedAt}>{dateFormat.format(new Date(session.updatedAt))}</time>
          </button>
        ))}
        {!loading && visible.length === 0 && <p className="empty-list">{query ? "暂无匹配会话" : "暂无会话"}</p>}
      </nav>
      <button className="settings-toggle" type="button" disabled={disabled} onClick={onSettings}>模型设置</button>
    </aside>
  );
}
