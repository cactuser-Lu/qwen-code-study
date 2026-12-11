import { useEffect, useRef, useState } from "react";
import type { ModelSettings } from "../../src/server/web-protocol.ts";
import { getModelSettings } from "./api.ts";
import { ModelSettingsDialog } from "./ModelSettingsDialog.tsx";
import { Composer } from "./chat/Composer.tsx";
import { Conversation } from "./chat/Conversation.tsx";
import { useConversation } from "./chat/useConversation.ts";
import { SessionSidebar } from "./sessions/SessionSidebar.tsx";
import { describeError, useSessions } from "./sessions/useSessions.ts";

const noMessages = [] as const;

export function App() {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<string>();
  const [models, setModels] = useState<ModelSettings>();
  const [modelChoice, setModelChoice] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const sessions = useSessions(setError);
  const chat = useConversation({ addSession: sessions.add, refreshSession: sessions.reload, onError: setError });
  const busy = sessions.loading || sessions.working || Boolean(chat.pending);
  const preferred = modelChoice ?? sessions.active?.modelId ?? models?.defaultModelId;
  const modelId = models?.options.find(({ id }) => id === preferred)?.id ?? "demo";

  useEffect(() => {
    const controller = new AbortController();
    void getModelSettings(controller.signal).then(setModels).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(describeError(failure));
    });
    return () => controller.abort();
  }, []);

  function reset() {
    setDraft("");
    setEditing(undefined);
    setError("");
    setModelChoice(undefined);
  }

  function submit() {
    const prompt = draft.trim();
    if (busy || !prompt || (sessions.selected && !sessions.current)) return;
    setDraft("");
    void chat.send(prompt, modelId, sessions.selected);
  }

  const current = sessions.active;
  return <div className="shell">
    <SessionSidebar sessions={sessions.items} selected={sessions.selected} disabled={busy}
      loading={sessions.loading} onSelect={(id) => { sessions.select(id); reset(); }}
      onCreate={() => void sessions.manage(async () => { await sessions.add(); reset(); })}
      onSettings={() => setSettingsOpen(true)} />
    <main className="main">
      <header className="chat-header">
        {editing !== undefined && current ? <form className="rename" onSubmit={(event) => {
          event.preventDefault();
          if (!editing.trim() || busy) return;
          void sessions.manage(async () => { await sessions.rename(current.id, editing.trim()); setEditing(undefined); });
        }}>
          <input autoFocus aria-label="会话标题" value={editing} maxLength={80} onChange={(event) => setEditing(event.target.value)} />
          <button type="submit" disabled={busy || !editing.trim()}>保存</button>
          <button type="button" disabled={busy} onClick={() => setEditing(undefined)}>取消</button>
        </form> : <>
          <h1>{current?.title ?? "对话"}</h1>
          {current && <div className="header-actions">
            <button type="button" disabled={busy} onClick={() => setEditing(current.title)}>重命名</button>
            <button type="button" className="delete" disabled={busy} onClick={() => {
              if (window.confirm(`删除「${current.title}」及其对话记录？`)) {
                void sessions.manage(async () => { await sessions.remove(current.id); reset(); });
              }
            }}>删除</button>
          </div>}
        </>}
      </header>
      <Conversation key={sessions.selected ?? "empty"} messages={sessions.current?.messages ?? noMessages} pending={chat.pending}
        deciding={chat.deciding} decide={(approved) => void chat.decide(approved)} remote={modelId !== "demo"}
        loading={sessions.loading || Boolean(sessions.selected && !sessions.current && !chat.pending && !error)}
        suggest={(text) => { setDraft(text); field.current?.focus(); }} />
      <Composer field={field} draft={draft} onDraft={setDraft} submit={submit} stop={chat.stop}
        pending={Boolean(chat.pending)} disabled={busy || Boolean(sessions.selected && !sessions.current)}
        modelId={modelId} models={models} onModel={setModelChoice} error={error} />
    </main>
    {settingsOpen && <ModelSettingsDialog settings={models} onClose={() => setSettingsOpen(false)} onChange={(next) => {
      setModels(next);
      setModelChoice(next.options.find(({ source }) => source === "provider")?.id ?? "demo");
      setSettingsOpen(false);
    }} />}
  </div>;
}
