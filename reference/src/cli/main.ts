import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { DEFAULT_MAX_MODEL_ROUNDS, runAgentLoop } from "../core/agent-loop.ts";
import { createReadNoteModel } from "../model/read-note-scenario.ts";
import { ScriptedModel, type ScriptedRounds } from "../model/scripted-model.ts";
import { createUpdateNoteModel } from "../model/update-note-scenario.ts";
import { createNoteWorkspace, type Note } from "../storage/note-workspace.ts";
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
  `  --max-model-rounds <n>  每次请求的模型轮数上限（默认 ${DEFAULT_MAX_MODEL_ROUNDS}）`,
].join("\n");

async function main() {
  let args;
  let maxModelRounds = DEFAULT_MAX_MODEL_ROUNDS;
  try {
    args = parseArgs({
      options: {
        help: { type: "boolean" },
        prompt: { type: "string" },
        scenario: { type: "string" },
        approval: { type: "string" },
        "max-model-rounds": { type: "string" },
      },
    }).values;
    if (args.help || process.argv.length === 2) {
      console.log(help);
      return;
    }
    if (!args.prompt?.trim()) throw new Error("请使用 --prompt <text> 提供一段提示词。");
    if (args.scenario !== undefined && args.scenario !== "read-note" && args.scenario !== "update-note") {
      throw new Error("未知 --scenario。");
    }
    if (args.approval !== undefined && (
      args.scenario !== "update-note" || (args.approval !== "approve" && args.approval !== "deny")
    )) {
      throw new Error("仅 update-note 接受 --approval approve 或 --approval deny。");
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
    let model = new ScriptedModel(fixture.model.rounds);
    const tools: Tool[] = [];
    if (args.scenario === "read-note") {
      model = createReadNoteModel();
      tools.push(createReadNoteTool(workspace));
    } else if (args.scenario === "update-note") {
      model = createUpdateNoteModel();
      tools.push(createReadNoteTool(workspace), createUpdateNoteTool(workspace));
    }
    const approval = args.approval === undefined ? undefined : {
      request: async () => args.approval === "approve",
    };

    let hasText = false;
    for await (const event of runAgentLoop({
      prompt: args.prompt,
      model,
      notes: fixture.notes,
      registry: createToolRegistry(tools),
      approval,
      signal: controller.signal,
      maxModelRounds,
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
