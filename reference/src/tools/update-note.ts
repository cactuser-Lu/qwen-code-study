import type { NoteWorkspace } from "../storage/note-workspace.ts";
import type { Tool } from "./tool-registry.ts";

function updateArguments(args: unknown): { id: string; title: string } {
  if (
    typeof args !== "object" || args === null ||
    !("id" in args) || typeof args.id !== "string" || !args.id.trim() ||
    !("title" in args) || typeof args.title !== "string" || !args.title.trim()
  ) {
    throw new Error("update_note 需要非空字符串 id 和 title。");
  }
  return { id: args.id.trim(), title: args.title.trim() };
}

export function createUpdateNoteTool(workspace: NoteWorkspace): Tool {
  return {
    schema: {
      name: "update_note",
      description: "按 ID 修改笔记标题。",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1 },
        },
        required: ["id", "title"],
      },
    },
    validate(args) {
      updateArguments(args);
    },
    async execute(args) {
      const { id, title } = updateArguments(args);
      const note = workspace.updateTitle(id, title);
      if (note === undefined) throw new Error(`找不到笔记 ${id}。`);
      return note.title;
    },
  };
}
