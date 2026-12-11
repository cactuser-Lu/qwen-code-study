import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createChatCompletionsModel } from "../model/chat-completions.ts";
import type { Note } from "../storage/note-workspace.ts";
import { createStudyServer } from "./study-server.ts";

const project = fileURLToPath(new URL("../../../", import.meta.url));
const variant = basename(fileURLToPath(new URL("../../", import.meta.url)));
const { notes } = JSON.parse(await readFile(resolve(project, "fixtures/onboarding.json"), "utf8")) as {
  notes: Readonly<Record<string, Note>>;
};
const endpoint = process.env.QWEN_STUDY_CHAT_ENDPOINT;
const chat = endpoint ? {
  endpoint: new URL(endpoint),
  model: process.env.QWEN_STUDY_CHAT_MODEL || "study-model",
  apiKey: process.env.QWEN_STUDY_CHAT_API_KEY,
} : undefined;
if (chat && !["http:", "https:"].includes(chat.endpoint.protocol)) {
  throw new Error("QWEN_STUDY_CHAT_ENDPOINT 需要 HTTP 或 HTTPS URL。");
}
const port = Number(process.env.QWEN_STUDY_WEB_PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Web Shell 端口无效。");

const server = createStudyServer({
  dataDirectory: resolve(project, process.env.QWEN_STUDY_WEB_DATA ?? `.web-shell/${variant}`),
  webDirectory: resolve(project, `dist/web-${variant}`),
  notes,
  createModel: chat ? () => createChatCompletionsModel(chat) : undefined,
});
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (typeof address === "object" && address !== null) {
    console.log(`Qwen Study Web Shell http://127.0.0.1:${address.port}`);
  }
});
