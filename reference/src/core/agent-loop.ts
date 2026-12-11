import { runAgentLoopOnBus } from "./event-driven-loop.ts";
import type { AgentEvent, TurnEndReason } from "./protocol.ts";
import {
  createTurnRuntime, runModelRound, runToolBatch, type RunTurnInput, type TurnRuntime,
} from "./turn-runtime.ts";

export { DEFAULT_MAX_MODEL_ROUNDS } from "./turn-runtime.ts";
export type { RunTurnInput } from "./turn-runtime.ts";

async function* runSequential(runtime: TurnRuntime): AsyncGenerator<AgentEvent, TurnEndReason> {
  for (let round = 0; round < runtime.maxModelRounds; round++) {
    const calls = yield* runModelRound(runtime);
    if (calls.length === 0) return "completed";
    yield* runToolBatch(runtime, calls);
  }
  return "budget_exhausted";
}

export async function* runAgentLoop(input: RunTurnInput): AsyncGenerator<AgentEvent> {
  const runtime = createTurnRuntime(input);
  const { session } = runtime;
  const { signal, transcript } = input;
  const firstNewMessage = session.messages.length;
  let reason: TurnEndReason;
  try {
    signal.throwIfAborted();
    session.append({ role: "user", content: input.prompt });
    const run = input.orchestration === "events"
      ? runAgentLoopOnBus(runtime)
      : runSequential(runtime);
    reason = yield* run;

    if (reason === "completed" && transcript !== undefined) {
      await transcript.appendTurn(session.id, session.messages.slice(firstNewMessage));
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    reason = "cancelled";
  }
  yield { type: "turn_end", reason };
}
