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

export function createToolRegistry(tools: readonly Tool[]): ToolRegistry {
  const byName = new Map<string, Tool>();
  for (const tool of tools) {
    const name = tool.schema.name;
    if (byName.has(name)) throw new Error(`重复注册工具 ${name}。`);
    byName.set(name, tool);
  }

  return {
    schemas: () => Array.from(byName.values(), (tool) => tool.schema),
    get: (name) => byName.get(name),
  };
}
