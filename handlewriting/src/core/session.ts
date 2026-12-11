import type { Message } from "./protocol.ts";

export interface Session {
  readonly id: string;
  readonly messages: readonly Message[];
  append(message: Message): void;
}

export function createSession(_id: string): Session {
  throw new Error("TODO(01) 保存用户与助手消息供后续模型轮读取。");
}
