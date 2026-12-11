import type { ToolCall } from "../core/protocol.ts";

export type PermissionDecision = "allow" | "ask" | "deny";

export interface PermissionPolicy {
  decide(call: ToolCall): PermissionDecision;
}

export interface ApprovalPort {
  request(call: ToolCall, signal: AbortSignal): Promise<boolean>;
}

export function createPermissionPolicy(): PermissionPolicy {
  throw new Error("TODO(03) 定义读取与变更的权限规则，并在执行前止住拒绝的调用。");
}
