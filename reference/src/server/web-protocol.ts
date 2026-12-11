import type { AgentEvent, Message } from "../core/protocol.ts";

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
}

export interface WebSession {
  readonly session: SessionSummary;
  readonly messages: readonly Message[];
}

export type WebEvent = AgentEvent | { readonly type: "stream_error"; readonly message: string };
