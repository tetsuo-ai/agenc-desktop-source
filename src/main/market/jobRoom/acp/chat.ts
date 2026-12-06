import { randomUUID } from "node:crypto";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { modelProfile, count, object } from "./profiles.js";
import { HERMES_GUEST_MODEL } from "./hermesJob.js";

type Rates = { model: string; tool: string | null; input: number; cached: number; output: number };
/** The model name the guest uses (Hermes: the room image's fixed placeholder; the host sends the job's real model). */
const guestModel = (id: ModelRoomAgent, model: string) => id === "hermes" ? HERMES_GUEST_MODEL : isPiRoomAgent(id) ? "paid" : model;

function bad(): never {
  throw new Error("Unsupported room model data.");
}
function stringContent(v: unknown): string {
  if (typeof v === "string") return v;
  if (!Array.isArray(v) || !v.every((b) => object(b) && b.type === "text" && typeof b.text === "string"))
    return bad();
  return v.map((b) => b.text).join("\n");
}
function commandArgs(s: unknown, description: boolean) {
  if (typeof s !== "string") return bad();
  const args: unknown = JSON.parse(s);
  if (
    !object(args) ||
    typeof args.command !== "string" ||
    !args.command.trim() ||
    Buffer.byteLength(args.command) > 32768 ||
    Object.keys(args).some((k) => k !== "command" && !(description && k === "description")) ||
    (args.description !== undefined && typeof args.description !== "string")
  )
    return bad();
  return {
    command: args.command,
    ...(typeof args.description === "string" && { description: args.description }),
  };
}
export function chatInput(id: ModelRoomAgent, b: Record<string, unknown>, profile: Rates = modelProfile(id)) {
  const { model, tool } = profile;
  const allowed = [
    "model",
    "messages",
    "tools",
    "stream",
    "stream_options",
    "max_tokens",
    "max_completion_tokens",
    "temperature",
    "top_p",
    "tool_choice",
    "reasoning_effort",
    "response_format",
  ];
  if (
    Object.keys(b).some((k) => !allowed.includes(k)) ||
    (b.tool_choice && !["auto", "none"].includes(String(b.tool_choice))) ||
    (b.response_format &&
      !(object(b.response_format) && ["text", "json_object"].includes(String(b.response_format.type))))
  )
    return bad();
  if (b.model !== guestModel(id, model) || !Array.isArray(b.messages) || !b.messages.length || b.messages.length > 1024)
    return bad();
  const messages = b.messages.map((m) => {
    if (!object(m) || !["system", "developer", "user", "assistant", "tool"].includes(String(m.role)))
      return bad();
    if (m.role === "tool") {
      if (typeof m.tool_call_id !== "string" || !/^call_[a-f0-9]{32}$/.test(m.tool_call_id)) return bad();
      return { role: "tool", tool_call_id: m.tool_call_id, content: stringContent(m.content) };
    }
    if (m.tool_calls !== undefined) {
      if (m.role !== "assistant" || !Array.isArray(m.tool_calls) || m.tool_calls.length !== 1) return bad();
      const t = m.tool_calls[0];
      if (
        !object(t) ||
        typeof t.id !== "string" ||
        !/^call_[a-f0-9]{32}$/.test(t.id) ||
        t.type !== "function" ||
        !object(t.function) ||
        t.function.name !== tool
      )
        return bad();
      return {
        role: "assistant",
        content: m.content == null ? "" : stringContent(m.content),
        tool_calls: [
          {
            id: t.id,
            type: "function",
            function: { name: tool, arguments: JSON.stringify(commandArgs(t.function.arguments, !isPiRoomAgent(id))) },
          },
        ],
      };
    }
    return { role: m.role, content: stringContent(m.content) };
  });
  // Local function descriptions come from the CLI. Only our own foreground command schema can leave the host.
  if (
    b.tools !== undefined &&
    (!Array.isArray(b.tools) ||
      !b.tools.every(
        (t) =>
          object(t) && t.type === "function" && object(t.function) && typeof t.function.name === "string",
      ))
  )
    return bad();
  const withTool =
    b.tool_choice !== "none" &&
    tool &&
    Array.isArray(b.tools) &&
    b.tools.some((t) => t.function.name === tool);
  // The pinned CLIs offer the room tool on job turns. Their separate system prompts name sessions.
  const firstRole = messages[0]!.role;
  if (!withTool && (firstRole === "system" || firstRole === "developer")) return bad();
  const tools = [
    {
      type: "function",
      function: {
        name: tool,
        description: "Run one foreground shell command inside the job room.",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, ...(!isPiRoomAgent(id) && {description: {type: "string"}}) },
          required: ["command"],
          additionalProperties: false,
        },
      },
    },
  ];
  return { model, messages, ...(withTool && { tools }), stream: false };
}

export function chatResult(
  id: ModelRoomAgent,
  response: Record<string, unknown>,
  toolOffered: boolean,
  boundCommand: (cmd: string) => string,
  rates: Rates = modelProfile(id),
) {
  const { model, tool } = rates;
  const u = response.usage;
  if (!object(u)) return bad();
  const prompt = u.prompt_tokens ?? (id === "grok" ? u.input_tokens : undefined);
  const completion = u.completion_tokens ?? (id === "grok" ? u.output_tokens : undefined);
  if (!count(prompt) || !count(completion) || !count(u.total_tokens)) return bad();
  if (
    (u.input_tokens !== undefined && u.input_tokens !== prompt) ||
    (u.output_tokens !== undefined && u.output_tokens !== completion)
  )
    return bad();
  const reasoning = object(u.completion_tokens_details)
    ? (u.completion_tokens_details.reasoning_tokens ?? 0)
    : 0;
  if (!count(reasoning)) return bad();
  // xAI can count reasoning separately. Only accept a total explained by the provider's fields.
  const visible = prompt + completion;
  if (u.total_tokens !== visible && !(id === "grok" && u.total_tokens === visible + reasoning)) return bad();
  const output = u.total_tokens - prompt;
  if (reasoning > output) return bad();
  const cached = object(u.prompt_tokens_details) ? (u.prompt_tokens_details.cached_tokens ?? 0) : 0;
  if (!count(cached) || cached > prompt) return bad();
  const price = (prompt - cached) * rates.input + cached * rates.cached + output * rates.output;
  const ticks = id === "grok" ? u.cost_in_usd_ticks : price;
  if (!count(ticks)) return bad();
  const usage = { prompt_tokens: prompt, completion_tokens: output, total_tokens: u.total_tokens };
  return {
    input: prompt,
    output,
    ticks,
    reply: () => {
      if (!Array.isArray(response.choices) || response.choices.length !== 1) return bad();
      const c = response.choices[0];
      if (!object(c) || !object(c.message) || c.message.role !== "assistant") return bad();
      let ticket: { id: string; command: string } | null = null;
      const text = c.message.content == null ? "" : stringContent(c.message.content);
      let toolCalls;
      let argumentsToCheck;
      if (c.finish_reason === "tool_calls" && toolOffered) {
        const ts = c.message.tool_calls;
        if (
          !Array.isArray(ts) ||
          ts.length !== 1 ||
          !object(ts[0]) ||
          ts[0].type !== "function" ||
          !object(ts[0].function) ||
          ts[0].function.name !== tool
        )
          return bad();
        const args = commandArgs(ts[0].function.arguments, !isPiRoomAgent(id));
        argumentsToCheck = { ...args };
        args.command = boundCommand(args.command);
        if (id === "grok" && !args.description) args.description = "Run the job command.";
        ticket = { id: "call_" + randomUUID().replaceAll("-", ""), command: args.command };
        toolCalls = [
          { id: ticket.id, type: "function", function: { name: tool, arguments: JSON.stringify(args) } },
        ];
      } else if (
        c.finish_reason !== "stop" ||
        !text.trim() ||
        (c.message.tool_calls != null &&
          !(Array.isArray(c.message.tool_calls) && !c.message.tool_calls.length))
      )
        return bad();
      const message = { role: "assistant", content: text, ...(toolCalls && { tool_calls: toolCalls }) };
      const header = { id: "chatcmpl-room", model: id === "hermes" ? HERMES_GUEST_MODEL : model, created: 0 };
      const value = {
        ...header,
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: c.finish_reason }],
        usage,
      };
      const frames = [
        {
          choices: [
            {
              index: 0,
              delta: {
                ...message,
                ...(toolCalls && { tool_calls: toolCalls.map((t) => ({ ...t, index: 0 })) }),
              },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: c.finish_reason }] },
        { choices: [], usage },
      ];
      const stream =
        frames
          .map(
            (f) => "data: " + JSON.stringify({ ...header, object: "chat.completion.chunk", ...f }) + "\n\n",
          )
          .join("") + "data: [DONE]\n\n";
      return { value, stream, ticket, text, filter: { value, argumentsToCheck }, providerFields: [text, ...Object.values(usage), ...Object.values(argumentsToCheck ?? {})] };
    },
  };
}
