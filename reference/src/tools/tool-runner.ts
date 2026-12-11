import type { ToolCall, ToolResult } from "../core/protocol.ts";
import { waitForAbortable } from "../core/abort.ts";
import { createPermissionPolicy, type ApprovalPort, type PermissionPolicy } from "../permissions/policy.ts";
import type { ToolRegistry } from "./tool-registry.ts";

export interface ToolRunnerOptions {
  readonly registry: ToolRegistry;
  readonly policy?: PermissionPolicy;
  readonly approval?: ApprovalPort;
  readonly signal: AbortSignal;
}

const defaultPolicy = createPermissionPolicy();

function cancelled(call: ToolCall): ToolResult {
  return { callId: call.callId, status: "cancelled", message: "工具调用已取消。" };
}

export async function runTool(call: ToolCall, options: ToolRunnerOptions): Promise<ToolResult> {
  if (options.signal.aborted) return cancelled(call);
  const tool = options.registry.get(call.name);
  if (tool === undefined) {
    return { callId: call.callId, status: "error", message: `未知工具 ${call.name}。` };
  }

  try {
    tool.validate(call.arguments);
    const decision = (options.policy ?? defaultPolicy).decide(call);
    if (decision === "deny") {
      return { callId: call.callId, status: "rejected", message: "权限规则禁止执行。" };
    }
    if (decision === "ask") {
      const approval = options.approval;
      if (approval === undefined) {
        return { callId: call.callId, status: "rejected", message: "宿主无法提供审批。" };
      }
      const approved = await waitForAbortable(
        options.signal, () => approval.request(call, options.signal),
      );
      if (!approved) {
        return { callId: call.callId, status: "rejected", message: "宿主拒绝审批。" };
      }
    }

    options.signal.throwIfAborted();
    const output = await tool.execute(call.arguments, options.signal);
    return { callId: call.callId, status: "success", output };
  } catch (error) {
    if (options.signal.aborted) return cancelled(call);
    const message = error instanceof Error ? error.message : String(error);
    return { callId: call.callId, status: "error", message };
  }
}
