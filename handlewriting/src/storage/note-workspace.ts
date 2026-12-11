export interface Note {
  readonly title: string;
  readonly body: string;
}

export interface NoteWorkspace {
  read(id: string): Note | undefined;
  updateTitle(id: string, title: string): Note | undefined;
}

export function createNoteWorkspace(_notes: Readonly<Record<string, Note>>): NoteWorkspace {
  // TODO(03) 添加只在获准工具执行后发生的标题更新。
  throw new Error("TODO(02) 用共享夹具创建虚拟笔记工作区并支持读取。");
}
