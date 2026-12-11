export interface Note {
  readonly title: string;
  readonly body: string;
}

export interface NoteWorkspace {
  read(id: string): Note | undefined;
  updateTitle(id: string, title: string): Note | undefined;
}

export function createNoteWorkspace(notes: Readonly<Record<string, Note>>): NoteWorkspace {
  const byId = new Map(Object.entries(notes));
  return {
    read(id) {
      return byId.get(id);
    },
    updateTitle(id, title) {
      const note = byId.get(id);
      if (note === undefined) return undefined;
      const updated = { ...note, title };
      byId.set(id, updated);
      return updated;
    },
  };
}
