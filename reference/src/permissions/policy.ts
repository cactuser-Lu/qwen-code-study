import type { ToolCall } from "../core/protocol.ts";

export type PermissionDecision = "allow" | "ask" | "deny";

export interface PermissionPolicy {
  decide(call: ToolCall): PermissionDecision;
}

export interface ApprovalPort {
  request(call: ToolCall, signal: AbortSignal): Promise<boolean>;
}

export type PermissionRules = Readonly<Partial<Record<PermissionDecision, readonly string[]>>>;

export function createPermissionPolicy(rules: PermissionRules = {}): PermissionPolicy {
  return {
    decide({ name }) {
      if (rules.deny?.includes(name)) return "deny";
      if (rules.ask?.includes(name)) return "ask";
      if (rules.allow?.includes(name)) return "allow";
      if (name === "read_note") return "allow";
      return name === "update_note" ? "ask" : "deny";
    },
  };
}
