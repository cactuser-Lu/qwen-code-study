export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const dataLines: string[] = [];
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        decoder.decode();
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line === "") {
          if (dataLines.length > 0) {
            const data = dataLines.join("\n");
            dataLines.length = 0;
            yield data;
          }
        } else if (line === "data" || line.startsWith("data:")) {
          const data = line.slice(5);
          dataLines.push(data.startsWith(" ") ? data.slice(1) : data);
        }
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // A cancelled or failed fetch can already have closed the stream.
    } finally {
      reader.releaseLock();
    }
  }
}
