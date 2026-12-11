import type { ToolCall } from "../core/protocol.ts";
import { ScriptedModel } from "./scripted-model.ts";

export function createReadNoteModel(): ScriptedModel {
  const call: ToolCall = {
    callId: "r1",
    name: "read_note",
    arguments: { id: "onboarding" },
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
      return result.status === "success"
        ? [
            { type: "text_delta", text: "已读取笔记：\n" },
            { type: "text_delta", text: result.output },
            { type: "model_end" },
          ]
        : [
            { type: "text_delta", text: `读取失败：${result.message}` },
            { type: "model_end" },
          ];
    },
  ]);
}
