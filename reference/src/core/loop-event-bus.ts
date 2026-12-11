import type { ToolCall } from "./protocol.ts";

export type LoopEvent =
  | { readonly runId: string; readonly type: "loop.started" }
  | { readonly runId: string; readonly type: "model.settled"; readonly calls: readonly ToolCall[] }
  | { readonly runId: string; readonly type: "tools.settled" };

export class LoopEventBus {
  private readonly queues = new Map<string, LoopEvent[]>();

  open(runId: string): void {
    if (this.queues.has(runId)) throw new Error(`运行 ${runId} 已打开。`);
    this.queues.set(runId, []);
  }

  publish(event: LoopEvent): boolean {
    const queue = this.queues.get(event.runId);
    if (queue === undefined) return false;
    queue.push(event);
    return true;
  }

  take(runId: string): LoopEvent | undefined {
    return this.queues.get(runId)?.shift();
  }

  close(runId: string): void {
    this.queues.delete(runId);
  }
}
