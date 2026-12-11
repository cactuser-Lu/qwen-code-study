import type { Message } from "./protocol.ts";

export interface Session {
  readonly id: string;
  readonly messages: readonly Message[];
  append(message: Message): void;
}

export function createSession(id: string, history: readonly Message[] = []): Session {
  const messages = [...history];

  return {
    id,
    get messages() {
      return messages.slice();
    },
    append(message) {
      messages.push(message);
    },
  };
}
