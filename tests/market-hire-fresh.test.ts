/**
 * 0.1.23: a service put on offer, taken off or put back on offer on one computer showed its old state on another
 * computer's Hire list for minutes (seen 7 minutes and more in the 0.1.22 tests), while a chat's search found it at
 * once. The open list was read once: only a search, a filter or leaving Market read it again. Now, while Hire is on
 * screen, it is read again every 20 s where it stands, at once when Hire is opened again, never while a row is open
 * and never more than 10 minutes after the person last used it; when it cannot be kept current it says how old it is,
 * with Refresh.
 *
 * The whole Market panel on a fake clock over the pretend Market (`helpers/market-read-counter.ts`), with the Hire
 * list's answers changed under it as another computer would change the marketplace.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountCountedMarket, NETWORK, type Counter } from "./helpers/market-read-counter.js";
import type { ServiceView } from "../src/vendor/agenc-wallet/types.js";

const MINUTE = 60_000;
/** `HIRE_READ_MS` and `HIRE_FOLLOW_MS` in useServices.ts. */
const EVERY = 20_000;
const FOLLOW = 10 * MINUTE;
const HAIKU = "HaikuWriter1111111111111111111111111111111";
const TINY = "TinyStory11111111111111111111111111111111";
const LIST = "#market-place-hire .market-services";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.resetModules();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** The marketplace as other computers change it: services put on offer on top of the pretend Market's, some taken off. */
function marketplace() {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  let failing = false;
  let unchecked = false;
  return {
    offer: (listing: string, name: string) => { added.set(listing, name); removed.delete(listing); },
    takeOff: (listing: string) => { removed.add(listing); added.delete(listing); },
    fail: (next: boolean) => { failing = next; },
    uncheck: (next: boolean) => { unchecked = next; },
    find: async (_params: Record<string, unknown>, answer: () => Promise<unknown>): Promise<unknown> => {
      if (failing) return NETWORK;
      const base = await answer() as { ok: boolean; result?: { services: ServiceView[] } };
      if (!base.ok || !base.result) return base;
      const template = base.result.services[0]!;
      const services = [
        ...base.result.services.filter((row) => !removed.has(row.listing)),
        ...[...added].map(([listing, name]): ServiceView => ({ ...template, listing, name })),
      ];
      return { ok: true, result: { ...base.result, services, total: services.length, ...(unchecked ? { unchecked: true } : {}) } };
    },
  };
}

async function openHire(place = marketplace()): Promise<{ market: Counter; place: ReturnType<typeof marketplace> }> {
  const market = await mountCountedMarket("answers", { find: place.find });
  await market.go("hire");
  await market.advance(2_000);
  return { market, place };
}

describe("an open Hire list keeps up with the marketplace (0.1.23)", () => {
  it("shows a service put on offer elsewhere, and drops one taken off, within 20 s, where the rows stand", async () => {
    const { market, place } = await openHire();
    expect(market.textOf(LIST)).toContain("Haiku Writer");
    expect(market.textOf(LIST)).not.toContain("Tiny Story");
    place.offer(TINY, "Tiny Story");
    place.takeOff(HAIKU);
    await market.advance(EVERY);
    expect(market.textOf(LIST)).toContain("Tiny Story");
    expect(market.textOf(LIST)).not.toContain("Haiku Writer");
    // Put back on offer: back at the next read.
    place.offer(HAIKU, "Haiku Writer");
    await market.advance(EVERY);
    expect(market.textOf(LIST)).toContain("Haiku Writer");
  }, 60_000);

  it("reads the list again as soon as Hire is opened again, once its last read is 10 s old", async () => {
    const { market, place } = await openHire();
    await market.go("jobs");
    place.offer(TINY, "Tiny Story");
    await market.advance(MINUTE);
    market.reset();
    await market.go("hire");
    await market.advance(1_000);
    expect(market.calls()["market.find"]).toBe(1);
    expect(market.textOf(LIST)).toContain("Tiny Story");
  }, 60_000);

  it("reads nothing about Hire while another place is on screen, or while the window is away", async () => {
    const { market } = await openHire();
    await market.go("home");
    market.reset();
    await market.advance(5 * MINUTE);
    expect(market.calls()["market.find"] ?? 0).toBe(0);
    await market.go("hire");
    await market.setVisible(false);
    await market.advance(1_000);
    market.reset();
    await market.advance(5 * MINUTE);
    expect(market.calls()["market.find"] ?? 0).toBe(0);
    // Back on screen: read at once, then every 20 s.
    await market.setVisible(true);
    await market.advance(1_000);
    expect(market.calls()["market.find"]).toBe(1);
    await market.advance(EVERY);
    expect(market.calls()["market.find"]).toBe(2);
  }, 60_000);

  it("never reads the list again under an open row, and reads it once the row closes", async () => {
    const { market, place } = await openHire();
    await market.press("Hire", LIST);
    market.reset();
    place.takeOff(HAIKU);
    await market.advance(3 * MINUTE);
    expect(market.calls()["market.find"] ?? 0).toBe(0);
    await market.press("Close", LIST);
    await market.advance(1_000);
    expect(market.calls()["market.find"]).toBe(1);
    expect(market.textOf(LIST)).not.toContain("Haiku Writer");
  }, 60_000);

  it("stops 10 minutes after the person last used Hire, then says how old the list is, and Refresh reads it", async () => {
    const { market, place } = await openHire();
    // Used a little before the ten minutes are up: it goes on for ten minutes from then.
    await market.advance(FOLLOW - MINUTE);
    await market.typeInHire();
    market.reset();
    await market.advance(FOLLOW - EVERY);
    expect(market.calls()["market.find"]).toBe((FOLLOW - EVERY) / EVERY);
    // Nobody looked at it for ten minutes: nothing more is read by itself.
    await market.advance(2 * EVERY);
    market.reset();
    await market.advance(10 * MINUTE);
    expect(market.calls()["market.find"] ?? 0).toBe(0);
    expect(market.textOf("#market-place-hire")).toMatch(/Updated 1\d minutes ago\. Refresh/);
    place.offer(TINY, "Tiny Story");
    await market.press("Refresh", "#market-place-hire");
    await market.advance(1_000);
    expect(market.calls()["market.find"]).toBe(1);
    expect(market.textOf(LIST)).toContain("Tiny Story");
    expect(market.textOf("#market-place-hire")).not.toContain("Updated");
  }, 60_000);

  it("keeps the list when a read it makes by itself fails, says nothing alarming, and says how old the list is", async () => {
    const { market, place } = await openHire();
    place.fail(true);
    await market.advance(2 * MINUTE);
    const hire = market.textOf("#market-place-hire");
    expect(market.textOf(LIST)).toContain("Haiku Writer");
    expect(hire).not.toContain("could not be reached");
    expect(hire).toMatch(/Updated (a minute|2 minutes) ago\. Refresh/);
    // It waits longer each time: 20 s, 20 s, 20 s, 40 s, 80 s, then 2 minutes (`rereadMs`).
    market.reset();
    await market.advance(6 * MINUTE);
    expect(market.calls()["market.find"]).toBeLessThanOrEqual(4);
    // Reads come back: the next one takes the list in, and the line goes.
    place.fail(false);
    await market.advance(2 * MINUTE + 5_000);
    expect(market.textOf("#market-place-hire")).not.toContain("Updated");
  }, 60_000);

  it("does not call a list fresh when its services could not be checked against the chain", async () => {
    const { market, place } = await openHire();
    place.uncheck(true);
    await market.advance(2 * MINUTE);
    expect(market.textOf("#market-place-hire")).toMatch(/Updated 2 minutes ago\. Refresh/);
    place.uncheck(false);
    await market.advance(EVERY + 1_000);
    expect(market.textOf("#market-place-hire")).not.toContain("Updated");
  }, 60_000);

  it("reads nothing by itself while Market is offline", async () => {
    const { market } = await openHire();
    market.mood("fails");
    // The panel's own read finds Market offline within its 20 s.
    await market.advance(25_000);
    market.reset();
    await market.advance(5 * MINUTE);
    expect(market.calls()["market.find"] ?? 0).toBe(0);
  }, 60_000);
});
