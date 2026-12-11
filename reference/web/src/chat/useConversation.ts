import { useEffect, useRef, useState } from "react";
import type { WebApproval, WebEvent } from "../../../src/server/web-protocol.ts";
import { replyToApproval, streamTurn } from "../api.ts";
import { describeError } from "../sessions/useSessions.ts";

export interface PendingTurn {
  readonly prompt: string;
  readonly reply: string;
  readonly activity: string;
  readonly approval?: WebApproval;
  readonly sessionId?: string;
}

export function applyEvent(turn: PendingTurn, event: WebEvent): PendingTurn {
  switch (event.type) {
    case "text_delta": return { ...turn, reply: turn.reply + event.text, activity: "" };
    case "tool_requested": return { ...turn, activity: `正在调用 ${event.call.name}…` };
    case "approval_requested": return { ...turn, approval: event.request, activity: "等待工具审批" };
    case "tool_result": return { ...turn, approval: undefined, activity: `工具结果 · ${event.result.status}` };
    default: return turn;
  }
}

export function useConversation({
  addSession, refreshSession, onError,
}: {
  addSession: () => Promise<string>; refreshSession: (id: string) => Promise<void>; onError: (message: string) => void;
}) {
  const [pending, setPending] = useState<PendingTurn>();
  const [deciding, setDeciding] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => active.current?.abort(), []);

  async function send(prompt: string, modelId: string, sessionId?: string) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending({ prompt, reply: "", activity: "" });
    onError("");
    let id = sessionId;
    try {
      id ??= await addSession();
      controller.signal.throwIfAborted();
      const reason = await streamTurn(id, prompt, modelId, controller.signal, (event) => {
        setPending((turn) => turn && applyEvent({ ...turn, sessionId: id }, event));
      });
      if (reason !== "completed" && reason !== "cancelled") onError("本轮未完成，请重新发送。");
    } catch (failure) {
      if (!controller.signal.aborted) onError(describeError(failure));
    } finally {
      try {
        if (id) await refreshSession(id);
      } catch (failure) {
        onError(describeError(failure));
      } finally {
        active.current = undefined;
        setPending(undefined);
      }
    }
  }

  async function decide(approved: boolean) {
    if (!pending?.approval || !pending.sessionId || deciding) return;
    const controller = active.current;
    setDeciding(true);
    try {
      await replyToApproval(pending.sessionId, pending.approval.token, approved);
    } catch (failure) {
      if (controller && !controller.signal.aborted && active.current === controller) onError(describeError(failure));
    } finally {
      setDeciding(false);
    }
  }

  return { pending, send, deciding, decide, stop: () => active.current?.abort() };
}
