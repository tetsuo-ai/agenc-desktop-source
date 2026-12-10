/**
 * 0.1.20 D4, seen on mainnet on 2026-11-30 in 0.1.19: with Market open (Hire, then Jobs with one
 * delivered job), the app sent the marketplace's Solana proxy 76 to 112 accepted and 100 to 281 refused requests a
 * minute. The job card said "The payment terms could not be read yet." and never got past it, and Hire said
 * "Offline: The network cannot be reached."
 *
 * The whole Market panel, with the app shell's waiting-cards hook, on a fake clock over a counting stand-in wallet
 * (`helpers/market-read-counter.ts`). Wallet requests a minute, measured on this harness:
 *
 *                                   before (0.1.19)          after
 *   reads succeed                   27 on every place        27 on every place (unchanged)
 *   mainnet's 429 state ("slow"),   51 to 60                 21 to 23 in the first two minutes,
 *     rows and terms still loading                           5.5 to 6 from the eighth minute
 *   every read fails (NETWORK)      15 to 17                 10.5 to 11 in the first two minutes,
 *                                                            2.5 from the eighth minute
 *
 * Before, the payment terms were read again every 5 s (two requests each, 24 a minute, on every place: all three
 * places stay mounted and a delivered job opens by itself), and Hire's rows every 1.5 s while one was loading
 * (24 `market.find` in 36 s, on every place once Hire had been opened, each the heaviest read the wallet makes).
 *
 * 0.1.23: while Hire is on screen its list is also read again every 20 s (`HIRE_READ_MS`), 3 `market.find` a minute,
 * for 10 minutes after the person last used Hire (`HIRE_FOLLOW_MS`), and not while Market is offline; reads that
 * fail or come back loading keep the rules above. On mainnet that read goes to the public catalog, not the wallet,
 * and costs one Solana request a time (agenc-protocol `hire-list-fresh.e2e.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountCountedMarket, type Counter, type MarketPlace } from "./helpers/market-read-counter.js";
import { TERMS_UNREAD } from "../src/renderer/src/components/market/approveBlocked.js";
import { BACKOFF_MAX_MS, backoffMs, READ_GAP_MS, rereadMs } from "../src/renderer/src/components/market/readPace.js";

const MINUTE = 60_000;
/** The most wallet requests a minute any Market place makes while every read fails, over its first two minutes. */
const FAILING_FIRST = 12;
/** ...and once the back-off has reached 2 minutes. */
const FAILING_LATER = 3;
/** The most while reads come back still loading (rows, terms) and the overview offline. */
const SLOW_FIRST = 24;
const SLOW_LATER = 7;
/**
 * With a job event every 2 s while every read fails (an earning agent during the 429 storm): the panel reads no
 * more than without events, and the badge's deliveries read (four requests, paced by itself) adds its own back-off:
 * at most 21 a minute over the first two minutes (measured 20.5) and 5 a minute from the eighth (measured 4.5).
 * 0.1.19 and round 1 made 160.5 and 25.5 in the first two minutes.
 */
const EVENTS_FIRST = 21;
const EVENTS_LATER = 5;
/** The pace while reads succeed: the panel every 20 s, nine requests each. */
const NORMAL = 27;
/** Hire on screen also reads its list every 20 s, for 10 minutes after the person last used it (0.1.23). */
const HIRE_LIST = 3;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.resetModules();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Open Market on a place the way a tester did: Hire first, then Jobs. */
async function openOn(place: MarketPlace, start: "answers" | "slow"): Promise<Counter> {
  const market = await mountCountedMarket(start);
  if (place !== "home") await market.go("hire");
  await market.advance(5_000);
  if (place === "jobs") await market.go("jobs");
  await market.advance(5_000);
  return market;
}

async function perMinute(market: Counter, minutes: number): Promise<number> {
  market.reset();
  await market.advance(minutes * MINUTE);
  return market.total() / minutes;
}

describe("the pace of a repeated read", () => {
  it("backs off 5 s doubling to 2 minutes, and never goes under 10 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 9].map(backoffMs)).toEqual([0, 5_000, 10_000, 20_000, 40_000, 80_000, 120_000, 120_000]);
    expect(rereadMs(0, 1)).toBe(READ_GAP_MS);
    expect(rereadMs(20_000, 0)).toBe(20_000);
    expect(rereadMs(20_000, 9)).toBe(BACKOFF_MAX_MS);
  });
});

describe("Market's wallet requests a minute (0.1.20 D4)", () => {
  for (const place of ["home", "hire", "jobs"] as MarketPlace[]) {
    it(`${place}: reads that succeed keep their pace`, async () => {
      const market = await openOn(place, "answers");
      expect(await perMinute(market, 2)).toBe(NORMAL + (place === "hire" ? HIRE_LIST : 0));
      expect(market.maxInFlight()).toBe(1);
    }, 60_000);

    it(`${place}: every read failing stays under ${FAILING_FIRST} a minute, then ${FAILING_LATER}, and reads normally within one back-off step once reads succeed`, async () => {
      const market = await openOn(place, "slow");
      market.mood("fails");
      expect(await perMinute(market, 2)).toBeLessThanOrEqual(FAILING_FIRST);
      await market.advance(6 * MINUTE);
      expect(await perMinute(market, 2)).toBeLessThanOrEqual(FAILING_LATER);
      expect(market.maxInFlight()).toBe(1);
      market.mood("answers");
      // One back-off step at most (2 minutes), then the normal pace.
      await market.advance(BACKOFF_MAX_MS + 5_000);
      expect(await perMinute(market, 2)).toBe(NORMAL);
    }, 60_000);

    it(`${place}: reads still loading stay under ${SLOW_FIRST} a minute, then ${SLOW_LATER}, and fill in within one back-off step`, async () => {
      const market = await openOn(place, "slow");
      expect(await perMinute(market, 2)).toBeLessThanOrEqual(SLOW_FIRST);
      await market.advance(6 * MINUTE);
      expect(await perMinute(market, 2)).toBeLessThanOrEqual(SLOW_LATER);
      expect(market.maxInFlight()).toBe(1);
      expect(market.text()).toContain(TERMS_UNREAD);
      market.mood("answers");
      await market.advance(BACKOFF_MAX_MS + 5_000);
      // The payment terms were read: the card no longer says they could not be.
      expect(market.text()).not.toContain(TERMS_UNREAD);
      expect(await perMinute(market, 2)).toBe(NORMAL);
    }, 60_000);
  }

  for (const place of ["home", "jobs"] as MarketPlace[]) {
    it(`${place}: a wallet event every 2 s while reads fail stays under ${EVENTS_FIRST} a minute, then ${EVENTS_LATER} (review 30, MAJOR 4)`, async () => {
      const market = await openOn(place, "slow");
      market.mood("fails");
      // An earning agent's job events, every 2 s, for ten minutes.
      const stream = async (ms: number): Promise<void> => {
        for (let left = ms; left > 0; left -= 2_000) {
          await market.emit({ type: "job", jobId: "job_storm" });
          await market.advance(2_000);
        }
      };
      market.reset();
      await stream(2 * MINUTE);
      expect(market.total() / 2).toBeLessThanOrEqual(EVENTS_FIRST);
      // The panel reads no more for the events than its timer does alone (4 reads in these two minutes).
      expect(market.calls().overview).toBeLessThanOrEqual(4);
      await stream(6 * MINUTE);
      market.reset();
      await stream(2 * MINUTE);
      expect(market.total() / 2).toBeLessThanOrEqual(EVENTS_LATER);
      expect(market.calls().overview).toBeLessThanOrEqual(1);
      expect(market.maxInFlight()).toBe(1);
      // Reads succeed again: events are read on the normal pace, within one back-off step.
      market.mood("answers");
      await stream(BACKOFF_MAX_MS + 5_000);
      market.reset();
      await stream(MINUTE);
      expect(market.calls().overview ?? 0).toBeGreaterThanOrEqual(3);
    }, 60_000);
  }

  it("reads that take longer than the pace, with a job event every 2 s, read no more often than the timer alone (review 32, MAJOR 1)", async () => {
    /** Panel reads (one overview each) in ten minutes of 15 s requests, with or without the events. */
    const panelReads = async (events: boolean): Promise<number> => {
      vi.resetModules();
      const market = await openOn("jobs", "answers");
      market.lateFor(15_000);
      market.mood("late");
      market.reset();
      for (let left = 10 * MINUTE; left > 0; left -= 2_000) {
        if (events) await market.emit({ type: "job", jobId: "job_storm" });
        await market.advance(2_000);
      }
      const reads = market.calls().overview ?? 0;
      if (events) {
        // The badge's deliveries read, which job events start (the panel's own reads also ask for the inbox, once
        // each): one at a time, the next at least 20 s after the last one began (0.1.29, with Market on screen).
        // At most 31 in ten minutes; before, it ran back to back (41).
        expect((market.calls()["jobs.inbox"] ?? 0) - reads).toBeLessThanOrEqual(31);
      }
      if (events) {
        // Fast again: events are read on the normal pace within one back-off step.
        market.mood("answers");
        for (let left = BACKOFF_MAX_MS + 60_000; left > 0; left -= 2_000) {
          await market.emit({ type: "job", jobId: "job_storm" });
          await market.advance(2_000);
        }
        market.reset();
        for (let left = MINUTE; left > 0; left -= 2_000) {
          await market.emit({ type: "job", jobId: "job_storm" });
          await market.advance(2_000);
        }
        expect(market.calls().overview ?? 0).toBeGreaterThanOrEqual(3);
      }
      await market.unmount();
      return reads;
    };
    const alone = await panelReads(false);
    const withEvents = await panelReads(true);
    expect(alone).toBeGreaterThan(0);
    expect(withEvents).toBeLessThanOrEqual(alone);
  }, 60_000);

  it("hire: its list is read 3 times a minute while followed, and at the panel's own pace once 10 minutes pass without use (0.1.23)", async () => {
    const market = await openOn("hire", "answers");
    expect(await perMinute(market, 2)).toBe(NORMAL + HIRE_LIST);
    await market.advance(8 * MINUTE);
    expect(await perMinute(market, 2)).toBe(NORMAL);
    expect(market.maxInFlight()).toBe(1);
  }, 60_000);

  it("Hire's rows still loading are asked about only while Hire is on screen", async () => {
    const market = await openOn("hire", "slow");
    await market.go("home");
    market.reset();
    await market.advance(10 * MINUTE);
    expect(market.calls()["market.find"] ?? 0).toBe(0);
    await market.go("hire");
    await market.advance(11_000);
    expect(market.calls()["market.find"]).toBe(1);
  }, 60_000);
});
