import { randomUUID } from "node:crypto";
import { LoopEventBus } from "./loop-event-bus.ts";
import type { AgentEvent, TurnEndReason } from "./protocol.ts";
import { runModelRound, runToolBatch, type TurnRuntime } from "./turn-runtime.ts";

const localBus = new LoopEventBus();

export async function* runAgentLoopOnBus(
  runtime: TurnRuntime,
  bus: LoopEventBus = localBus,
): AsyncGenerator<AgentEvent, TurnEndReason> {
  const runId = randomUUID();
  let requests = 0;
  bus.open(runId);
  try {
    bus.publish({ runId, type: "loop.started" });
    while (true) {
      const event = bus.take(runId);
      if (event === undefined) throw new Error("事件编排缺少下一步。");
      switch (event.type) {
        case "loop.started":
        case "tools.settled": {
          runtime.input.signal.throwIfAborted();
          if (requests >= runtime.maxModelRounds) return "budget_exhausted";
          requests++;
          const calls = yield* runModelRound(runtime);
          bus.publish({ runId, type: "model.settled", calls });
          break;
        }
        case "model.settled":
          if (event.calls.length === 0) return "completed";
          yield* runToolBatch(runtime, event.calls);
          bus.publish({ runId, type: "tools.settled" });
          break;
      }
    }
  } finally {
    bus.close(runId);
  }
}
