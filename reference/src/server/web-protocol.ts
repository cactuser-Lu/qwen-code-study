import type { AgentEvent, Message, ToolCall } from "../core/protocol.ts";

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly modelId?: string;
}

export interface ModelSettings {
  readonly defaultModelId: string;
  readonly options: readonly { readonly id: string; readonly label: string; readonly source: "demo" | "provider" }[];
  readonly provider?: {
    readonly endpoint: string;
    readonly modelNames: readonly string[];
    readonly hasKey: boolean;
  };
}

export interface WebSession {
  readonly session: SessionSummary;
  readonly messages: readonly Message[];
}

export interface WebApproval {
  readonly token: string;
  readonly call: ToolCall;
}

export type WebEvent = AgentEvent
  | { readonly type: "approval_requested"; readonly request: WebApproval }
  | { readonly type: "stream_error"; readonly message: string };
