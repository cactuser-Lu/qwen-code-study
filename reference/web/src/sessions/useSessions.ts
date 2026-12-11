import { useEffect, useRef, useState } from "react";
import type { SessionSummary, WebSession } from "../../../src/server/web-protocol.ts";
import { createSession, deleteSession, listSessions, loadSession, renameSession } from "../api.ts";

export const describeError = (failure: unknown) => failure instanceof Error ? failure.message : "操作失败，请重试。";

export function useSessions(onError: (message: string) => void) {
  const [items, setItems] = useState<SessionSummary[]>([]);
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<WebSession>();
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const current = detail?.session.id === selected ? detail : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void listSessions(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setItems(next);
      setSelected(next[0]?.id);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) onError(describeError(error));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [onError]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    detailRequest.current = controller;
    void loadSession(selected, controller.signal).then((next) => {
      if (!controller.signal.aborted) setDetail(next);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) onError(describeError(error));
    });
    return () => controller.abort();
  }, [selected, onError]);

  async function add() {
    const session = await createSession();
    setItems((all) => [session, ...all]);
    setDetail({ session, messages: [] });
    setSelected(session.id);
    return session.id;
  }

  async function reload(id: string) {
    detailRequest.current?.abort();
    const [fresh, next] = await Promise.all([loadSession(id), listSessions()]);
    setDetail(fresh);
    setItems(next);
  }

  async function manage(action: () => Promise<void>) {
    setWorking(true);
    onError("");
    try {
      await action();
    } catch (failure) {
      onError(describeError(failure));
    } finally {
      setWorking(false);
    }
  }

  return {
    items, selected, current, loading, working,
    active: items.find(({ id }) => id === selected),
    select: setSelected, add, reload, manage,
    async rename(id: string, title: string) {
      const changed = await renameSession(id, title);
      setItems((all) => [changed, ...all.filter((session) => session.id !== id)]);
    },
    async remove(id: string) {
      await deleteSession(id);
      const next = items.filter((session) => session.id !== id);
      setItems(next);
      setSelected(next[0]?.id);
    },
  };
}
