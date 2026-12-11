import type { Message } from "../core/protocol.ts";
import { ScriptedModel } from "./scripted-model.ts";

function lastUpdatedTitle(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const assistant = messages[index];
    if (assistant.role !== "assistant") continue;
    for (let part = assistant.toolCalls.length - 1; part >= 0; part--) {
      const call = assistant.toolCalls[part];
      const reply = messages[index + part + 1];
      if (call.name === "update_note" && reply?.role === "tool" &&
          reply.result.callId === call.callId && reply.result.status === "success") {
        return reply.result.output;
      }
    }
  }
  return undefined;
}

export function createRecallNoteModel(): ScriptedModel {
  return new ScriptedModel([
    ({ messages }) => {
      const title = lastUpdatedTitle(messages);
      const text = title === undefined
        ? "当前会话没有已提交的标题更新。"
        : `会话记录中的新标题：${title}`;
      return [{ type: "text_delta", text }, { type: "model_end" }];
    },
  ]);
}
