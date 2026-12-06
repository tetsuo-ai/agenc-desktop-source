/**
 * Bug J (0.1.22 real-money test on the Linux PC): with "ChatGPT plan (Codex login)" every claim was refused, because
 * the room's check required gpt-5.4-mini-2026-03-17, which the plan no longer lists, and read at most 256 KiB of a
 * catalog that is about 650 KB. The catalog below is the one the PC's own Codex CLI cached (slugs and visibility
 * only). The plan now runs the first model of PLAN_MODELS its catalog lists, carried from the check to the job.
 */
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CODEX_PRICE } from "../../../../../vendor/agenc-wallet/codex-allowance.js";
import { PC_PLAN_CATALOG_2026_12_02, planCatalog } from "../../../../../../tests/fixtures/codex-room/planCatalog.js";
import { liteStreamReply, planRoute, streamReply } from "../../../../../../tests/fixtures/codex-room/provider.js";
import { checkCodexPlan, createCodexProxy, MODEL, NO_PLAN_MODEL, PLAN_MIN_CENTS, PLAN_MODELS } from "./responses.js";
import { keepPlanModel, keptPlanModel } from "./planModel.js";
import { GUEST_MODEL, liteModel, planModelIn, servedBy, type PlanModel } from "./wire.js";

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
// A stand-in ChatGPT login: only the account claim the host sends as chatgpt-account-id.
const token = b64({ alg: "none", kid: "practice-only" }) + "." +
  b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-host-credential-77";
const signal = new AbortController().signal;
const message = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const input = {
  method: "POST", host: "127.0.0.1:18321", path: "/v1/responses", authorization: "Bearer room-placeholder",
  body: { model: GUEST_MODEL, stream: true, store: false, input: [{ role: "user", content: [{ type: "input_text", text: "Hello" }] }] },
};
const without = (...slugs: string[]) => PC_PLAN_CATALOG_2026_12_02.filter(([slug]) => !slugs.includes(slug));

describe("the plan's model, from the plan's own catalog", () => {
  it("takes the smallest allowed tier the PC's plan lists, newest first", () => {
    expect(PLAN_MODELS).toEqual(["gpt-6-luna", "gpt-5.6-luna", "gpt-5.4-mini-2026-03-17"]);
    expect(planModelIn(planCatalog())).toBe("gpt-6-luna");
    expect(planModelIn(planCatalog(without("gpt-6-luna")))).toBe("gpt-5.6-luna");
    // The old snapshot only where a plan still lists it.
    expect(planModelIn(planCatalog([...without("gpt-6-luna", "gpt-5.6-luna"), [MODEL, "list"]]))).toBe(MODEL);
  });

  it("takes no model the plan hides, none outside the list, and nothing from a catalog it cannot read", () => {
    expect(planModelIn(planCatalog(without("gpt-6-luna", "gpt-5.6-luna")))).toBeNull();
    expect(planModelIn(planCatalog([["gpt-6-luna", "hide"], ["gpt-5.6-luna", "hide"], ["gpt-6.2-sol", "list"]]))).toBeNull();
    for (const catalog of [null, [], {}, { models: {} }, { models: ["gpt-6-luna", null, { slug: "gpt-6-luna" }] }])
      expect(planModelIn(catalog)).toBeNull();
  });

  it("reads the whole catalog the plan's route sends, at its real size, and names the model", async () => {
    const body = JSON.stringify(planCatalog());
    expect(Buffer.byteLength(body)).toBeGreaterThan(512 * 1024);
    const refused = vi.fn();
    const route = planRoute(JSON.parse(body));
    const send = vi.fn<typeof fetch>(route);
    await expect(checkCodexPlan(token, signal, refused, send)).resolves.toBe("gpt-6-luna");
    // The catalog, then the check's one test request to the model it names (liteRoute.test.ts).
    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[0]![0])).toMatch(/^https:\/\/chatgpt\.com\/backend-api\/codex\/models\?/);
    expect(String(send.mock.calls[1]![0])).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(JSON.parse(String(send.mock.calls[1]![1]!.body)).model).toBe("gpt-6-luna");
    expect(refused).not.toHaveBeenCalled();
  });

  it("says plainly that the plan offers no model AgenC can use, and keeps the login", async () => {
    const refused = vi.fn();
    const send = vi.fn<typeof fetch>(async () => Response.json(planCatalog(without("gpt-6-luna", "gpt-5.6-luna"))));
    await expect(checkCodexPlan(token, signal, refused, send)).rejects.toThrow(NO_PLAN_MODEL);
    expect(NO_PLAN_MODEL).toBe("The ChatGPT plan does not offer a model AgenC can use for paid jobs. Choose another agent in Settings > Market.");
    expect(NO_PLAN_MODEL).not.toMatch(/—/);
    expect(refused).not.toHaveBeenCalled();
  });

  it("still says only that it could not verify a refused login, an unreadable answer or one past its bound", async () => {
    const refused = vi.fn();
    for (const reply of [new Response(token, { status: 401 }), new Response("{not json"), Response.json(planCatalog(undefined, 400_000))]) {
      const send = vi.fn<typeof fetch>(async () => reply);
      const error = await checkCodexPlan(token, signal, refused, send).catch((e: Error) => e);
      expect(String(error)).toBe("Error: Codex could not verify access to the plan model.");
    }
    expect(refused).toHaveBeenCalledOnce();
  });
});

describe("a plan job on the model its check chose", () => {
  // A plan model's answer on that model's own route: on a Lite model's each item comes in its own done event (and only
  // those count, as in Codex), on the old snapshot's the standard stream. `named` is what the answer's responses name,
  // `served` the route's own header.
  const SMALL = { input_tokens: 120, input_tokens_details: { cached_tokens: 20 }, output_tokens: 12, total_tokens: 132 };
  const answer = (model: string, named: string, served?: string) => liteModel(model)
    ? liteStreamReply([message("Welcome")], named, served ?? null, SMALL) : streamReply([message("Welcome")], named, served);
  function plan(model: PlanModel | undefined, reply: () => Response, cents = 78) {
    const send = vi.fn<typeof fetch>(async () => reply());
    return { proxy: createCodexProxy("codex-plan", token, cents, signal, send, model === undefined ? {} : { model }), send };
  }

  it("sends that model, and only on the official ChatGPT route", async () => {
    const { proxy, send } = plan("gpt-6-luna", () => answer("gpt-6-luna", "gpt-6-luna", "gpt-6-luna"));
    const reply = await proxy.request(input);
    expect(reply.status).toBe(200);
    expect(String(send.mock.calls[0]![0])).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(JSON.parse(String(send.mock.calls[0]![1]!.body)).model).toBe("gpt-6-luna");
    // The room still sees only its own name for the model.
    expect(reply.body).toContain('"model":"' + GUEST_MODEL + '"');
    expect(reply.body).not.toContain("gpt-6-luna");
    expect(proxy.finished()).toBe(true);
  });

  it("takes an answer only when every model it declares is the checked one or its dated snapshot", async () => {
    for (const [named, served] of [["gpt-6-luna", "gpt-6-luna"], ["gpt-6-luna", "GPT-6-Luna"], ["gpt-6-luna-2026-11-20", undefined],
      ["gpt-6-luna", undefined], ["gpt-6-luna-2026-11-20", "gpt-6-luna"]] as const) {
      const { proxy } = plan("gpt-6-luna", () => answer("gpt-6-luna", named, served));
      expect((await proxy.request(input)).status, named + " " + served).toBe(200);
    }
  });

  it("refuses an answer from any other model: a reroute, the old snapshot, another tier, or a field the header contradicts", async () => {
    for (const [named, served] of [["gpt-6-luna", "gpt-5.2"], [MODEL, undefined], ["gpt-6-luna-900k", undefined], ["gpt-5.6-luna", undefined],
      ["gpt-6-luna", "gpt-6-luna-pro"], ["gpt-6-luna-internal", "GPT-6-Luna"]] as const) {
      const { proxy } = plan("gpt-6-luna", () => answer("gpt-6-luna", named, served));
      const reply = await proxy.request(input);
      expect(reply.status, named + " " + served).toBe(502);
      expect(proxy.problem(), named + " " + served).toMatch(/^ChatGPT's answer came from another model(?: \((?:gpt-5\.2|gpt-5\.4-mini-2026-03-17|gpt-5\.6-luna)\))?$/);
      expect(reply.body).not.toContain("Welcome");
      expect(proxy.finished()).toBe(false);
    }
  });

  it("sends nothing at all without a checked model, or for a room that names a real model", async () => {
    for (const model of [undefined, "gpt-6.2-sol", "gpt-5.4-mini"] as const) {
      const { proxy, send } = plan(model as PlanModel | undefined, () => streamReply([message("Welcome")], "gpt-6-luna", "gpt-6-luna"));
      expect((await proxy.request(input)).status).toBe(403);
      expect(send).not.toHaveBeenCalled();
    }
    const { proxy, send } = plan("gpt-6-luna", () => streamReply([message("Welcome")], "gpt-6-luna", "gpt-6-luna"));
    for (const named of ["gpt-6-luna", MODEL, "gpt-6.2-sol"])
      expect((await proxy.request({ ...input, body: { ...input.body, model: named } })).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  // T8 (0.1.22 mainnet): a $1.00 request was refused before the claim, because a plan call held a whole context window
  // and a whole answer, 78 cents. A plan call is now priced from the request the room sends (0.1.23).
  it("prices a plan call from what it sends: 5 cents covers a small job's call at the reviewed rate, for every allowed model", async () => {
    expect(PLAN_MIN_CENTS).toBe(5);
    expect(CODEX_PRICE).toEqual({ cent: 400_000, input: 30, cached: 3, output: 180 });
    for (const model of PLAN_MODELS) {
      const short = plan(model, () => answer(model, model, model), 3);
      expect((await short.proxy.request(input)).status).not.toBe(200);
      expect(short.send).not.toHaveBeenCalled();
      const enough = plan(model, () => answer(model, model, model), PLAN_MIN_CENTS);
      expect((await enough.proxy.request(input)).status).toBe(200);
      expect(enough.proxy.costUsd()).toBeCloseTo((100 * 0.75 + 20 * 0.075 + 12 * 4.5) / 1e6, 12);
    }
  });

  it("leaves the API key's job on its dated snapshot, whatever plan model is around", async () => {
    const send = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/input_tokens") ? Response.json({ input_tokens: 30 }) : streamReply([message("Welcome")]));
    const proxy = createCodexProxy("codex-api", "stand-in-api-key-0123456789", 100, signal, send, { model: "gpt-6-luna" });
    expect((await proxy.request(input)).status).toBe(200);
    expect(send.mock.calls.map(call => JSON.parse(String(call[1]!.body)).model)).toEqual([MODEL, MODEL]);
  });
});

describe("the provider's word for the model it ran", () => {
  it("is the model asked for, or that model's dated snapshot, never another", () => {
    expect(servedBy("gpt-6-luna", "gpt-6-luna")).toBe(true);
    expect(servedBy("GPT-6-Luna", "gpt-6-luna")).toBe(true);
    expect(servedBy("gpt-6-luna-2026-11-20", "gpt-6-luna")).toBe(true);
    expect(servedBy(MODEL, MODEL)).toBe(true);
    for (const other of ["gpt-6-luna-900k", "gpt-6-luna-pro", "gpt-6-lunar", "gpt-6-luna-2026-11", "gpt-5.4-mini", "", null, 7])
      expect(servedBy(other, other === "gpt-5.4-mini" ? MODEL : "gpt-6-luna")).toBe(false);
  });
});

describe("the plan model kept from the check to the job", () => {
  const made: string[] = [];
  afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  const folder = () => { const dir = mkdtempSync(join(tmpdir(), "plan-model-")); made.push(dir); return dir; };
  const version = "a".repeat(64), other = "b".repeat(64);

  it("is kept for one login generation and replaced by a later check", () => {
    const dir = folder();
    expect(keptPlanModel(dir, version, token)).toBeNull();
    keepPlanModel(dir, version, "gpt-5.6-luna", token);
    expect(keptPlanModel(dir, version, token)).toBe("gpt-5.6-luna");
    keepPlanModel(dir, version, "gpt-6-luna", token);
    expect(keptPlanModel(dir, version, token)).toBe("gpt-6-luna");
    expect(keptPlanModel(dir, version, token + "rotated")).toBeNull();
    // Another login's generation has none.
    expect(keptPlanModel(dir, other, token)).toBeNull();
  });

  it("is only ever a name from the allowed list, in a plain file of this user's", () => {
    const dir = folder();
    expect(() => keepPlanModel(dir, version, "gpt-6.2-sol" as PlanModel, token)).toThrow();
    expect(() => keepPlanModel(dir, "../" + version, "gpt-6-luna", token)).toThrow();
    writeFileSync(join(dir, ".paid-agent-plan-model." + version), "gpt-6.2-sol");
    expect(keptPlanModel(dir, version, token)).toBeNull();
    writeFileSync(join(dir, ".paid-agent-plan-model." + version), "gpt-6-luna\n");
    expect(keptPlanModel(dir, version, token)).toBeNull();
    const elsewhere = join(dir, "elsewhere");
    writeFileSync(elsewhere, "gpt-6-luna");
    symlinkSync(elsewhere, join(dir, ".paid-agent-plan-model." + other));
    expect(keptPlanModel(dir, other, token)).toBeNull();
    expect(keptPlanModel(dir, "not-a-version", token)).toBeNull();
  });
});
