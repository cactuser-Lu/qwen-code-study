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
