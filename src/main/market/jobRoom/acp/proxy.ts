import { googleInputCap, googleLimits } from "./googleLimits.js";
import { createHash, randomUUID } from "node:crypto";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { piReflectionFilter } from "../pi/reflection.js";
import { piOpenAiInput, piOpenAiReply } from "../pi/openai.js";
import { piApiKey, piCallTicks, piOpenAiOutput } from "../pi/profiles.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { jobBearerFilter, type ReflectionLedger } from "../connected/bearer.js";
import { deadlineSignal, monotonicMs } from "../claimClock.js";
import { readReply, type RoomReply } from "../connected/provider.js";
import { providerRefused } from "./verification.js";
import { providerFetch } from "../connected/upstream.js";
import { roomPermission } from "../connected/permission.js";
import { chatInput, chatResult } from "./chat.js";
import { geminiCommands } from "./geminiCommand.js";
import { geminiInput, geminiResult } from "./gemini.js";
import { readBusinessGrant, vertexModelUrl } from "./businessGrant.js";
import { AGY_BUSINESS_ROUTES, injectToken } from "../../hostLogin/routes.js";
import { decodeHermesCredential } from "./hermesJob.js";
import { isGoogleAgent, modelProfile, chatPath, gatewayHost, geminiPath, object, count } from "./profiles.js";

const LIMIT = 512 * 1024,
  TOKENS = 1000000,
  TICKS = 10000000000;
const deny = (status: number): RoomReply => ({
  status,
  type: "application/json",
  body: '{"error":"The room refused this model request."}',
});
interface Limits {
  deadline?: number;
  now?: () => number;
  current?: () => boolean;
  onLoginRefused?: () => void;
  recordUsage?: (cost: number | null) => void;
  meter?: {
    previousUsd?: number;
    reflection?: ReflectionLedger;
    tokens: number;
    calls: number;
    record(tokens: number, calls: number): void;
  };
}
export function roomModelProxy(
  id: ModelRoomAgent,
  credential: string,
  cents: number,
  signal: AbortSignal,
  send = providerFetch,
  limits: Limits = {},
) {
  if (isPiRoomAgent(id) && !piApiKey(id, credential)) throw new Error("Enter a provider API key.");
  // Hermes: the credential names the provider and model the person's Hermes uses (hermesJob.ts) and holds the key.
  const hermes = id === "hermes" ? decodeHermesCredential(credential) : null;
  if (id === "hermes" && !hermes) throw new Error("Enter the agent credential.");
  const profile = hermes ? hermes.profile : modelProfile(id),
    google = isGoogleAgent(id);
  const business = id === "antigravity-business";
  const grant = business ? readBusinessGrant(credential) : null;
  const key = grant?.access ?? hermes?.key ?? credential;
  const reflects = (isPiRoomAgent(id) ? piReflectionFilter : jobBearerFilter)(key, limits.meter?.reflection);
  const now = limits.now ?? monotonicMs;
  const grantEnd = grant ? now() + Math.max(0, grant.expires - Date.now()) : Infinity;
  const end = Math.min(limits.deadline ?? Infinity, grantEnd);
  const url = grant ? vertexModelUrl(grant.project) + ":generateContent" : profile.url;
  const cutoff = end === Infinity ? signal : deadlineSignal(end, signal, now);
  const live = () =>
    !cutoff.aborted && now() < end && (!business || grant !== null) && limits.current?.() !== false;
  const session = randomUUID();
  const commands = geminiCommands();
  let calls = limits.meter?.calls ?? 0,
    tokens = limits.meter?.tokens ?? 0,
    ticks = 0;
  let busy = false,
    failed = false,
    refused = false,
    completed = false;
  const answers = new Set<string>();
  let lastAnswer: string | null = null;
  const fingerprint = (s: string) => createHash("sha256").update(s.trim()).digest("hex");
  let ticket: { id: string; command: string } | null = null;
  type ToolGrant = { ticket: string; command: string; timeoutMs: number };
  let pendingGrant: ToolGrant | undefined, approvedGrant: ToolGrant | undefined;
  const bodyLimit = google ? googleInputCap : LIMIT;
  function serialize(data: object) {
    const body = JSON.stringify(data);
    if (Buffer.byteLength(body) > bodyLimit) throw new Error();
    return body;
  }
  async function post(url: string, body: string, transmission?: (possible: boolean) => void) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "AgenC-Desktop/1",
    };
    if (google && !business) headers["x-goog-api-key"] = key;
    else if (business) headers.authorization = injectToken(AGY_BUSINESS_ROUTES, url, "POST", () => key).authorization;
    else headers.authorization = "Bearer " + key;
    if (id === "opencode-go" || id === "pi-opencode-go") headers["x-opencode-session"] = session;
    if (!live()) throw new Error();
    transmission?.(true);
    let res: Response;
    try {
      res = await send(url, { method: "POST", headers, body, redirect: "error", credentials: "omit", signal: cutoff });
    } catch (error) {
      // Node attaches the resolver failure only to a rejected fetch. HTTP responses never enter this path.
      const cause = error instanceof TypeError ? error.cause : undefined;
      if (cause instanceof Error) {
        const dns = cause as NodeJS.ErrnoException & { hostname?: string };
        if (dns.syscall === "getaddrinfo" && dns.hostname === new URL(url).hostname &&
            (dns.code === "ENOTFOUND" || dns.code === "EAI_AGAIN")) transmission?.(false);
      }
      throw error;
    }
    if (await providerRefused(res, google)) {
      refused = true;
      limits.onLoginRefused?.();
      throw new Error();
    }
    return readReply(res);
  }
  return {
    takeCommand(callId: string, command: string, timeoutMs: number) {
      // Hermes and Antigravity assign a separate id to the approval.
      // Only the sole outstanding, byte-identical command can use that approval.
      const nativeId =
        id === "hermes"
          ? /^perm-check-[1-9][0-9]{0,8}$/.test(callId)
          : google && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(callId);
      if (!ticket || (ticket.id !== callId && !nativeId) || ticket.command !== command || !pendingGrant || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || !live())
        return false;
      ticket = null;
      approvedGrant = { ...pendingGrant, timeoutMs: Math.min(pendingGrant.timeoutMs, timeoutMs) };
      pendingGrant = undefined;
      return true;
    },
    releaseCommand() {
      const command = approvedGrant;
      approvedGrant = undefined;
      return command;
    },
    matchesAnswer: (text: string) => isPiRoomAgent(id) ? lastAnswer === fingerprint(text) : answers.has(fingerprint(text)),
    finished: () => completed && !busy && !failed && live(),
    loginRefused: () => refused,
    costUsd: () => ticks / TICKS,
    async request(v: unknown): Promise<RoomReply> {
      const remaining = cents * (TICKS / 100) - Math.ceil((limits.meter?.previousUsd ?? 0) * TICKS) - ticks;
      if (
        !count(cents) ||
        !Number.isSafeInteger(remaining) ||
        remaining <= 0 ||
        tokens >= TOKENS ||
        calls >= 64 ||
        !live() ||
        busy ||
        ticket ||
        failed
      )
        return deny(403);
      const streamPath = geminiPath + ":streamGenerateContent?alt=sse";
      if (
        !object(v) ||
        v.method !== "POST" ||
        v.host !== gatewayHost ||
        !object(v.body) ||
        v.authorization !== (google ? "room-placeholder" : "Bearer room-placeholder") ||
        (google
          ? v.path !== geminiPath + ":generateContent" && v.path !== streamPath
          : v.path !== chatPath) ||
        Buffer.byteLength(JSON.stringify(v.body)) > bodyLimit
      )
        return deny(403);
      let data;
      try {
        data = google ? geminiInput(v.body, commands) : chatInput(id, v.body, profile);
      } catch {
        return deny(403);
      }
      busy = true;
      try {
        const openai = id === "pi-openai" && "messages" in data ? piOpenAiInput(data) : undefined;
        let input: number = profile.context;
        calls++;
        limits.meter?.record(tokens, calls);
        if (openai) {
          if (piCallTicks("pi-openai") > remaining) throw new Error();
          const countReply = await post(url + "/input_tokens", serialize(openai));
          if (countReply.object !== "response.input_tokens" || !count(countReply.input_tokens) ||
              countReply.input_tokens > profile.context) throw new Error();
          input = Math.max(Math.ceil(countReply.input_tokens * 1.1), Buffer.byteLength(JSON.stringify(openai))) + 64;
        }
        const tokenBound = google ? input + googleLimits.output : openai ? input + piOpenAiOutput : input;
        const costBound = google
          ? input * profile.input + googleLimits.output * profile.output
          : isPiRoomAgent(id) ? piCallTicks(id) : input * Math.max(profile.input, profile.output);
        if (tokens + tokenBound > TOKENS || costBound > remaining || input > profile.context || !live())
          throw new Error();
        const max = 8192;
        const request = openai
          ? { ...openai, store: false, stream: false, service_tier: "default", reasoning: {effort: "none"},
              max_output_tokens: piOpenAiOutput, parallel_tool_calls: false }
          : google
          ? { ...data, generationConfig: { maxOutputTokens: max, candidateCount: 1 } }
          : { ...data, ...(id === "grok" ? { max_completion_tokens: max } : { max_tokens: max }) };
        const bodyToSend = serialize(request);
        if (!live()) throw new Error();
        let sent = false;
        let raw;
        try {
          limits.meter?.record(TOKENS, calls);
          limits.recordUsage?.(null);
          raw = await post(url, bodyToSend, possible => {
            sent = possible;
          });
        } catch (error) {
          if (!sent) {
            limits.meter?.record(tokens, calls);
            limits.recordUsage?.(ticks / TICKS);
          }
          throw error;
        }
        if (isPiRoomAgent(id) && raw.model !== profile.model) throw new Error();
        const response = openai ? piOpenAiReply(raw, profile.model) : raw;
        let proposed: ToolGrant | undefined;
        const boundCommand = (command: string) => {
          const left = Math.floor(((limits.deadline ?? now() + 120000) - now()) / 1000);
          const vote = roomPermission("Bash", { command }, left);
          if (vote.behavior !== "allow") throw new Error();
          const timeoutMs = Math.min(google ? 4000 : 600000, vote.updatedInput.timeout);
          const nonce = randomUUID().replaceAll("-", "");
          proposed = { ticket: nonce, command, timeoutMs };
          // Hermes asks for a one-time ACP decision on an inline interpreter invocation.
          // Both forms invoke only the pinned ticket reader. The command stays with the supervisor.
          return id === "hermes"
            ? `/usr/bin/python3 -I -c '__import__("runpy").run_path("/agent/tool.py",run_name="__main__")' ${nonce}`
            : "/usr/bin/python3 -I /agent/tool.py " + nonce;
        };
        const result = google
          ? geminiResult(response, "tools" in data, commands, boundCommand)
          : chatResult(id, response, "tools" in data, boundCommand, profile);
        if (
          result.input > input ||
          result.input + result.output > tokenBound ||
          (google && result.output > googleLimits.output) ||
          (openai && result.output > piOpenAiOutput) ||
          result.ticks > costBound
        )
          throw new Error();
        ticks += result.ticks;
        tokens += result.input + result.output;
        limits.recordUsage?.(ticks / TICKS);
        limits.meter?.record(tokens, calls);
        const reply = result.reply();
        const json = JSON.stringify(reply.value);
        const stream = google ? v.path === streamPath : v.body.stream === true;
        const body = stream ? reply.stream : json;
        if (
          !live() ||
          Buffer.byteLength(body) > LIMIT ||
          body.includes(key) ||
          reflects({
            reply: reply.filter,
            ...(proposed && { command: proposed.command }),
            ...(stream && {
              frames: body
                .split("\n")
                .filter((line) => line.startsWith("data: {"))
                .map((line) => JSON.parse(line.slice(6))),
            }),
          }, [...reply.providerFields, ...(proposed ? [proposed.command] : [])])
        )
          throw new Error();
        if (reply.ticket) {
          if (ticket) throw new Error();
          ticket = reply.ticket;
          pendingGrant = proposed;
        }
        completed = !ticket && !reply.ticket;
        lastAnswer = completed ? fingerprint(reply.text) : null;
        if (lastAnswer) answers.add(lastAnswer);
        return { status: 200, type: stream ? "text/event-stream" : "application/json", body };
      } catch {
        failed = true;
        return deny(502);
      } finally {
        busy = false;
      }
    },
  };
}

export { roomModelProxy as acpProxy };

