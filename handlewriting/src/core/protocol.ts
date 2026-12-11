export interface ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: unknown;
}

export type ToolResult =
  | { readonly callId: string; readonly status: "success"; readonly output: string }
  | {
      readonly callId: string;
      readonly status: "rejected" | "cancelled" | "error";
      readonly message: string;
    };

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export type Message =
  | { readonly role: "user"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string; readonly toolCalls: readonly ToolCall[] }
  | { readonly role: "tool"; readonly result: ToolResult };

export type ModelFrame =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "tool_call"; readonly call: ToolCall }
  | { readonly type: "model_end" };

export type TurnEndReason = "completed" | "cancelled" | "budget_exhausted" | "error";

export type AgentEvent =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "tool_requested"; readonly call: ToolCall }
  | { readonly type: "tool_result"; readonly result: ToolResult }
  | { readonly type: "turn_end"; readonly reason: TurnEndReason };
