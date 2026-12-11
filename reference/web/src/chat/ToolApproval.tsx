import type { WebApproval } from "../../../src/server/web-protocol.ts";

export function ToolApproval({ request, deciding, decide, remote }: {
  request: WebApproval; deciding: boolean; decide: (approved: boolean) => void; remote: boolean;
}) {
  const { call } = request;
  const command = call.name === "run_command";
  const args = call.arguments as { path?: string; command?: string };
  return <section className="tool-approval" aria-label="工具审批">
    <div>
      <h3>{command ? "运行 PowerShell 命令" : "读取工作区文件"}</h3>
      <code>{command ? args.command : args.path}</code>
      {remote && <p>批准后，工具结果会发给当前模型供应方。</p>}
    </div>
    <div className="tool-approval-actions">
      <button type="button" disabled={deciding} onClick={() => decide(false)}>拒绝</button>
      <button type="button" disabled={deciding} onClick={() => decide(true)}>批准一次</button>
    </div>
  </section>;
}
