import type { ToolCall, ToolResult } from "../core/protocol.ts";
import type { ApprovalPort, PermissionPolicy } from "../permissions/policy.ts";
import type { ToolRegistry } from "./tool-registry.ts";

export interface ToolRunnerOptions {
  readonly registry: ToolRegistry;
  readonly policy?: PermissionPolicy;
  readonly approval?: ApprovalPort;
  readonly signal: AbortSignal;
}

export async function runTool(_call: ToolCall, _options: ToolRunnerOptions): Promise<ToolResult> {
  // TODO(03) 在执行变更工具前通过权限与宿主审批。
  throw new Error("TODO(02) 查找并校验工具，执行后用原 callId 组装结果。");
}
