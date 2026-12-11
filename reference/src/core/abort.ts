export async function waitForAbortable<T>(
  signal: AbortSignal,
  start: () => T | PromiseLike<T>,
): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
  });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return start();
    });
    const result = await Promise.race([work, aborted]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function* readUntilAborted<T>(
  source: AsyncIterable<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  let finished = false;
  try {
    while (true) {
      const next = await waitForAbortable(signal, () => iterator.next());
      if (next.done) {
        finished = true;
        return;
      }
      yield next.value;
    }
  } finally {
    if (!finished && iterator.return) {
      const closing = iterator.return();
      // A provider may still have a pending next(). Its cleanup must not block cancellation.
      void closing.catch(() => undefined);
      if (!signal.aborted) await waitForAbortable(signal, () => closing);
    }
  }
}
