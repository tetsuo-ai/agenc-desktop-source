/**
 * A ChatGPT plan job's proxy on a Lite model, with a stand-in login and the requests the room's Codex 0.173.0 sends
 * (cut to what matters, as in connected/codex/liteRoute.test.ts). Nothing leaves this computer: `replies` answer
 * every model request in turn.
 */
import { vi } from "vitest";
import { createCodexProxy } from "../../../src/main/market/jobRoom/connected/codex/responses.js";
import { GUEST_MODEL, ROOM_INSTRUCTIONS, type PlanModel } from "../../../src/main/market/jobRoom/connected/codex/wire.js";

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** A stand-in ChatGPT login: only the account claim the host sends as chatgpt-account-id. */
export const planToken = b64({ alg: "none", kid: "practice-only" }) + "." +
  b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-lite-answer-77";
export const instructionsItem = { type: "message", id: "msg_29029335-563d-5450-9e3d-3cdf874fb179", role: "developer",
  content: [{ type: "input_text", text: ROOM_INSTRUCTIONS }] };
export const jobItem = { type: "message", id: "msg_00000000-0305-7a72-b587-01a1adb650b1", role: "user",
  content: [{ type: "input_text", text: "Write a welcome file." }] };
export const firstTurn = [instructionsItem, jobItem];
const roomTool = { type: "function", name: "room_shell", description: "Run a foreground Bash command inside the job room.", strict: false,
  parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false } };

/** What the room's Codex sends the proxy for one model request with this history. */
export const roomRequest = (input: object[]) => ({
  method: "POST", host: "127.0.0.1:18321", path: "/v1/responses", authorization: "Bearer room-placeholder",
  body: { model: GUEST_MODEL, stream: true, input, tools: [roomTool], tool_choice: "auto", parallel_tool_calls: true,
    reasoning: { effort: "none" }, store: false, include: ["reasoning.encrypted_content"] },
});

/** A plan job's proxy whose model requests `replies` answer in turn, and what it sent. */
export function planProxy(replies: (() => Response)[], cents = 23, model: PlanModel = "gpt-6-luna", limits: object = {}) {
  const send = vi.fn<typeof fetch>(async () => replies.shift()!());
  const proxy = createCodexProxy("codex-plan", planToken, cents, new AbortController().signal, send, { model, ...limits });
  const sent = (n: number) => JSON.parse(String(send.mock.calls[n]![1]!.body)) as { input: Record<string, unknown>[] };
  return { proxy, send, sent };
}

/** The events of the room's stream, as the room's Codex reads them. */
export function roomEvents(body: string): Record<string, unknown>[] {
  return body.split("\n\n").flatMap((block) => block.split("\n").filter((line) => line.startsWith("data: ")))
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
}
