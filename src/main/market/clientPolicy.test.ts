import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  agencPolicyUrl, ClientPolicy, DEFAULT_POLL_SECONDS, parsePolicyBody, parsePolicyHeaders, parseSharedReads, retryAfterSeconds, safeSharedBase, walletPolls, type PolicyView,
} from "./clientPolicy.js";

const BODY = {
  installId: "desktop-0123456789abcdef", anonymous: false, allowance: 960, remaining: 960, reserveAllowance: 300, reserveRemaining: 300,
  resetAt: "2026-12-08T00:00:00.000Z", resetEpochSeconds: 1796688000,
  intervalsSeconds: { marketPanel: 240, settingsOverview: 800, walletTick: 200, history: 600, priceTtl: 300 },
  backgroundPolling: true, activeInstalls: 100, recomputeSeconds: 300,
};

interface Timer { run: () => void; ms: number }
function harness(answers: (() => Response | Promise<Response>)[], now = { t: Date.parse("2026-12-07T12:00:00Z") }) {
  const timers: Timer[] = [];
  const calls: string[] = [];
  let enabled = true;
  const views: PolicyView[] = [];
  const policy = new ClientPolicy({
    url: () => "https://example.test/api/client-policy?client=desktop-0123456789abcdef",
    enabled: () => enabled,
    fetch: (async (url: string) => {
      calls.push(String(url));
      const next = answers.shift();
      if (next === undefined) throw new Error("no answer");
      return next();
    }) as unknown as typeof fetch,
    now: () => now.t,
    setTimer: (run, ms) => { const timer = { run, ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const at = timers.indexOf(timer as Timer); if (at >= 0) timers.splice(at, 1); },
  });
  policy.subscribe((view) => views.push(view));
  return { policy, timers, calls, views, now, setEnabled: (value: boolean) => { enabled = value; } };
}
const json = (body: unknown, init: ResponseInit = {}) => () => new Response(JSON.stringify(body), { status: 200, ...init });

describe("the server's policy is read and kept to safe limits", () => {
  it("takes the intervals and the flag, reads again after recomputeSeconds", async () => {
    const h = harness([json(BODY)]);
    h.policy.start();
    await h.policy.read();
    expect(h.calls).toEqual(["https://example.test/api/client-policy?client=desktop-0123456789abcdef"]);
    const view = h.policy.view();
    expect(view.seconds).toEqual({ marketPanel: 240, settingsOverview: 800, walletTick: 200, history: 600, priceTtl: 300 });
    expect(view.backgroundPolling).toBe(true);
    expect(view.slower).toBe(false);
    expect(h.timers.at(-1)?.ms).toBe(300_000);
    expect(h.views.length).toBe(1);
  });

  it("clamps to the minimums and maximums", () => {
    const facts = parsePolicyBody({ ...BODY, intervalsSeconds: { marketPanel: 1, settingsOverview: 999999, walletTick: 0.5, history: 5, priceTtl: 1e9 } });
    expect(facts?.intervals).toEqual({ marketPanel: 20, settingsOverview: 1800, walletTick: 20, history: 300, priceTtl: 3600 });
  });

  it("ignores values that are not numbers and keeps the defaults for them", async () => {
    const h = harness([json({ ...BODY, intervalsSeconds: { marketPanel: "fast", walletTick: null, history: 900 }, backgroundPolling: "no" })]);
    h.policy.start();
    await h.policy.read();
    const view = h.policy.view();
    expect(view.seconds.marketPanel).toBe(DEFAULT_POLL_SECONDS.marketPanel);
    expect(view.seconds.history).toBe(900);
    expect(view.backgroundPolling).toBe(true);
  });

  it("keeps the recompute time within 1 and 60 minutes", async () => {
    const h = harness([json({ ...BODY, recomputeSeconds: 5 })]);
    h.policy.start();
    await h.policy.read();
    expect(h.timers.at(-1)?.ms).toBe(60_000);
  });

  it("reads the same facts from /api/rpc headers", () => {
    const headers = new Headers({
      "x-agenc-poll-market-panel-seconds": "240", "x-agenc-poll-settings-overview-seconds": "800", "x-agenc-poll-wallet-tick-seconds": "200",
      "x-agenc-poll-history-seconds": "600", "x-agenc-poll-price-ttl-seconds": "300", "x-agenc-background-polling": "0",
      "x-agenc-rpc-daily-remaining": "12",
    });
    const facts = parsePolicyHeaders(headers);
    expect(facts.intervals).toEqual({ marketPanel: 240, settingsOverview: 800, walletTick: 200, history: 600, priceTtl: 300 });
    expect(facts.backgroundPolling).toBe(false);
    expect(facts.remaining).toBe(12);
  });

  it("builds the address from the install id, or the anonymous pool", () => {
    expect(agencPolicyUrl("desktop-0123456789abcdef")).toBe("https://marketplace.agenc.tech/api/client-policy?client=desktop-0123456789abcdef");
    expect(agencPolicyUrl(null)).toBe("https://marketplace.agenc.tech/api/client-policy");
  });

  it("reads nothing off AgenC's connection", async () => {
    const h = harness([json(BODY)]);
    h.setEnabled(false);
    h.policy.start();
    await h.policy.read();
    expect(h.calls).toEqual([]);
    expect(h.policy.view().seconds).toEqual(DEFAULT_POLL_SECONDS);
  });
});

describe("429 and Retry-After", () => {
  it("a 429 from the policy waits as long as Retry-After says", async () => {
    const h = harness([() => new Response("{}", { status: 429, headers: { "retry-after": "120" } })]);
    h.policy.start();
    await h.policy.read();
    expect(h.timers.at(-1)?.ms).toBe(120_000);
    expect(h.policy.view().seconds).toEqual(DEFAULT_POLL_SECONDS);
  });

  it("parses Retry-After as seconds or as a date", () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    expect(retryAfterSeconds(new Headers({ "retry-after": "37" }), now)).toBe(37);
    expect(retryAfterSeconds(new Headers({ "retry-after": "Mon, 07 Dec 2026 12:01:00 GMT" }), now)).toBe(60);
    expect(retryAfterSeconds(new Headers({ "retry-after": "soon" }), now)).toBeUndefined();
    expect(retryAfterSeconds(new Headers(), now)).toBeUndefined();
  });

  it("a 429 elsewhere makes the policy read again after Retry-After, never sooner than 30 s after the last read", async () => {
    const h = harness([json(BODY)]);
    h.policy.start();
    await h.policy.read();
    h.policy.noteLimited(5);
    expect(h.timers.at(-1)?.ms).toBe(30_000);
    h.policy.noteLimited(300);
    expect(h.timers.at(-1)?.ms).toBe(300_000);
  });
});

describe("the day's allowance used up", () => {
  it("refreshes slower until the reset, then returns to the asked pace", async () => {
    const h = harness([json({ ...BODY, remaining: 0 })]);
    h.policy.start();
    await h.policy.read();
    let view = h.policy.view();
    expect(view.slower).toBe(true);
    expect(view.seconds.marketPanel).toBe(900);
    expect(view.seconds.settingsOverview).toBe(1800);
    expect(view.seconds.history).toBe(2400);
    h.now.t = Date.parse("2026-12-08T00:00:01Z");
    view = h.policy.view();
    expect(view.slower).toBe(false);
    expect(view.seconds.marketPanel).toBe(240);
  });

  it("ends the slower pace at the reset by itself and tells the screens", async () => {
    const h = harness([json({ ...BODY, remaining: 0 })]);
    h.policy.start();
    await h.policy.read();
    expect(h.views.at(-1)?.slower).toBe(true);
    const reset = h.timers.find((timer) => timer.ms > 3_600_000);
    expect(reset).toBeDefined();
    h.now.t = Date.parse("2026-12-08T00:00:01Z");
    reset!.run();
    expect(h.views.at(-1)?.slower).toBe(false);
  });

  it("refuses a policy body larger than the cap without reading it all", async () => {
    const big = new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(20_000)); c.enqueue(new Uint8Array(20_000)); c.close(); } }), { status: 200 });
    const h = harness([() => big]);
    h.policy.start();
    await h.policy.read();
    expect(h.policy.view().seconds).toEqual(DEFAULT_POLL_SECONDS);
  });

  it("slows the defaults by four when a daily 429 arrives and the server told nothing", () => {
    const h = harness([]);
    h.policy.noteLimited(3600, true);
    const view = h.policy.view();
    expect(view.slower).toBe(true);
    expect(view.seconds.marketPanel).toBe(80);
    expect(h.views.at(-1)?.slower).toBe(true);
  });

  it("the headers of an answer end or start the slower pace", () => {
    const h = harness([]);
    h.policy.observe(new Headers({ "x-agenc-rpc-daily-remaining": "0" }));
    expect(h.policy.view().slower).toBe(true);
    h.policy.observe(new Headers({ "x-agenc-rpc-daily-remaining": "400" }));
    expect(h.policy.view().slower).toBe(false);
  });

  it("only polls are slowed: the view has no say over what the person starts", () => {
    const h = harness([]);
    h.policy.noteLimited(10, true);
    expect(Object.keys(h.policy.view()).sort()).toEqual(["backgroundPolling", "seconds", "sharedReads", "slower"]);
  });
});

describe("an older server, or no answer: the built-in defaults", () => {
  it.each([
    ["a missing endpoint (404)", () => new Response("Not found", { status: 404 })],
    ["a server error", () => new Response("", { status: 500 })],
    ["text that is not JSON", () => new Response("<html>", { status: 200 })],
    ["JSON of another shape", () => new Response(JSON.stringify({ ok: true }), { status: 200 })],
    ["no network", () => { throw new Error("offline"); }],
  ])("%s", async (_name, answer) => {
    const h = harness([answer]);
    h.policy.start();
    await h.policy.read();
    expect(h.policy.view()).toEqual({ seconds: DEFAULT_POLL_SECONDS, backgroundPolling: true, sharedReads: { enabled: false, baseUrl: null }, slower: false });
    expect(h.views).toEqual([]);
    // It tries again later, with growing waits, and a later good answer is used.
    expect(h.timers.at(-1)?.ms).toBeGreaterThanOrEqual(30_000);
  });

  it("keeps the last good answer when a later read fails", async () => {
    const h = harness([json(BODY), () => new Response("", { status: 404 })]);
    h.policy.start();
    await h.policy.read();
    await h.policy.read();
    expect(h.policy.view().seconds.marketPanel).toBe(240);
  });
});

describe("over real HTTP", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => { if (server) server.close(() => done()); else done(); }));

  async function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
    server = createServer(handler);
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("reads the documented shape", async () => {
    const base = await serve((_request, response) => {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "private, max-age=60" });
      response.end(JSON.stringify(BODY));
    });
    const policy = new ClientPolicy({ url: () => `${base}/api/client-policy?client=desktop-0123456789abcdef`, enabled: () => true });
    await policy.read();
    expect(policy.view().seconds.walletTick).toBe(200);
    policy.stop();
  });

  it("an older server that answers 404 leaves the defaults", async () => {
    const base = await serve((_request, response) => { response.writeHead(404); response.end("no"); });
    const policy = new ClientPolicy({ url: () => `${base}/api/client-policy`, enabled: () => true });
    await policy.read();
    expect(policy.view().seconds).toEqual(DEFAULT_POLL_SECONDS);
    policy.stop();
  });
});

describe("what the wallet is told", () => {
  const view = (over: Partial<PolicyView> = {}): PolicyView => ({
    seconds: { ...DEFAULT_POLL_SECONDS, walletTick: 200, history: 600 }, backgroundPolling: true, slower: false, sharedReads: { enabled: false, baseUrl: null }, ...over,
  });

  it("passes the server's walletTick, history and backgroundPolling, with what the person sees", () => {
    expect(walletPolls(view(), { visible: true, looking: true })).toEqual({
      walletTickSeconds: 200, historySeconds: 600, backgroundPolling: true, visible: true, looking: true,
    });
    expect(walletPolls(view({ backgroundPolling: false }), { visible: false, looking: false })).toMatchObject({ backgroundPolling: false, visible: false, looking: false });
  });

  it("a hidden window is never looking", () => {
    expect(walletPolls(view(), { visible: false, looking: true }).looking).toBe(false);
  });

  it("off AgenC's connection only what the person sees goes on", () => {
    expect(walletPolls(null, { visible: true, looking: false })).toEqual({ visible: true, looking: false });
  });

  it("the slower pace after the day's allowance is used reaches the wallet", () => {
    const policy = new ClientPolicy({ url: () => "https://example.test/p", enabled: () => true, now: () => Date.parse("2026-12-07T12:00:00Z") });
    policy.noteLimited(undefined, true);
    const slower = walletPolls(policy.view(), { visible: true, looking: true });
    expect(slower.walletTickSeconds).toBe(DEFAULT_POLL_SECONDS.walletTick * 4);
    expect(slower.historySeconds).toBe(DEFAULT_POLL_SECONDS.history * 4);
  });
});

describe("shared reads in the policy", () => {
  it("takes the offer and keeps the storefront origin only when it is AgenC's own over https", async () => {
    const h = harness([json({ ...BODY, sharedReads: { version: 1, enabled: true, baseUrl: "https://reads.agenc.tech/x?y=1", events: true } })]);
    h.policy.start();
    await h.policy.read();
    expect(h.policy.view().sharedReads).toEqual({ enabled: true, baseUrl: "https://reads.agenc.tech" });
  });

  it("is off until the server says so, and an older server's answer leaves it off", async () => {
    const h = harness([json(BODY)]);
    expect(h.policy.view().sharedReads).toEqual({ enabled: false, baseUrl: null });
    h.policy.start();
    await h.policy.read();
    expect(h.policy.view().sharedReads).toEqual({ enabled: false, baseUrl: null });
  });

  it("drops a storefront address that is not AgenC's, not https, or carries a login", () => {
    for (const bad of ["https://evil.example.com", "http://marketplace.agenc.tech", "https://u:p@marketplace.agenc.tech", "javascript:alert(1)", "agenc.tech", 5, null]) {
      expect(safeSharedBase(bad)).toBeNull();
    }
    expect(safeSharedBase("https://marketplace.agenc.tech")).toBe("https://marketplace.agenc.tech");
    expect(safeSharedBase("https://agenc.ag/a")).toBe("https://agenc.ag");
  });

  it("ignores a sharedReads field that is not the shape and tells the screens when the offer changes", async () => {
    expect(parseSharedReads("yes")).toBeUndefined();
    expect(parseSharedReads({ enabled: "yes" })).toBeUndefined();
    expect(parseSharedReads({ enabled: false })).toEqual({ enabled: false, baseUrl: null });
    const h = harness([json({ ...BODY, sharedReads: { enabled: true, baseUrl: null } })]);
    h.policy.start();
    await h.policy.read();
    expect(h.views.at(-1)?.sharedReads.enabled).toBe(true);
  });
});
