import { open, readFile, truncate } from "node:fs/promises";
import type { Message } from "../core/protocol.ts";

export interface TranscriptStore {
  appendTurn(sessionId: string, messages: readonly Message[]): Promise<void>;
  load(sessionId: string): Promise<readonly Message[]>;
}

interface TurnRecord {
  readonly type: "turn_end";
  readonly sessionId: string;
  readonly messages: readonly Message[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMessage(value: unknown): value is Message {
  if (!isObject(value)) return false;
  switch (value.role) {
    case "user":
      return typeof value.content === "string";
    case "assistant":
      return typeof value.content === "string" && Array.isArray(value.toolCalls) &&
        value.toolCalls.every((call: unknown) => isObject(call) &&
          typeof call.callId === "string" && typeof call.name === "string" && "arguments" in call);
    case "tool": {
      const result = value.result;
      return isObject(result) && typeof result.callId === "string" && (
        (result.status === "success" && typeof result.output === "string") ||
        ((result.status === "rejected" || result.status === "cancelled" || result.status === "error") &&
          typeof result.message === "string")
      );
    }
    default:
      return false;
  }
}

function isCompletedTurn(value: unknown): value is readonly Message[] {
  if (!Array.isArray(value) || !value.every(isMessage) || value[0]?.role !== "user") {
    return false;
  }
  let index = 1;
  while (index < value.length) {
    const assistant = value[index++];
    if (assistant?.role !== "assistant") return false;
    if (assistant.toolCalls.length === 0) return index === value.length;
    for (const call of assistant.toolCalls) {
      const tool = value[index++];
      if (tool?.role !== "tool" || tool.result.callId !== call.callId) return false;
    }
  }
  return false;
}

function committedBytes(buffer: Buffer): number {
  return buffer.lastIndexOf(0x0a) + 1;
}

async function readTranscript(file: URL): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch (error) {
    if (isObject(error) && error.code === "ENOENT") return Buffer.alloc(0);
    throw error;
  }
}

function isTurnRecord(record: unknown): record is TurnRecord {
  return isObject(record) && record.type === "turn_end" &&
    typeof record.sessionId === "string" && !!record.sessionId.trim() &&
    isCompletedTurn(record.messages);
}

function parseRecord(line: string, lineNumber: number): TurnRecord {
  const error = `无法恢复会话日志第 ${lineNumber} 行。`;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch (cause) {
    throw new Error(error, { cause });
  }
  if (!isTurnRecord(record)) throw new Error(error);
  return record;
}

export function openTranscriptStore(file: URL): TranscriptStore {
  return {
    async appendTurn(sessionId, messages) {
      const record: TurnRecord = { type: "turn_end", sessionId, messages };
      const line = JSON.stringify(record) + "\n";
      if (!isTurnRecord(JSON.parse(line))) throw new Error("只能记录已完成的用户轮。");
      const previous = await readTranscript(file);
      const boundary = committedBytes(previous);
      if (boundary !== previous.length) await truncate(file, boundary);
      const handle = await open(file, "a");
      try {
        await handle.appendFile(line, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
    async load(sessionId) {
      const buffer = await readTranscript(file);
      const committed = buffer.subarray(0, committedBytes(buffer)).toString("utf8");
      const lines = committed.split("\n");
      const messages: Message[] = [];
      for (let index = 0; index < lines.length - 1; index++) {
        const record = parseRecord(lines[index], index + 1);
        if (record.sessionId === sessionId) {
          for (const message of record.messages) messages.push(message);
        }
      }
      return messages;
    },
  };
}
