import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openTranscriptStore } from "../storage/transcript-store.ts";
import type { SessionSummary } from "./web-protocol.ts";

export const UNTITLED = "新会话";
export const sessionIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function remove(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

export function createSessionStore(directory: string) {
  function file(id: string, extension: "json" | "jsonl") {
    if (!sessionIdPattern.test(id)) throw new Error("无效的会话 ID。");
    return join(directory, `${id}.${extension}`);
  }

  async function get(id: string): Promise<SessionSummary | undefined> {
    try {
      return JSON.parse(await readFile(file(id, "json"), "utf8")) as SessionSummary;
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  async function save(id: string, title: string, modelId?: string): Promise<SessionSummary> {
    const summary = { id, title, updatedAt: new Date().toISOString(), modelId };
    await mkdir(directory, { recursive: true });
    const path = file(id, "json");
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(summary), { encoding: "utf8", flag: "wx" });
    try {
      await rename(temporary, path);
    } finally {
      await remove(temporary);
    }
    return summary;
  }

  return {
    get,
    save,
    create: () => save(randomUUID(), UNTITLED),
    transcript: (id: string) => openTranscriptStore(pathToFileURL(file(id, "jsonl"))),
    async list(): Promise<SessionSummary[]> {
      let entries: string[];
      try {
        entries = await readdir(directory);
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
      const ids = entries.filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -5)).filter((id) => sessionIdPattern.test(id));
      const sessions = (await Promise.all(ids.map(get))).filter((item) => item !== undefined);
      return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async delete(id: string): Promise<void> {
      await remove(file(id, "jsonl"));
      await remove(file(id, "json"));
    },
  };
}
