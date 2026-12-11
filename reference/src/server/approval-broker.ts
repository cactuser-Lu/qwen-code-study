import { randomUUID } from "node:crypto";
import type { ApprovalPort } from "../permissions/policy.ts";
import type { WebApproval } from "./web-protocol.ts";

export function createApprovalBroker() {
  const pending = new Map<string, { token: string; decide: (approved: boolean) => void }>();
  function decide(sessionId: string, token: string, approved: boolean) {
    const request = pending.get(sessionId);
    if (!request || request.token !== token) return false;
    pending.delete(sessionId);
    request.decide(approved);
    return true;
  }
  return {
    forSession(sessionId: string, publish: (request: WebApproval) => Promise<void>): ApprovalPort {
      return {
        async request(call, signal) {
          signal.throwIfAborted();
          const token = randomUUID();
          const decision = new Promise<boolean>((resolve) => pending.set(sessionId, { token, decide: resolve }));
          const cancel = () => { decide(sessionId, token, false); };
          signal.addEventListener("abort", cancel, { once: true });
          const timer = setTimeout(cancel, 120_000);
          try {
            await publish({ token, call });
            return await decision;
          } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            if (pending.get(sessionId)?.token === token) pending.delete(sessionId);
          }
        },
      };
    },
    resolve: decide,
  };
}
