import { readFile } from "node:fs/promises";
import { runAgentLoop } from "../core/agent-loop.ts";
import { ScriptedModel, type ScriptedRounds } from "../model/scripted-model.ts";
import type { Note } from "../storage/note-workspace.ts";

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
].join("\n");

const [option, prompt, ...extra] = process.argv.slice(2);
if (option === undefined || option === "--help") {
  console.log(help);
} else if (option !== "--prompt" || !prompt?.trim() || extra.length > 0) {
  console.error(`[${variant}] 请使用 --prompt <text> 提供一段提示词。\n${help}`);
  process.exitCode = 2;
} else {
  try {
    const fixturePath = new URL("../../../fixtures/onboarding.json", import.meta.url);
    const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as OnboardingFixture;
    const model = new ScriptedModel(fixture.model.rounds);

    for await (const event of runAgentLoop({
      prompt,
      model,
      notes: fixture.notes,
      signal: new AbortController().signal,
    })) {
      if (event.type === "text_delta") process.stdout.write(event.text);
    }
    process.stdout.write("\n");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${variant}] ${message}`);
    process.exitCode = 1;
  }
}
