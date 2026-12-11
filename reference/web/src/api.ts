import type { TurnEndReason } from "../../src/core/protocol.ts";
import { readSseData } from "../../src/model/chat-sse.ts";
import type { ModelSettings, SessionSummary, WebEvent, WebSession } from "../../src/server/web-protocol.ts";

const sessionsPath = "/api/sessions";
const pathFor = (id: string) => `${sessionsPath}/${encodeURIComponent(id)}`;
const jsonHeaders = { "Content-Type": "application/json" };
const modelSettingsPath = "/api/model-settings";

async function checked(response: Response) {
  if (response.ok) return response;
  const payload = await response.json().catch(() => ({})) as { error?: string };
  throw new Error(payload.error ?? `请求失败（HTTP ${response.status}）。`);
}

async function json<T>(path: string, options?: RequestInit): Promise<T> {
  return (await checked(await fetch(path, options))).json() as Promise<T>;
}

export const listSessions = (signal?: AbortSignal) => json<SessionSummary[]>(sessionsPath, { signal });
export const getModelSettings = (signal?: AbortSignal) => json<ModelSettings>(modelSettingsPath, { signal });
export const saveModelSettings = (settings: {
  endpoint: string; models: string[]; apiKey?: string; clearKey: boolean;
}) => json<ModelSettings>(modelSettingsPath, {
  method: "PUT", headers: jsonHeaders, body: JSON.stringify(settings),
});
export const clearModelSettings = () => json<ModelSettings>(modelSettingsPath, { method: "DELETE" });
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

export async function replyToApproval(id: string, token: string, approved: boolean): Promise<void> {
  await checked(await fetch(`${pathFor(id)}/approval`, {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ token, approved }),
  }));
}

export async function streamTurn(
  id: string, prompt: string, modelId: string, signal: AbortSignal, onEvent: (event: WebEvent) => void,
): Promise<TurnEndReason> {
  const response = await checked(await fetch(`${pathFor(id)}/turns`, {
    method: "POST",
    headers: { ...jsonHeaders, Accept: "text/event-stream" },
    body: JSON.stringify({ prompt, modelId }),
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
