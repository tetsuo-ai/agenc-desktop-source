/**
 * Market and Plugins made ready before they are clicked (warmStart.ts,
 * marketWarm.ts): the order of the steps, what each start may do, and what
 * happens offline or when Market cannot start.
 */
import { describe, expect, it, vi } from "vitest";

import type { MarketHostState } from "../src/shared/market.js";
import { marketWarmStep, warmMarketHost } from "../src/main/market/marketWarm.js";
import { waitForMarketReady, warmStart, type WarmStartDeps } from "../src/renderer/src/warmStart.js";

const host = (patch: Partial<MarketHostState> = {}): MarketHostState => ({
  status: "off", network: "mainnet", message: null, practiceAvailable: true, agentId: null, ...patch,
});

function deps(patch: Partial<WarmStartDeps> = {}, start: MarketHostState = host({ status: "starting", network: "sandbox" })) {
  const order: string[] = [];
  const step = (name: string, value: unknown = true) => async (...args: unknown[]) => {
    order.push(args.length > 0 && typeof args[0] === "string" ? `${name}:${args[0]}` : name);
    return value;
  };
  const value: WarmStartDeps = {
    painted: step("painted") as () => Promise<void>,
    idle: step("idle") as () => Promise<void>,
    online: () => true,
    startMarket: step("startMarket", start) as () => Promise<MarketHostState>,
    marketReady: async (state) => { order.push("marketReady"); return { ...state, status: "ready" }; },
    warmPlugins: step("plugins") as () => Promise<boolean>,
    warmHire: step("hire") as WarmStartDeps["warmHire"],
    warmPanel: async (state) => { order.push(`panel:${state.status}`); return true; },
    ...patch,
  };
  return { order, deps: value };
}

describe("the warm-up's order", () => {
  it("waits for the first paint and an idle moment before anything, then goes one step at a time", async () => {
    const { order, deps: d } = deps();
    const done = await warmStart(d);
    expect(order).toEqual([
      "painted", "idle", "startMarket", "idle", "plugins", "marketReady", "idle", "panel:ready", "idle", "hire:sandbox",
    ]);
    expect(done).toEqual(["market-host", "plugins", "market-panel", "hire"]);
  });

  it("with real money reads Hire's public page before Market is ready, and not again after", async () => {
    const { order, deps: d } = deps({}, host({ status: "ready", network: "mainnet" }));
    const done = await warmStart(d);
    expect(order).toEqual(["painted", "idle", "startMarket", "idle", "plugins", "idle", "hire:mainnet", "marketReady", "idle", "panel:ready"]);
    expect(done).toEqual(["market-host", "plugins", "hire", "market-panel"]);
  });

  it("a first launch with no wallet yet starts nothing and still readies Plugins and Hire", async () => {
    const { order, deps: d } = deps({}, host({ status: "off", network: "mainnet" }));
    const done = await warmStart(d);
    expect(order).not.toContain("marketReady");
    expect(order.some((entry) => entry.startsWith("panel"))).toBe(false);
    expect(done).toEqual(["market-host", "plugins", "hire"]);
  });

  it("offline does nothing at all", async () => {
    const { order, deps: d } = deps({ online: () => false });
    expect(await warmStart(d)).toEqual(["offline"]);
    expect(order).toEqual(["painted", "idle"]);
  });

  it("a Market that cannot start or is not here is left to the panel", async () => {
    for (const status of ["error", "unavailable"] as const) {
      const { order, deps: d } = deps({}, host({ status, network: "sandbox" }));
      expect(await warmStart(d)).toEqual(["market-host", "plugins"]);
      expect(order).not.toContain("marketReady");
    }
  });

  it("a Market that never gets ready is left to the panel, and nothing that fails throws", async () => {
    const { deps: d } = deps({
      marketReady: async () => null,
      warmPlugins: async () => { throw new Error("Core is not ready"); },
    });
    expect(await warmStart(d)).toEqual(["market-host", "market-not-ready"]);
    const { deps: broken } = deps({ startMarket: async () => { throw new Error("no bridge"); } });
    expect(await warmStart(broken)).toEqual(["plugins"]);
  });

  it("going offline while Market starts reads nothing from it", async () => {
    let online = true;
    const { order, deps: d } = deps({ online: () => online, marketReady: async (state) => { online = false; return { ...state, status: "ready" }; } });
    expect(await warmStart(d)).toEqual(["market-host", "plugins", "market-not-ready"]);
    expect(order.some((entry) => entry.startsWith("panel"))).toBe(false);
  });
});

describe("waiting for Market to be ready", () => {
  it("answers at once when it is, and on the state event that says so", async () => {
    expect(await waitForMarketReady(host({ status: "ready" }), () => () => {})).toMatchObject({ status: "ready" });
    let send: (state: MarketHostState) => void = () => {};
    const off = vi.fn();
    const waiting = waitForMarketReady(host({ status: "starting" }), (listener) => { send = listener; return off; });
    send(host({ status: "starting" }));
    send(host({ status: "ready", agentId: "agent_1" }));
    expect(await waiting).toMatchObject({ status: "ready", agentId: "agent_1" });
    expect(off).toHaveBeenCalled();
  });

  it("gives up on an error, a switch of money, or after its time", async () => {
    let send: (state: MarketHostState) => void = () => {};
    const failed = waitForMarketReady(host({ status: "starting" }), (listener) => { send = listener; return () => {}; });
    send(host({ status: "error", message: "Market stopped unexpectedly." }));
    expect(await failed).toBeNull();
    const switched = waitForMarketReady(host({ status: "starting" }), (listener) => { send = listener; return () => {}; });
    send(host({ status: "ready", network: "sandbox" }));
    expect(await switched).toBeNull();
    expect(await waitForMarketReady(host({ status: "starting" }), () => () => {}, 10)).toBeNull();
  });
});

describe("what warming may start", () => {
  it("starts real money only when its wallet already exists here", () => {
    expect(marketWarmStep({ state: host(), secretExists: false })).toBe("no-wallet");
    expect(marketWarmStep({ state: host(), secretExists: true })).toBe("start");
  });

  it("starts practice money only where this build can run it", () => {
    expect(marketWarmStep({ state: host({ network: "sandbox" }), secretExists: false })).toBe("start");
    expect(marketWarmStep({ state: host({ network: "sandbox", practiceAvailable: false }), secretExists: true })).toBe("no-practice");
  });

  it("leaves a running, starting, failed or missing Market as it is", () => {
    expect(marketWarmStep({ state: host({ status: "ready" }), secretExists: true })).toBe("already");
    expect(marketWarmStep({ state: host({ status: "starting" }), secretExists: true })).toBe("already");
    expect(marketWarmStep({ state: host({ status: "error" }), secretExists: true })).toBe("not-here");
    expect(marketWarmStep({ state: host({ status: "unavailable" }), secretExists: true })).toBe("not-here");
  });

  it("calls the host's start only for a start, and never fails on a secret it cannot read", () => {
    const ensureStarted = vi.fn(async () => {});
    expect(warmMarketHost({ state: host(), ensureStarted }, () => false).step).toBe("no-wallet");
    expect(warmMarketHost({ state: host(), ensureStarted }, () => { throw new Error("unreadable"); }).step).toBe("no-wallet");
    expect(ensureStarted).not.toHaveBeenCalled();
    expect(warmMarketHost({ state: host(), ensureStarted }, () => true).step).toBe("start");
    expect(ensureStarted).toHaveBeenCalledTimes(1);
  });
});
