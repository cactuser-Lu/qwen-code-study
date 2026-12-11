import type { Message } from "../core/protocol.ts";

export interface TranscriptStore {
  appendTurn(sessionId: string, messages: readonly Message[]): Promise<void>;
  load(sessionId: string): Promise<readonly Message[]>;
}

export function openTranscriptStore(_file: URL): TranscriptStore {
  throw new Error("TODO(05) 追加完整用户轮并在重启后恢复已提交的消息。");
}
