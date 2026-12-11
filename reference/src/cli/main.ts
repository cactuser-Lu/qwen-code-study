import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { DEFAULT_MAX_MODEL_ROUNDS, runAgentLoop } from "../core/agent-loop.ts";
import { createSession } from "../core/session.ts";
import { createChatCompletionsModel } from "../model/chat-completions.ts";
import type { ModelPort } from "../model/model-port.ts";
import { createReadNoteModel } from "../model/read-note-scenario.ts";
import { createRecallNoteModel } from "../model/recall-note-scenario.ts";
import { ScriptedModel, type ScriptedRounds } from "../model/scripted-model.ts";
import { createUpdateNoteModel } from "../model/update-note-scenario.ts";
import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
import { openTranscriptStore } from "../storage/transcript-store.ts";
import { createReadNoteTool } from "../tools/read-note.ts";
import { createToolRegistry, type Tool } from "../tools/tool-registry.ts";
import { createUpdateNoteTool } from "../tools/update-note.ts";

interface OnboardingFixture {
  readonly notes: Readonly<Record<string, Note>>;
  readonly model: { readonly rounds: ScriptedRounds };
}

const variant = new URL("../../", import.meta.url).pathname.split("/").at(-2);
const command = `node ${variant}/src/cli/main.ts`;
const help = [
  `qwen-code-study (${variant})`,
  "",
  "用法",
  `  ${command} --help`,
  `  ${command} --prompt "读取入职笔记"`,
  `  ${command} --prompt "读取入职笔记" --scenario read-note`,
  `  ${command} --prompt "修改入职笔记标题" --scenario update-note [--approval approve|deny]`,
  `  ${command} --prompt "上次标题改成了什么" --scenario recall-note --session <id> --transcript <path>`,
  "  --session <id> --transcript <path>  记录完整轮次，并在下次启动时恢复该会话",
  "  --chat-endpoint <url> --chat-model <name>  使用 Chat Completions 流（默认 study-model）",
  "  --orchestration <sequential|events>  选择顺序或事件驱动编排（默认 sequential）",
  `  --max-model-rounds <n>  每次请求的模型轮数上限（默认 ${DEFAULT_MAX_MODEL_ROUNDS}）`,
].join("\n");

async function main() {
  let args;
  let chatEndpoint: URL | undefined;
  let maxModelRounds = DEFAULT_MAX_MODEL_ROUNDS;
  try {
    args = parseArgs({
      options: {
        help: { type: "boolean" },
        prompt: { type: "string" },
        scenario: { type: "string" },
        approval: { type: "string" },
        session: { type: "string" },
        transcript: { type: "string" },
        "chat-endpoint": { type: "string" },
        "chat-model": { type: "string" },
        orchestration: { type: "string" },
        "max-model-rounds": { type: "string" },
      },
    }).values;
    if (args.help || process.argv.length === 2) {
      console.log(help);
      return;
    }
    if (!args.prompt?.trim()) throw new Error("请使用 --prompt <text> 提供一段提示词。");
    if (args.scenario !== undefined && args.scenario !== "read-note" &&
        args.scenario !== "update-note" && args.scenario !== "recall-note") {
      throw new Error("未知 --scenario。");
    }
    if (args.approval !== undefined && (
      args.scenario !== "update-note" || (args.approval !== "approve" && args.approval !== "deny")
    )) {
      throw new Error("仅 update-note 接受 --approval approve 或 --approval deny。");
    }
    if ((args.session !== undefined || args.transcript !== undefined) &&
        (!args.session?.trim() || !args.transcript?.trim())) {
      throw new Error("--session 和 --transcript 需要同时提供。");
    }
    if (args["chat-endpoint"] !== undefined) {
      chatEndpoint = new URL(args["chat-endpoint"]);
      if (chatEndpoint.protocol !== "http:" && chatEndpoint.protocol !== "https:") {
        throw new Error("--chat-endpoint 需要 HTTP 或 HTTPS URL。");
      }
    }
    if (args["chat-model"] !== undefined && (!chatEndpoint || !args["chat-model"].trim())) {
      throw new Error("--chat-model 需要非空模型名，并与 --chat-endpoint 一起使用。");
    }
    if (args.orchestration !== undefined && args.orchestration !== "sequential" &&
        args.orchestration !== "events") {
      throw new Error("--orchestration 可选 sequential 或 events。");
    }
    const rawBudget = args["max-model-rounds"];
    if (rawBudget !== undefined) {
      maxModelRounds = Number(rawBudget);
      if (!/^\d+$/.test(rawBudget) || !Number.isSafeInteger(maxModelRounds)) {
        throw new Error("--max-model-rounds 需要非负安全整数。");
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${variant}] ${message}\n${help}`);
    process.exitCode = 2;
    return;
  }

  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  try {
    const fixturePath = new URL("../../../fixtures/onboarding.json", import.meta.url);
    const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as OnboardingFixture;
    const workspace = createNoteWorkspace(fixture.notes);
    let model: ModelPort = new ScriptedModel(fixture.model.rounds);
    const tools: Tool[] = [];
    if (args.scenario === "read-note") {
      model = createReadNoteModel();
      tools.push(createReadNoteTool(workspace));
    } else if (args.scenario === "update-note") {
      model = createUpdateNoteModel();
      tools.push(createReadNoteTool(workspace), createUpdateNoteTool(workspace));
    } else if (args.scenario === "recall-note") {
      model = createRecallNoteModel();
    }
    if (chatEndpoint !== undefined) {
      model = createChatCompletionsModel({ endpoint: chatEndpoint, model: args["chat-model"] ?? "study-model" });
    }
    const approval = args.approval === undefined ? undefined : {
      request: async () => args.approval === "approve",
    };
    let transcript;
    let session;
    if (args.transcript !== undefined && args.session !== undefined) {
      transcript = openTranscriptStore(pathToFileURL(args.transcript));
      session = createSession(args.session, await transcript.load(args.session));
    }

    let hasText = false;
    for await (const event of runAgentLoop({
      prompt: args.prompt,
      model,
      notes: fixture.notes,
      session,
      transcript,
      registry: createToolRegistry(tools),
      approval,
      signal: controller.signal,
      maxModelRounds,
      orchestration: args.orchestration,
    })) {
      if (event.type === "text_delta") {
        process.stdout.write(event.text);
        hasText = true;
      } else if (event.type === "turn_end") {
        if (hasText) process.stdout.write("\n");
        if (event.reason === "cancelled") {
          console.error("已取消。");
          process.exitCode = 130;
        } else if (event.reason === "budget_exhausted") {
          console.error("模型轮次预算已耗尽。");
          process.exitCode = 1;
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${variant}] ${message}`);
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
}

await main();
