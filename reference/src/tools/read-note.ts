import type { NoteWorkspace } from "../storage/note-workspace.ts";
import type { Tool } from "./tool-registry.ts";

function readId(args: unknown): string {
  if (
    typeof args !== "object" || args === null || !("id" in args) ||
    typeof args.id !== "string" || !args.id.trim()
  ) {
    throw new Error("read_note 需要非空字符串 id。");
  }
  return args.id.trim();
}

export function createReadNoteTool(workspace: NoteWorkspace): Tool {
  return {
    schema: {
      name: "read_note",
      description: "按 ID 读取笔记的标题和正文。",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", minLength: 1 } },
        required: ["id"],
      },
    },
    validate(args) {
      readId(args);
    },
    async execute(args) {
      const id = readId(args);
      const note = workspace.read(id);
      if (note === undefined) {
        throw new Error(`找不到笔记 ${id}。`);
      }
      return `${note.title}\n${note.body}`;
    },
  };
}
