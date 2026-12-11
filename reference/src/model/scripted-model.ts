import type { ModelFrame } from "../core/protocol.ts";
import type { ModelPort, ModelRequest } from "./model-port.ts";

type ScriptedRound = readonly ModelFrame[] | ((request: ModelRequest) => readonly ModelFrame[]);
export type ScriptedRounds = readonly ScriptedRound[];

export class ScriptedModel implements ModelPort {
  readonly rounds: ScriptedRounds;
  private readonly requestLog: ModelRequest[] = [];

  constructor(rounds: ScriptedRounds) {
    this.rounds = rounds;
  }

  get requests(): readonly ModelRequest[] {
    return this.requestLog.slice();
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelFrame> {
    this.requestLog.push(request);
    const roundNumber = this.requestLog.length;
    const round = this.rounds[roundNumber - 1];

    if (round === undefined) {
      throw new Error(`脚本模型没有第 ${roundNumber} 轮的响应。`);
    }

    const frames = typeof round === "function" ? round(request) : round;
    for (const frame of frames) {
      yield frame;
    }
  }
}
