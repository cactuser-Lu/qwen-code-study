import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ModelSettings } from "../../src/server/web-protocol.ts";
import { clearModelSettings, saveModelSettings } from "./api.ts";

export function ModelSettingsDialog({ settings, onChange, onClose }: {
  settings?: ModelSettings; onChange: (next: ModelSettings) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [endpoint, setEndpoint] = useState(settings?.provider?.endpoint ?? "");
  const [models, setModels] = useState(settings?.provider?.modelNames.join(", ") ?? "");
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function apply(action: () => Promise<ModelSettings>) {
    setSaving(true);
    setError("");
    try {
      const next = await action();
      setKey("");
      onChange(next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "配置保存失败。");
    } finally {
      setSaving(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void apply(() => saveModelSettings({
      endpoint: endpoint.trim(), models: models.split(/[,，\n]+/).map((name) => name.trim()).filter(Boolean),
      apiKey: key.trim() || undefined, clearKey,
    }));
  }

  return (
    <dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
      <form onSubmit={save}>
        <h2 id="settings-title">模型设置</h2>
        <p>本地模拟无需配置。真实模型使用兼容 Chat Completions 的接口。</p>
        <label>接口地址<input type="url" required value={endpoint} onChange={(event) => setEndpoint(event.target.value)}
          placeholder="https://…/v1/chat/completions" /></label>
        <label>模型 ID<textarea required rows={2} value={models} onChange={(event) => setModels(event.target.value)}
          placeholder="qwen-plus, qwen-flash" /></label>
        <label>API Key<input type="password" autoComplete="off" value={key} disabled={clearKey}
          onChange={(event) => setKey(event.target.value)} placeholder={settings?.provider?.hasKey ? "已配置，留空保留" : "按供应商要求填写"} /></label>
        {settings?.provider?.hasKey && <label className="check">
          <input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />清除已存密钥
        </label>}
        <p>逗号或换行可分隔多个模型。网页设置保存在当前服务进程。</p>
        <p>选择真实模型发送时，当前会话历史和工具结果也会发给供应方。</p>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="settings-actions">
          {settings?.provider && <button type="button" disabled={saving} onClick={() => void apply(clearModelSettings)}>移除供应方</button>}
          <button type="button" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" disabled={saving}>保存配置</button>
        </div>
      </form>
    </dialog>
  );
}
