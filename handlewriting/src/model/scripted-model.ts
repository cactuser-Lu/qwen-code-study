import type { ModelFrame } from "../core/protocol.ts";
import type { ModelPort, ModelRequest } from "./model-port.ts";

export type ScriptedRounds = readonly (readonly ModelFrame[])[];

export class ScriptedModel implements ModelPort {
  readonly rounds: ScriptedRounds;

  constructor(rounds: ScriptedRounds) {
    this.rounds = rounds;
  }

  async *stream(_request: ModelRequest): AsyncGenerator<ModelFrame> {
    throw new Error("TODO(01) 记录模型请求，按脚本为当前轮逐个产出模型帧。");
  }
}
