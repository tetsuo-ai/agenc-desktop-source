import type { chatInput } from "../acp/chat.js";
import { object } from "../acp/profiles.js";

// Both requests use this same input. No server-side tools, prior response or remote files are available.
export function piOpenAiInput(chat: ReturnType<typeof chatInput>) {
  const input: object[] = [];
  for (const m of chat.messages) {
    if (m.role === "tool") {
      input.push({ type: "function_call_output", call_id: m.tool_call_id, output: m.content });
    } else if (m.tool_calls) {
      if (m.content) input.push({ role: "assistant", content: m.content });
      for (const t of m.tool_calls)
        input.push({
          type: "function_call",
          call_id: t.id,
          name: t.function.name,
          arguments: t.function.arguments,
        });
    } else {
      input.push({ role: m.role, content: m.content });
    }
  }
  return {
    model: chat.model,
    input,
    ...(chat.tools && { tools: chat.tools.map((t) => ({ type: "function", ...t.function })) }),
  };
}

export function piOpenAiReply(res: Record<string, unknown>, model: string) {
  if (res.status !== "completed" || res.model !== model || !Array.isArray(res.output) || !object(res.usage))
    throw new Error("Incomplete model response.");
  const parts = res.output.filter((p) => !(object(p) && p.type === "reasoning"));
  const item = parts[0];
  if (parts.length !== 1 || !object(item) || item.status !== "completed")
    throw new Error("Unexpected model output.");
  let message;
  if (item.type === "function_call" && item.name === "room_bash" && typeof item.arguments === "string")
    message = {
      role: "assistant",
      content: "",
      tool_calls: [{ type: "function", function: { name: item.name, arguments: item.arguments } }],
    };
  else {
    if (
      item.type !== "message" ||
      item.role !== "assistant" ||
      !Array.isArray(item.content) ||
      !item.content.every((p) => object(p) && p.type === "output_text" && typeof p.text === "string")
    )
      throw new Error("Unexpected model reply.");
    message = { role: "assistant", content: item.content.map((p) => p.text).join("") };
  }
  return {
    model,
    choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
    usage: {
      prompt_tokens: res.usage.input_tokens,
      completion_tokens: res.usage.output_tokens,
      total_tokens: res.usage.total_tokens,
      prompt_tokens_details: res.usage.input_tokens_details,
      completion_tokens_details: res.usage.output_tokens_details,
    },
  };
}
