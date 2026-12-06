import { randomUUID } from "node:crypto";
import { machine, release, type as osType } from "node:os";
import { CODEX_PRICE, CODEX_CAP, CODEX_ENVELOPE_BYTES, CODEX_MIN_OUTPUT, CODEX_PLAN_OUTPUT, codexInputBound, codexMinimum, codexPlanInputBound } from "../../../../../vendor/agenc-wallet/codex-allowance.js";
import { jobBearerFilter, type ReflectionLedger } from "../bearer.js";
import { deadlineSignal, monotonicMs } from "../../claimClock.js";
import { providerFetch } from "../upstream.js";
import { CODEX_MODELS, CODEX_RESPONSES, CODEX_ROUTES, injectToken } from "../../../hostLogin/routes.js";
import { chatgptAccountId } from "../../../hostLogin/codex.js";
import type { RoomReply } from "../provider.js";
import { boundedText } from "../../../boundedText.js";
import { AnswerProblem, answerShape, codeWord, CODEX_ROOM_VERSION, completed, fieldPath, GUEST_MODEL, guestStream, inference, isPlanModel, ItemProblem, LIMIT, LITE_HEADER, liteModel, liteRecord, MODEL, natural, object, planModelIn, REASON_CHARS, ROOM_INSTRUCTIONS, STREAM_LIMIT, streamText, withShape, type PlanModel, type ProviderRequest } from "./wire.js";
export { isPlanModel, MODEL, PLAN_MODELS, type PlanModel } from "./wire.js";

const API = "https://api.openai.com/v1/responses";
const {tokens:TOKEN_CAP, input:MAX_INPUT, output:MAX_OUTPUT} = CODEX_CAP;
// Every allowed model is metered at CODEX_PRICE, the reviewed rate of gpt-5.4-mini ($0.75 in, $0.075 cached and
// $4.50 out per million tokens). There is no reviewed rate for the plan's gpt-6-luna or gpt-5.6-luna, so they are
// metered at that same rate, never a lower one (an unverified price, kept conservative on purpose), and the wallet's
// own check of a plan job's first turn uses the same rate and bounds.
//
// A plan call is priced from the request this proxy actually sends: its bytes' bound plus the route's margin for input
// (`codexPlanInputBound`), since the plan's route counts nothing before a call, and the plan's answer ceiling for output
// (CODEX_PLAN_OUTPUT, reasoning included), since its route takes no output limit. A call that reports more than either
// ends the job and keeps the whole reservation. Before 0.1.23 a plan call held a whole context window and a whole answer
// (78 cents), so a job paying less than about $2 could never use the plan.
const {input:INPUT, cached:CACHED, output:OUTPUT} = CODEX_PRICE;
const DOLLAR = CODEX_PRICE.cent * 100;
/** The least a plan job's first round can hold: one call of the smallest first request (5 cents). */
// The least a plan call can cost (shared/codexPlanMinimum.ts, which Settings > Market says too).
export { PLAN_MIN_CENTS } from "../../../../../shared/codexPlanMinimum.js";
/** The check before a claim, when the plan's catalog lists none of `PLAN_MODELS`: what is wrong, then what to do. */
export const NO_PLAN_MODEL = "The ChatGPT plan does not offer a model AgenC can use for paid jobs. Choose another agent in Settings > Market.";
const KEY_UNVERIFIED = "Codex could not verify this key.";
const PLAN_UNVERIFIED = "Codex could not verify access to the plan model.";
/** Every fixed sentence the two checks below end with, since a provider's diagnostics can hold the credential. */
export const CODEX_CHECK_FAILURES: ReadonlySet<string> = new Set([KEY_UNVERIFIED, PLAN_UNVERIFIED, NO_PLAN_MODEL]);
/** The check's sentence for a test request the plan's route did not complete, before why (`upstream reason`). */
export const PLAN_PROBE_FAILED = "The ChatGPT plan did not complete AgenC's test request: ";
/**
 * The shape of every upstream reason this file writes: its own words and figures, the provider's words only in a shape
 * no id or token has (`codeWord`, `fieldPath`, `modelName`), and for an answer it cannot read, its content type and the
 * fixed labels of its events and items (`withShape`). A reason fits in every line it is said in (`REASON_CHARS`).
 */
const UPSTREAM_REASON = new RegExp("^[A-Za-z0-9 '(),:._[\\]/-]{1," + REASON_CHARS + "}$");
/** True for a sentence the room's check may keep for Desktop: a fixed one, or the test request's with a reason of this file's own. */
export function codexCheckFailure(message: string): boolean {
  if (CODEX_CHECK_FAILURES.has(message)) return true;
  return message.startsWith(PLAN_PROBE_FAILED) && message.endsWith(".") &&
    UPSTREAM_REASON.test(message.slice(PLAN_PROBE_FAILED.length, -1));
}
// The catalog carries each model's instructions: the public Codex copy of it (codex-rs/models-manager/models.json,
// 14 models) is 668 KB, so the earlier 256 KiB bound refused every real catalog. Its read gets 15 s, not 5.
const CATALOG_LIMIT = 4 * 1024 * 1024;
const CATALOG_MS = 15_000;
// The check's test request: one tiny plan call through the job's own request, answered within 30 s.
const PROBE_MS = 30_000;
const PROBE_PROMPT = "Reply with the single word: ready";
const refuse = (status: number): RoomReply => ({
  status,
  type: "application/json",
  body: '{"error":"The job room refused this request."}',
});

interface Limits {
  /** The plan's model for this job, as the check before the claim chose it. A plan proxy without one refuses every call. */
  model?: PlanModel;
  firstPrompt?: string;
  requiresFile?: boolean;
  now?: () => number;
  deadline?: number;
  current?: () => boolean;
  meter?: { reflection?: ReflectionLedger; tokens: number; calls: number; record(tokens: number, calls: number): void };
  recordUsage?: (cost: number | null) => void;
  onLoginRefused?: () => void;
}

/** How one request reaches its provider: the plan's route with its model and session, or the API key's. */
interface Target {
  plan: boolean;
  /** Who answers, in a failure's words. */
  route: string;
  model: string;
  lite: boolean;
  /** One per job (and one per check): Codex's session, thread and request id. */
  session: string;
}
const planTarget = (model: string): Target =>
  ({ plan: true, route: "ChatGPT", model, lite: liteModel(model), session: randomUUID() });
const apiTarget = (): Target => ({ plan: false, route: "OpenAI", model: MODEL, lite: false, session: randomUUID() });
// The pinned Codex names itself as the room's app (its originator) at Codex's own version, as the app-server does for a
// client: `<originator>/<codex version> (<system>; <machine>) <terminal> (<client>; <client version>)`.
const USER_AGENT = `agenc_desktop/${CODEX_ROOM_VERSION} (${osType()} ${release()}; ${machine()}) unknown (agenc_desktop; 0.1.17)`;

// The room's placeholder becomes the real token only on the harness's official provider routes. A plan's request
// carries what the pinned Codex sends with every request to that route: its version, the model for the route's
// routing, its session ids, and for a Lite model the Lite header. The API key's request is as before.
function upstream(target: Target, path: "" | "/input_tokens", token: string) {
  const url = target.plan ? CODEX_RESPONSES : API + path;
  if (target.plan) {
    const account = chatgptAccountId(token);
    if (path !== "" || !account) throw new Error("The ChatGPT login is not usable.");
    const session = target.session;
    return {url, headers: {...injectToken(CODEX_ROUTES, url, "POST", () => token, {"chatgpt-account-id": account}),
      accept: "text/event-stream", version: CODEX_ROOM_VERSION, "x-codex-routing-hint": "model=" + target.model,
      "session-id": session, "thread-id": session, "x-client-request-id": session, "x-codex-window-id": session + ":0",
      ...(target.lite && {[LITE_HEADER]: "true"}), "user-agent": USER_AGENT}};
  }
  return {url, headers: {authorization:"Bearer " + token, "user-agent": "agenc_desktop/0.1.17"}};
}

/**
 * Why a provider refused a request, for the job's failure line and the room's check: the HTTP status, and the error's
 * type, code and parameter when it names them in a shape no id or token has (`codeWord`, `fieldPath`), as many of them
 * as fit (`REASON_CHARS`). Never its message, the body, the token or any id.
 */
export async function upstreamReason(response: Response, route: string): Promise<string> {
  let type: string | null = null, code: string | null = null, param: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // At most 16 KiB, for at most 3 s: a refusal that keeps its body coming names nothing.
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error()), 3000); });
    const body: unknown = JSON.parse(await Promise.race([boundedText(response, 16 * 1024), late]));
    const error = object(body) && object(body.error) ? body.error : object(body) && object(body.detail) ? body.detail : null;
    if (error) [type, code, param] = [codeWord(error.type), codeWord(error.code), fieldPath(error.param)];
  } catch {
    // An answer that is not JSON, too long or too slow names nothing.
  } finally {
    clearTimeout(timer);
    // A body still being read is let go without waiting on it.
    void response.body?.cancel().catch(() => {});
  }
  const said = (parts: (string | null)[]) => route + " answered " + response.status + (parts[0] ? " " + parts[0] : "") +
    (parts[1] && parts[1] !== parts[0] ? " " + parts[1] : "") + (parts[2] ? " (param: " + parts[2] + ")" : "");
  // The parameter goes first, then the code, then the type, until the line fits.
  for (const parts of [[type, code, param], [type, code, null], [type, null, null]]) if (said(parts).length <= REASON_CHARS) return said(parts);
  return said([null, null, null]);
}

async function postResponses(
  path: "" | "/input_tokens", body: string, token: string, signal: AbortSignal,
  send: typeof providerFetch, onRefusal: () => void, target: Target,
) {
  signal.throwIfAborted();
  const { url, headers } = upstream(target, path, token);
  let result: Response;
  try {
    result = await send(url, {
      method: "POST", credentials: "omit", redirect: "error", signal,
      headers: {...headers, "content-type":"application/json", originator:"agenc_desktop"},
      body,
    });
  } catch (error) {
    // A request the job stopped is the job's; any other is the network's.
    if (signal.aborted) throw error;
    throw new AnswerProblem(target.route + " could not be reached");
  }
  if (!result.ok) {
    if (result.status === 401 || result.status === 403) onRefusal();
    throw new AnswerProblem(await upstreamReason(result, target.route));
  }
  return result;
}

/** An answer as it came: the text of its stream up to the event that ends it, and its content type. */
interface Answer {
  text: string;
  kind: string | null;
}

// Like the pinned Codex, an answer is read as an event stream whatever its content type says (0.1.23 refused every
// answer that did not say `text/event-stream`, and on mainnet the plan's Lite route said something else: "ChatGPT
// answered 200 with an answer of no kind"). The content type is kept only to say what came when it cannot be read.
async function eventStream(response: Response, target: Target): Promise<Answer> {
  return { text: await streamText(response, STREAM_LIMIT, target.route), kind: response.headers.get("content-type") };
}

/**
 * The room's stream for a completed answer (`guestStream`), or why its items cannot reach the room: what the item is,
 * and when the answer held no item the room could be given, what kind of answer came back (`withShape`).
 */
function roomStream(final: Record<string, unknown>, answer: Answer, target: Target, call: number, usage: object, plan: boolean) {
  try {
    return guestStream(final.output, call, usage, plan, typeof final.end_turn === "boolean" ? final.end_turn : undefined);
  } catch (error) {
    if (!(error instanceof ItemProblem)) throw new AnswerProblem(target.route + "'s answer held an answer the room cannot take");
    const line = target.route + "'s answer held " + error.message;
    throw new AnswerProblem(error.empty ? withShape(line, answerShape(answer.text, answer.kind), false) : line);
  }
}

/** What an answer reports it used, in tokens, once it has been checked against the answer itself. */
interface Usage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  /** The cached part of the input: none when the answer leaves it out, the dearer reading, as Codex reads it. */
  cached: number;
}

/**
 * The use an answer reports, checked before it replaces the call's reservation (a refusal keeps the reservation): whole
 * counts that add up, some input (every request sends some), some output for an answer that reported any item (even one
 * it does not pass on: `reported_items`), a cached part
 * within the input and a reasoning part within the output. Codex takes an answer with no `usage`
 * (codex-api/src/sse/responses.rs:113); the room needs it for the allowance, so an answer with none says what kind of
 * answer it was (`withShape`).
 */
function meteredUsage(final: Record<string, unknown>, answer: Answer, target: Target): Usage {
  const u = final.usage;
  if (!object(u)) throw new AnswerProblem(withShape(target.route + "'s answer reported no use", answerShape(answer.text, answer.kind)));
  const cached = u.input_tokens_details == null ? { cached_tokens: 0 } : u.input_tokens_details;
  const output = u.output_tokens_details == null ? {} : u.output_tokens_details;
  const items = final.reported_items === true || (Array.isArray(final.output) && final.output.length > 0);
  if (
    !natural(u.input_tokens) || !natural(u.output_tokens) || u.total_tokens !== u.input_tokens + u.output_tokens ||
    u.input_tokens === 0 || (items && u.output_tokens === 0) ||
    !object(cached) || !natural(cached.cached_tokens) || cached.cached_tokens > u.input_tokens ||
    !object(output) || (output.reasoning_tokens != null && (!natural(output.reasoning_tokens) || output.reasoning_tokens > u.output_tokens))
  )
    throw new AnswerProblem(target.route + " reported use the room cannot account for");
  return { input_tokens: u.input_tokens, output_tokens: u.output_tokens, total_tokens: u.total_tokens, cached: cached.cached_tokens };
}

/** The body the plan's route takes for `data`: a Lite request in the pinned Codex's own field order. */
function planBody(data: ProviderRequest, target: Target): string {
  if (!target.lite) return JSON.stringify({ ...data, store: false, stream: true });
  const { model, input, tool_choice, parallel_tool_calls, reasoning, include, text } = data;
  return JSON.stringify({ model, stream: true, input, tool_choice, parallel_tool_calls, reasoning, store: false, include,
    prompt_cache_key: target.session, text });
}

// A fixed, non-inference count authenticates the selected key before the wallet signs.
export async function checkCodexKey(token: string, signal: AbortSignal, onRefusal: () => void, send = providerFetch) {
  const cutoff = deadlineSignal(monotonicMs() + 5000, signal);
  try {
    const body = JSON.stringify({ model: MODEL, input: "Ready." });
    const response = await postResponses("/input_tokens", body, token, cutoff, send, onRefusal, apiTarget());
    const count: unknown = JSON.parse(await boundedText(response, 8192));
    cutoff.throwIfAborted();
    if (object(count) && natural(count.input_tokens) && count.input_tokens <= 1024) return;
  } catch {
    // Provider and parser errors can include the credential.
  }
  throw new Error(KEY_UNVERIFIED);
}

/**
 * The check's test request: one tiny call to the plan's model, built and read exactly as a job's first call (the same
 * request, headers and checks), so a request the route refuses fails the check before any claim. It runs on the
 * seller's own plan, before every claim: about 1.5 KB in and a one-word answer out, a few hundred tokens, about $0.0005
 * at the reviewed gpt-5.4-mini rate and at most 4 cents held as a job's call is (none of it is any job's money).
 */
async function probePlan(token: string, model: PlanModel, signal: AbortSignal, onRefusal: () => void, send: typeof providerFetch) {
  const target = planTarget(model);
  const data = inference({ model: GUEST_MODEL, stream: true, input: [
    { type: "message", role: "developer", content: [{ type: "input_text", text: ROOM_INSTRUCTIONS }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: PROBE_PROMPT }] },
  ] }, true, model, liteRecord());
  const response = await postResponses("", planBody(data, target), token, signal, send, onRefusal, target);
  const answer = await eventStream(response, target);
  const final = completed(answer.text, model, { served: response.headers.get("openai-model"), route: target.route, kind: answer.kind, lite: target.lite });
  if (final.status !== "completed") throw new AnswerProblem(cutShort(final, target));
  meteredUsage(final, answer, target);
  const { items } = roomStream(final, answer, target, 1, {}, true);
  // The test request asks for one word: only an answer that ends the turn with a final message holding some text shows
  // that the route completes a job's request (an empty continuation, a call or a commentary does not).
  const last = items.at(-1);
  if (final.end_turn === false || last?.type !== "message" || last.phase === "commentary" || !last.content.some((part) => part.text.trim()))
    throw new AnswerProblem(withShape(target.route + "'s answer held no final message", answerShape(answer.text, answer.kind), false));
}

function cutShort(final: Record<string, unknown>, target: Target): string {
  const details = object(final.incomplete_details) ? final.incomplete_details : {};
  const reason = codeWord(details.reason);
  return target.route + "'s answer was cut short" + (reason ? " (" + reason + ")" : "");
}

// The registered plan catalog authenticates this bearer without starting inference, and names the job's model:
// the first of PLAN_MODELS the plan lists. A test request to that model then proves the route takes the job's request.
export async function checkCodexPlan(token: string, signal: AbortSignal, onRefusal: () => void, send = providerFetch): Promise<PlanModel> {
  const cutoff = deadlineSignal(monotonicMs() + CATALOG_MS, signal);
  let unlisted = false;
  let model: PlanModel | null = null;
  try {
    cutoff.throwIfAborted();
    const account = chatgptAccountId(token);
    if (!account) throw new Error();
    const response = await send(CODEX_MODELS + "?client_version=" + CODEX_ROOM_VERSION, {method:"GET", redirect:"error", credentials:"omit",
      headers:{...injectToken(CODEX_ROUTES, CODEX_MODELS, "GET", () => token, {"chatgpt-account-id": account}), accept:"application/json"}, signal:cutoff});
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) onRefusal();
      await response.body?.cancel().catch(() => {});
    } else {
      const catalog: unknown = JSON.parse(await boundedText(response, CATALOG_LIMIT));
      cutoff.throwIfAborted();
      model = planModelIn(catalog);
      // The login works and the plan answered with its catalog: none of its models is one AgenC runs paid jobs on.
      unlisted = !model && object(catalog) && Array.isArray(catalog.models);
    }
  } catch { /* The wallet cannot display provider diagnostics. */ }
  if (!model) throw new Error(unlisted ? NO_PLAN_MODEL : PLAN_UNVERIFIED);
  try {
    await probePlan(token, model, deadlineSignal(monotonicMs() + PROBE_MS, signal), onRefusal, send);
  } catch (error) {
    // Only this file's own words go on: the status and the provider's identifiers, never its message or body.
    if (error instanceof AnswerProblem && UPSTREAM_REASON.test(error.message)) throw new Error(PLAN_PROBE_FAILED + error.message + ".");
    throw new Error(PLAN_UNVERIFIED);
  }
  return model;
}

export function createCodexProxy(
  mode: "codex-api" | "codex-plan",
  token: string,
  payCents: number,
  signal: AbortSignal,
  send = providerFetch,
  limits: Limits = {},
) {
  const plan = mode === "codex-plan";
  // The API key runs the dated snapshot. A plan runs the model its check chose for this job, or nothing.
  const model: string | null = !plan ? MODEL : isPlanModel(limits.model) ? limits.model : null;
  const target = !plan ? apiTarget() : planTarget(model ?? "");
  const lite = plan && model !== null && target.lite;
  // The model's own items on a Lite job, by the id the room got for each, and the job's turn (`LiteRecord`).
  const record = liteRecord();
  const reflectsBearer = jobBearerFilter(token, limits.meter?.reflection);
  const now = limits.now ?? monotonicMs;
  const cutoff = limits.deadline === undefined ? signal : deadlineSignal(limits.deadline, signal, now);
  const expired = () => cutoff.aborted || limits.current?.() === false || now() >= (limits.deadline ?? Infinity);
  const budget = (payCents * DOLLAR) / 100;
  let spent = 0,
    calls = limits.meter?.calls ?? 0,
    tokens = limits.meter?.tokens ?? 0;
  let refused = false,
    failed = false,
    busy = false,
    delivered = false;
  // Why the job's model request could not be completed, in this file's words only (`upstreamReason`).
  let problem: string | null = null;
  const note = (reason: string) => { problem ??= reason; };

  const startingCalls = calls;
  let firstData: ProviderRequest | undefined;
  let replayBytes = 0;
  async function post(path: "" | "/input_tokens", body: string) {
    if (expired() || Buffer.byteLength(body) > LIMIT) {
      if (path === "") {
        limits.meter?.record(tokens, calls);
        limits.recordUsage?.(spent / DOLLAR);
      }
      throw new Error();
    }
    return postResponses(path, body, token, cutoff, send, () => {
      refused = true;
      limits.onLoginRefused?.();
      if (path === "") {
        // A rejected bearer never started inference. Keep the attempted call.
        limits.meter?.record(tokens, calls);
        limits.recordUsage?.(spent / DOLLAR);
      }
    }, target);
  }
  return {
    loginRefused: () => refused,
    costUsd: () => spent / DOLLAR,
    finished: () => delivered && !failed && !busy && !expired(),
    /** Why a model request could not be completed, for the job's failure line: fixed words and the provider's identifiers. */
    problem: () => problem,
    async request(v: unknown): Promise<RoomReply> {
      if (!failed && !busy && !expired()) {
        if (calls >= 64) note("the job used all 64 model calls a claim holds");
        else if (tokens >= TOKEN_CAP) note("the job used all the tokens a claim holds");
        else if (model === null) note("no ChatGPT plan model was checked for the job");
        else if (natural(payCents) && spent >= budget) note("the job used its model allowance");
      }
      if (
        failed ||
        busy ||
        expired() ||
        calls >= 64 ||
        tokens >= TOKEN_CAP ||
        model === null ||
        !natural(payCents) ||
        !Number.isSafeInteger(budget) ||
        spent >= budget ||
        !object(v) ||
        v.method !== "POST" ||
        v.path !== "/v1/responses" ||
        v.host !== "127.0.0.1:18321" ||
        v.authorization !== "Bearer room-placeholder"
      )
        return refuse(403);
      let data: ProviderRequest;
      try {
        data = inference(v.body, plan, model, record);
      } catch {
        return refuse(403);
      }
      busy = true;
      try {
        const first = calls === startingCalls;
        if (!plan && firstData && Buffer.byteLength(JSON.stringify(data)) > replayBytes) {
          // Keep the original job and a bounded account of the last tool result.
          const result = [...data.input].reverse().find(item => item.type === "function_call_output");
          const call = data.input.find(item => item.type === "function_call" && item.call_id === result?.call_id);
          if (!call || !result || typeof call.arguments !== "string" || typeof result.call_id !== "string") throw new Error();
          const text = typeof result.output === "string" ? result.output : JSON.stringify(result.output);
          data = {...firstData, input:[...firstData.input,
            {...call, arguments:call.arguments.length <= 256 ? call.arguments : JSON.stringify({command:"[previous room command]"})},
            {type:"function_call_output",call_id:result.call_id,output:text.slice(0, 400)}]};
        }
        const countBody = JSON.stringify(data);
        const bytes = Buffer.byteLength(countBody);
        // The first request is held to the envelope the wallet priced, on both routes.
        const promptBytes = limits.firstPrompt === undefined ? 0 : Buffer.byteLength(JSON.stringify(limits.firstPrompt));
        if (bytes > LIMIT || (first && limits.firstPrompt !== undefined && bytes > promptBytes + CODEX_ENVELOPE_BYTES))
          throw new AnswerProblem("the job's first request was larger than its allowance holds");
        if (limits.requiresFile && first) {
          const floor = codexMinimum(plan, promptBytes, true);
          if (calls + floor.calls > CODEX_CAP.calls || (plan && (tokens + floor.tokens > TOKEN_CAP || budget < floor.units)))
            throw new AnswerProblem("the job's allowance does not hold a tool call and an answer");
        }
        if (firstData && bytes > replayBytes) throw new Error();
        calls++;
        limits.meter?.record(tokens, calls);
        // A plan call reserves its request's bound and the plan's answer ceiling (see CODEX_PRICE above).
        let input = plan ? codexPlanInputBound(bytes) : MAX_INPUT,
          max = plan ? CODEX_PLAN_OUTPUT : MAX_OUTPUT;
        if (!plan) {
          const count: unknown = JSON.parse(await boundedText(await post("/input_tokens", countBody), 8192));
          if (!object(count) || !natural(count.input_tokens) || count.input_tokens > MAX_INPUT)
            throw new Error();
          input = Math.min(
            MAX_INPUT,
            Math.max(Buffer.byteLength(countBody), Math.ceil(count.input_tokens * 1.1)) + 64,
          );
          let heldInput = 0, heldOutput = 0;
          if (limits.requiresFile && first) {
            firstData = data;
            replayBytes = bytes + CODEX_ENVELOPE_BYTES;
            heldInput = codexInputBound(replayBytes);
            heldOutput = CODEX_MIN_OUTPUT;
          }
          if (firstData && input > codexInputBound(bytes)) throw new Error();
          max = Math.min(
            8192,
            Math.floor((budget - spent - (input + heldInput) * INPUT) / OUTPUT) - heldOutput,
            TOKEN_CAP - tokens - input - heldInput - heldOutput,
          );
        }
        if (max < CODEX_MIN_OUTPUT || spent + INPUT * input + OUTPUT * max > budget || tokens + input + max > TOKEN_CAP)
          throw new AnswerProblem("the next model call does not fit the job's allowance");
        const body = plan ? planBody(data, target)
          : JSON.stringify({ ...data, store: false, stream: true, max_output_tokens: max, service_tier: "default" });
        if (Buffer.byteLength(body) > LIMIT || expired()) throw new Error();
        // An interrupted inference has unknown usage. The wallet keeps the reservation.
        limits.meter?.record(TOKEN_CAP, calls);
        limits.recordUsage?.(null);
        if (expired()) {
          limits.meter?.record(tokens, calls);
          limits.recordUsage?.(spent / DOLLAR);
          throw new Error();
        }
        const response = await post("", body);
        // The ChatGPT route names the model it ran in its own header, which Codex itself reads; the API's answer does.
        const answer = await eventStream(response, target);
        const final = completed(answer.text, model,
          { served: plan ? response.headers.get("openai-model") : null, route: target.route, kind: answer.kind, lite });
        const u = meteredUsage(final, answer, target);
        if (u.input_tokens > input)
          throw new AnswerProblem(target.route + " reported " + u.input_tokens + " input tokens, over the " + input + " the call held");
        if (u.output_tokens > max)
          throw new AnswerProblem(target.route + " reported " + u.output_tokens + " output tokens, over the " + max + " the call held");
        const cached = u.cached;
        spent += (u.input_tokens - cached) * INPUT + cached * CACHED + u.output_tokens * OUTPUT;
        tokens += u.input_tokens + u.output_tokens;
        limits.recordUsage?.(spent / DOLLAR);
        limits.meter?.record(tokens, calls);
        if (expired()) throw new Error();
        if (spent > budget || tokens > TOKEN_CAP) throw new AnswerProblem(target.route + " reported more use than the job's allowance holds");
        if (final.status !== "completed") throw new AnswerProblem(cutShort(final, target));
        const stream = roomStream(final, answer, target, calls,
          { input_tokens: u.input_tokens, output_tokens: u.output_tokens, total_tokens: u.total_tokens }, plan);
        // Tool arguments are JSON strings. Check both the decoded keys and values and the wire form.
        const visible = stream.items.map((item) =>
          item.type === "function_call" ? { ...item, arguments: JSON.parse(item.arguments) } : item,
        );
        if (
          Buffer.byteLength(JSON.stringify(stream.body)) > LIMIT ||
          reflectsBearer([visible, stream.events]) ||
          stream.body.includes(token)
        )
          throw new AnswerProblem(target.route + "'s answer could not be passed to the room");
        if (lite && !stream.items.length) record.pending = record.pending.concat(stream.pending);
        else if (lite) {
          // The reasoning of earlier answers that held no item goes before the first item the model made since.
          const [first] = stream.upstream;
          if (first && record.pending.length) first[1] = { ...first[1], reasoning: [...record.pending, ...(first[1].reasoning ?? [])] };
          record.pending = [];
          for (const [id, kept] of stream.upstream) record.items.set(id, kept);
        }
        const last = stream.items.at(-1);
        // An answer whose route asks for one more request in the turn (`end_turn` false) is not the job's last.
        delivered = final.end_turn !== false && last?.type === "message" && last.phase !== "commentary" &&
          stream.items.every((item) => item.type === "message");
        return { status: 200, type: "text/event-stream", body: stream.body };
      } catch (error) {
        failed = true;
        if (error instanceof AnswerProblem && UPSTREAM_REASON.test(error.message)) note(error.message);
        return refuse(502);
      } finally {
        busy = false;
      }
    },
  };
}
