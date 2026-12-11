import type { ModelPort } from "../model/model-port.ts";
import type { Note } from "../storage/note-workspace.ts";
import type { AgentEvent } from "./protocol.ts";

export interface RunTurnInput {
  readonly prompt: string;
  readonly model: ModelPort;
  readonly notes: Readonly<Record<string, Note>>;
  readonly signal: AbortSignal;
}

export async function* runAgentLoop(_input: RunTurnInput): AsyncGenerator<AgentEvent> {
  // TODO(02) 执行工具批次并回填带相同 callId 的结果，再请求下一模型轮。
  // TODO(04) 接入取消和整次用户请求的模型轮数上限。
  throw new Error("TODO(01) 发起单次模型请求，转发文本并结束当前用户轮。");
}
