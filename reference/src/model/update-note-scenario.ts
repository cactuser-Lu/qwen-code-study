import type { ToolCall } from "../core/protocol.ts";
import { ScriptedModel } from "./scripted-model.ts";

export function createUpdateNoteModel(): ScriptedModel {
  const call: ToolCall = {
    callId: "u1",
    name: "update_note",
    arguments: { id: "onboarding", title: "入职准备清单" },
  };

  return new ScriptedModel([
    [{ type: "tool_call", call }, { type: "model_end" }],
    ({ messages }) => {
      const assistant = messages.at(-2);
      const tool = messages.at(-1);
      if (
        assistant?.role !== "assistant" ||
        !assistant.toolCalls.some((request) => request.callId === call.callId) ||
        tool?.role !== "tool" || tool.result.callId !== call.callId
      ) {
        throw new Error(`第二轮缺少与 ${call.callId} 配对的调用或结果。`);
      }

      const { result } = tool;
      const text = result.status === "success"
        ? `已更新笔记标题：${result.output}`
        : `未更新笔记：${result.message}`;
      return [{ type: "text_delta", text }, { type: "model_end" }];
    },
  ]);
}
