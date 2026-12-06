import { monotonicMs, deadlineSignal } from "../claimClock.js";
import { jobBearerFilter } from "./bearer.js";
import { providerFetch } from "./upstream.js";

export const MODEL = "claude-haiku-4-5-20251001";
export const PLACEHOLDER = "room-placeholder";
const API = "https://api.anthropic.com/v1/messages";
const LIMIT = 512 * 1024;
// The pinned native CLI's first request adds 17.2 KiB of system and message context.
// The wallet prices this bound. Over it, keep the approved task and room tools.
export const FIRST_ROOM_OVERHEAD = 18 * 1024;
const TOKEN_LIMIT = 1_000_000;
const bashTool = {
  name: "Bash",
  description: "Run one foreground shell command in the job room.",
  input_schema: {
    type: "object",
    properties: {
      command: { type: "string" },
      description: { type: "string" },
      timeout: { type: "number" },
    },
    required: ["command"],
    additionalProperties: false,
  },
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const keys = (v: Record<string, unknown>, names: string[]) => Object.keys(v).every((k) => names.includes(k));

function block(v: unknown, history = false): boolean {
  if (!record(v)) return false;
  if (
    v.cache_control !== undefined &&
    !(
      record(v.cache_control) &&
      v.cache_control.type === "ephemeral" &&
      keys(v.cache_control, ["type", "ttl"]) &&
      [undefined, "5m", "1h"].includes(v.cache_control.ttl as string)
    )
  )
    return false;
  if (v.type === "text") return typeof v.text === "string" && keys(v, ["type", "text", "cache_control"]);
  if (!history) return false;
  if (v.type === "tool_use")
    return (
      v.name === "Bash" &&
      typeof v.id === "string" &&
      record(v.input) &&
      keys(v, ["type", "name", "id", "input", "cache_control"])
    );
  return (
    v.type === "tool_result" &&
    typeof v.tool_use_id === "string" &&
    keys(v, ["type", "tool_use_id", "content", "is_error", "cache_control"]) &&
    (typeof v.content === "string" || (Array.isArray(v.content) && v.content.every((b) => block(b))))
  );
}
function messageBody(v: unknown): v is Record<string, unknown> & { max_tokens: number } {
  if (
    !record(v) ||
    v.model !== MODEL ||
    !integer(v.max_tokens) ||
    !v.max_tokens ||
    !keys(v, [
      "model",
      "messages",
      "max_tokens",
      "system",
      "tools",
      "stream",
      "temperature",
      "metadata",
      "tool_choice",
      "thinking",
      "context_management",
      "output_config",
    ])
  )
    return false;
  if (
    !Array.isArray(v.messages) ||
    !v.messages.length ||
    !v.messages.every(
      (m) =>
        record(m) &&
        keys(m, ["role", "content"]) &&
        ["assistant", "user"].includes(m.role as string) &&
        (typeof m.content === "string" ||
          (Array.isArray(m.content) && m.content.every((b) => block(b, true)))),
    )
  )
    return false;
  if (
    v.system !== undefined &&
    typeof v.system !== "string" &&
    !(Array.isArray(v.system) && v.system.every((b) => block(b)))
  )
    return false;
  return (
    v.tools === undefined ||
    (Array.isArray(v.tools) &&
      v.tools.every(
        (t) =>
          record(t) &&
          t.name === "Bash" &&
          !t.type &&
          record(t.input_schema) &&
          keys(t, ["name", "description", "input_schema", "cache_control", "strict"]),
      ))
  );
}

export interface RoomReply {
  status: number;
  body: string;
  type: string;
}
const refused = (status: number): RoomReply => ({
  status,
  body: '{"error":"The job room refused this request."}',
  type: "application/json",
});

export async function readReply(r: Response, maxBytes = LIMIT): Promise<Record<string, unknown>> {
  if (!r.ok || !r.body) {
    await r.body?.cancel();
    throw new Error();
  }
  const reader = r.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > maxBytes) throw new Error();
      chunks.push(Buffer.from(next.value));
    }
    const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!record(v)) throw new Error();
    return v;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function streamMessage(message: Record<string, unknown>, blocks: Record<string, unknown>[], reflects: (fields:object, providerFields?:object)=>boolean): string {
  const frames: string[] = [];
  const visible: object[] = [];
  const add = (type: string, data: Record<string, unknown>) => {
    const event = {type,...data};
    visible.push({event:type,data:event});
    frames.push("event: " + type + "\ndata: " + JSON.stringify(event) + "\n\n");
  };
  add("message_start", {
    message: {
      ...message,
      content: [],
      stop_reason: null,
      usage: { ...(message.usage as object), output_tokens: 0 },
    },
  });
  for (const [index, b] of blocks.entries()) {
    const tool = b.type === "tool_use";
    add("content_block_start", {
      index,
      content_block: tool ? { ...b, input: {} } : { type: "text", text: "" },
    });
    add("content_block_delta", {
      index,
      delta: tool
        ? { type: "input_json_delta", partial_json: JSON.stringify(b.input) }
        : { type: "text_delta", text: b.text },
    });
    add("content_block_stop", { index });
  }
  add("message_delta", {
    delta: { stop_reason: message.stop_reason, stop_sequence: null },
    usage: message.usage,
  });
  add("message_stop", {});
  if (reflects(visible, [])) throw new Error();
  return frames.join("");
}

function postClaude(path: string, token: string, body: string, signal: AbortSignal, send: typeof fetch) {
  return send(API + path, {
    method: "POST",
    redirect: "error",
    signal,
    credentials: "omit",
    headers: {
      authorization: "Bearer " + token,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "oauth-2025-04-20",
      "content-type": "application/json",
    },
    body,
  });
}

/** Check the job's bearer and model with one free token count. Never send the job or request a completion. */
export async function checkClaudeLogin(token: string, signal: AbortSignal, send = providerFetch): Promise<"ok" | "refused" | "unverified"> {
  const cutoff = deadlineSignal(monotonicMs() + 5000, signal);
  try {
    cutoff.throwIfAborted();
    const body = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "Ready." }] });
    const response = await postClaude("/count_tokens", token, body, cutoff, send);
    if (!response.ok) {
      await response.body?.cancel();
      cutoff.throwIfAborted();
      return response.status === 401 || response.status === 403 ? "refused" : "unverified";
    }
    const count = await readReply(response, 8192);
    cutoff.throwIfAborted();
    if (integer(count.input_tokens)) return "ok";
  } catch { /* Only the outcome leaves this check. */ }
  return "unverified";
}

// Keep twentieths of a microdollar so all token rates are exact.
const UNITS_PER_DOLLAR = 20_000_000;
export function createProviderProxy(
  token: string,
  payCents: number,
  signal: AbortSignal,
  send = providerFetch,
  limits: { firstPrompt?: string; deadline?: number; now?: () => number; current?: () => boolean; meter?: { reflection?: import("./bearer.js").ReflectionLedger; tokens: number; calls: number; record(tokens: number, calls: number): void }; recordUsage?: (costUsd: number | null) => void; onLoginRefused?: () => void } = {},
) {
  let spent = 0,
    tokens = limits.meter?.tokens ?? 0,
    calls = limits.meter?.calls ?? 0,
    busy = false,
    failed = false;
  let loginRefused = false;
  const reflectsBearer = jobBearerFilter(token, limits.meter?.reflection);
  const budget = payCents * (UNITS_PER_DOLLAR / 100);
  const now = limits.now ?? monotonicMs;
  const cutoff = limits.deadline === undefined ? signal : deadlineSignal(limits.deadline, signal, now);
  const expired = () => cutoff.aborted || limits.current?.() === false || now() >= (limits.deadline ?? Infinity);
  const post = async (path: string, data: object) => {
    const body = JSON.stringify(data);
    if (expired() || Buffer.byteLength(body) > LIMIT) throw new Error();
    if (path === "") {
      // If the provider accepts this call but returns no usage, keep the entire balance held.
      limits.meter?.record(TOKEN_LIMIT, calls);
      limits.recordUsage?.(null);
      if (expired()) {
        limits.meter?.record(tokens, calls);
        limits.recordUsage?.(spent / UNITS_PER_DOLLAR);
        throw new Error();
      }
    }
    const response = await postClaude(path, token, body, cutoff, send);
    if (response.status === 401 || response.status === 403) {
      loginRefused = true;
      limits.onLoginRefused?.();
    }
    if (expired()) throw new Error();
    return readReply(response);
  };
  return {
    loginRefused: () => loginRefused,
    costUsd: () => spent / UNITS_PER_DOLLAR,
    finished: () => calls > (limits.meter?.calls ?? 0) && !failed && !busy && !expired(),
    async request(v: unknown): Promise<RoomReply> {
      if (failed || expired() || busy || calls >= 64 || !integer(payCents) || spent >= budget || tokens >= TOKEN_LIMIT)
        return refused(403);
      if (
        !record(v) ||
        v.method !== "POST" ||
        v.host !== "127.0.0.1:18321" ||
        (v.path !== "/v1/messages" && v.path !== "/v1/messages?beta=true") ||
        v.authorization !== "Bearer " + PLACEHOLDER ||
        !messageBody(v.body) ||
        Buffer.byteLength(JSON.stringify(v.body)) > LIMIT
      )
        return refused(403);
      const body = v.body;
      let data = {
        model: MODEL,
        messages: body.messages,
        ...(body.system !== undefined && { system: body.system }),
        ...(Array.isArray(body.tools) && body.tools.length > 0 && { tools: [bashTool] }),
      };
      if (limits.firstPrompt !== undefined && calls === (limits.meter?.calls ?? 0) &&
          Buffer.byteLength(JSON.stringify(data)) > FIRST_ROOM_OVERHEAD + Buffer.byteLength(JSON.stringify(limits.firstPrompt))) {
        data = {model:MODEL,system:"Use Bash inside the job room. Put delivery files in /work/outbox.",
          messages:[{role:"user",content:limits.firstPrompt}], tools:[bashTool]};
      }
      busy = true;
      calls++;
      try {
        limits.meter?.record(tokens, calls);
        const count = (await post("/count_tokens", data)).input_tokens;
        if (!integer(count)) throw new Error();
        // Reserve at least one token per serialized byte and leave room for provider bookkeeping.
        const input = Math.max(Math.ceil(count * 1.1), Buffer.byteLength(JSON.stringify(data))) + 64;
        const max = Math.min(
          body.max_tokens,
          8192,
          TOKEN_LIMIT - tokens - input,
          Math.floor((budget - spent - 40 * input) / 100),
        );
        if (max < 1 || expired()) throw new Error();
        const answer = await post("", { ...data, max_tokens: max, stream: false });
        const u = answer.usage;
        if (!record(u) || !integer(u.input_tokens) || !integer(u.output_tokens)) throw new Error();
        const cache = u.cache_creation_input_tokens ?? 0,
          hits = u.cache_read_input_tokens ?? 0;
        if (!integer(cache) || !integer(hits)) throw new Error();
        const writes = u.cache_creation;
        if (writes != null && !record(writes)) throw new Error();
        const short = writes?.ephemeral_5m_input_tokens ?? 0;
        const long = writes?.ephemeral_1h_input_tokens ?? 0;
        if (!integer(short) || !integer(long) || short + long !== cache) throw new Error();
        spent += 20 * u.input_tokens + 100 * u.output_tokens + 25 * short + 40 * long + 2 * hits;
        limits.recordUsage?.(spent / UNITS_PER_DOLLAR);
        tokens += u.input_tokens + u.output_tokens + cache + hits;
        limits.meter?.record(tokens, calls);
        if (
          spent > budget ||
          tokens > TOKEN_LIMIT ||
          expired() ||
          !["end_turn", "tool_use", "stop_sequence"].includes(String(answer.stop_reason)) ||
          !Array.isArray(answer.content) ||
          !answer.content.length ||
          !answer.content.every(
            (b) =>
              record(b) &&
              ((b.type === "text" && typeof b.text === "string") ||
                (b.type === "tool_use" && b.name === "Bash" && typeof b.id === "string" && record(b.input))),
          )
        )
          throw new Error();
        // Only the fields the agent consumes cross the room boundary.
        const bashFields = new Set(["command","description","timeout","run_in_background","dangerouslyDisableSandbox"]);
        if (answer.content.some(b => b.type === "tool_use" && Object.keys(b.input).some(k => !bashFields.has(k))))
          throw new Error();
        const blocks = answer.content.map((b) =>
          b.type === "text"
            ? { type: "text", text: b.text }
            : { type: "tool_use", id: b.id, name: "Bash", input: b.input },
        );
        const message = {
          id: "msg_room_" + calls,
          type: "message",
          role: "assistant",
          model: MODEL,
          content: blocks,
          stop_reason: answer.stop_reason,
          stop_sequence: null,
          usage: { input_tokens: u.input_tokens, output_tokens: u.output_tokens },
        };
        const json = JSON.stringify(message);
        if (Buffer.byteLength(json) > LIMIT || json.includes(token) || reflectsBearer(message, [u.input_tokens, u.output_tokens, ...blocks.map(b => b.type === "text" ? b.text : [b.id, ...Object.values(b.input ?? {})])])) throw new Error();
        return body.stream === true
          ? { status: 200, body: streamMessage(message, blocks, reflectsBearer), type: "text/event-stream" }
          : { status: 200, body: json, type: "application/json" };
      } catch {
        failed = true;
        return refused(502);
      } finally {
        busy = false;
      }
    },
  };
}
