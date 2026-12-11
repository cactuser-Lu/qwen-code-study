import type { Ref } from "react";
import type { ModelSettings } from "../../../src/server/web-protocol.ts";

export function Composer({
  field, draft, onDraft, submit, stop, pending, disabled, modelId, models, onModel, error,
}: {
  field: Ref<HTMLTextAreaElement>; draft: string; onDraft: (text: string) => void; submit: () => void;
  stop: () => void; pending: boolean; disabled: boolean; modelId: string; models?: ModelSettings;
  onModel: (id: string) => void; error: string;
}) {
  return <div className="composer-area"><div className="chat-width">
    {error && <p className="error" role="alert">{error}</p>}
    <form className="composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <textarea ref={field} aria-label="消息" placeholder="输入消息…" value={draft} maxLength={4000}
        rows={2} onChange={(event) => onDraft(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }} />
      {pending
        ? <button type="button" className="send stop" onClick={stop} aria-label="停止回复">■</button>
        : <button type="submit" className="send" disabled={disabled || !draft.trim()} aria-label="发送消息">↑</button>}
    </form>
    <div className="composer-footer">
      <label className="model-picker">模型
        <select value={modelId} onChange={(event) => onModel(event.target.value)} disabled={disabled || pending}>
          {(models?.options ?? [{ id: "demo", label: "本地模拟" }]).map(({ id, label }) =>
            <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <p className="keyboard-hint">Enter 发送 · Shift + Enter 换行</p>
    </div>
  </div></div>;
}
