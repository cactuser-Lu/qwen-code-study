import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { runAgentLoop } from "../core/agent-loop.ts";
import { createSession } from "../core/session.ts";
import type { ModelPort } from "../model/model-port.ts";
import { createWebDemoModel } from "../model/web-demo-model.ts";
import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
import { createReadNoteTool } from "../tools/read-note.ts";
import { createToolRegistry } from "../tools/tool-registry.ts";
import { HttpError, readJson, sendJson, serveWeb, writeEvent } from "./http.ts";
import { createSessionStore, sessionIdPattern, UNTITLED } from "./session-store.ts";
import type { SessionSummary } from "./web-protocol.ts";

export interface StudyServerOptions {
  readonly dataDirectory: string;
  readonly webDirectory?: string;
  readonly notes: Readonly<Record<string, Note>>;
  readonly createModel?: () => ModelPort;
}

function field(value: unknown, name: string, limit: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new HttpError(400, `${name}不能为空，长度上限为 ${limit}。`);
  }
  return value.trim();
}

export function createStudyServer(options: StudyServerOptions) {
  const sessions = createSessionStore(options.dataDirectory);
  const occupied = new Set<string>();
  const createModel = options.createModel ?? createWebDemoModel;

  async function requireSession(id: string) {
    const session = await sessions.get(id);
    if (!session) throw new HttpError(404, "会话不存在。");
    return session;
  }

  async function streamTurn(response: ServerResponse, summary: SessionSummary, prompt: string) {
    const transcript = sessions.transcript(summary.id);
    const history = await transcript.load(summary.id);
    if (response.destroyed) return;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    response.once("close", disconnect);
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    });
    response.flushHeaders();

    try {
      for await (const event of runAgentLoop({
        prompt,
        model: createModel(),
        notes: options.notes,
        registry: createToolRegistry([createReadNoteTool(createNoteWorkspace(options.notes))]),
        session: createSession(summary.id, history),
        signal: controller.signal,
        transcript,
        orchestration: "events",
      })) {
        if (event.type === "turn_end" && event.reason === "completed") {
          const title = history.length === 0 && summary.title === UNTITLED
            ? [...prompt.replace(/\s+/g, " ")].slice(0, 36).join("")
            : summary.title;
          await sessions.save(summary.id, title);
        }
        await writeEvent(response, event, controller.signal);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        await writeEvent(response, {
          type: "stream_error", message: error instanceof Error ? error.message : "本轮对话失败。",
        }, controller.signal);
      }
    } finally {
      response.removeListener("close", disconnect);
      if (!response.destroyed) response.end();
    }
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    const host = request.headers.host;
    if (!host || !/^(?:127\.0\.0\.1|localhost)(?::[0-9]+)?$/i.test(host)) {
      throw new HttpError(403, "Web Shell 仅接受本机地址。");
    }
    const origin = request.headers.origin;
    if (origin && origin !== `http://${host}`) {
      throw new HttpError(403, "Web Shell 仅接受同源请求。");
    }
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const method = request.method;
    if (pathname === "/api/sessions") {
      if (method === "GET") return sendJson(response, 200, await sessions.list());
      if (method === "POST") {
        await readJson(request);
        return sendJson(response, 201, await sessions.create());
      }
    }

    const match = /^\/api\/sessions\/([^/]+)(\/turns)?$/.exec(pathname);
    if (match && sessionIdPattern.test(match[1])) {
      const [, id, turns] = match;
      if (!turns && method === "GET") {
        const session = await requireSession(id);
        return sendJson(response, 200, { session, messages: await sessions.transcript(id).load(id) });
      }
      if ((turns && method === "POST") || (!turns && (method === "PATCH" || method === "DELETE"))) {
        if (occupied.has(id)) throw new HttpError(409, "此会话正在处理请求。");
        occupied.add(id);
        try {
          const session = await requireSession(id);
          if (method === "DELETE") {
            await sessions.delete(id);
            response.writeHead(204).end();
            return;
          }
          const body = await readJson(request);
          if (turns) {
            await streamTurn(response, session, field(body.prompt, "消息", 4000));
          } else {
            sendJson(response, 200, await sessions.save(id, field(body.title, "标题", 80)));
          }
        } finally {
          occupied.delete(id);
        }
        return;
      }
    }

    if (pathname.startsWith("/api/")) throw new HttpError(404, "未找到接口或会话。");
    await serveWeb(request, response, pathname, options.webDirectory);
  }

  return createServer((request, response) => {
    void route(request, response).catch((error: unknown) => {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) {
        response.end();
        return;
      }
      if (error instanceof HttpError) sendJson(response, error.status, { error: error.message });
      else {
        console.error(error);
        sendJson(response, 500, { error: "服务暂时无法处理请求。" });
      }
    });
  });
}
