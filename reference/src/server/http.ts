import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { WebEvent } from "./web-protocol.ts";

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

export async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const type = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "请求需要 application/json。");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 32_768) {
      request.resume();
      throw new HttpError(413, "请求体过大。");
    }
    chunks.push(bytes);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Expected a JSON object");
    }
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "请求需要一个 JSON 对象。");
  }
}

export async function writeEvent(response: ServerResponse, event: WebEvent, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!response.write(`data: ${JSON.stringify(event)}\n\n`)) {
    await once(response, "drain", { signal });
  }
}

export async function serveWeb(
  request: IncomingMessage, response: ServerResponse, pathname: string, directory?: string,
) {
  if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(404, "未找到页面。");
  if (pathname === "/favicon.ico") {
    response.writeHead(204).end();
    return;
  }
  if (directory === undefined) throw new HttpError(404, "Web Shell 尚未构建。");
  const asset = /^\/assets\/([\w-][\w.-]*\.(?:js|css))$/.exec(pathname);
  if (pathname !== "/" && !asset) throw new HttpError(404, "未找到页面。");
  const relative = asset ? join("assets", asset[1]) : "index.html";
  const contentType = relative.endsWith(".js") ? "text/javascript" :
    relative.endsWith(".css") ? "text/css" : "text/html";
  const body = await readFile(join(directory, relative)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new HttpError(404, "Web Shell 资源尚未构建或不存在。");
    throw error;
  });
  response.writeHead(200, {
    "Content-Type": `${contentType}; charset=utf-8`,
    "Cache-Control": asset ? "public, max-age=3600" : "no-cache",
  });
  response.end(request.method === "HEAD" ? undefined : body);
}
