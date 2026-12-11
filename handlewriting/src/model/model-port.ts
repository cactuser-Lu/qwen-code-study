import type { Message, ModelFrame, ToolSchema } from "../core/protocol.ts";

export interface ModelRequest {
  readonly messages: readonly Message[];
  readonly toolSchemas: readonly ToolSchema[];
  readonly signal: AbortSignal;
}

export interface ModelPort {
  stream(request: ModelRequest): AsyncIterable<ModelFrame>;
}
