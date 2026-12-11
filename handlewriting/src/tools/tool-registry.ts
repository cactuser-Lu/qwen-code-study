import type { ToolSchema } from "../core/protocol.ts";

export interface Tool {
  readonly schema: ToolSchema;
  validate(args: unknown): void;
  execute(args: unknown, signal: AbortSignal): Promise<string>;
}

export interface ToolRegistry {
  schemas(): readonly ToolSchema[];
  get(name: string): Tool | undefined;
}

export function createToolRegistry(_tools: readonly Tool[]): ToolRegistry {
  throw new Error("TODO(02) 注册工具，分别提供给模型的声明和按名称查找接口。");
}
