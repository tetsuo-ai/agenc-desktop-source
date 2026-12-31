/**
 * 0.1.35: the hire form hid who offers a service at the moment of decision. Seen live on 0.1.34, on macOS and Linux:
 *
 *  - As soon as a quote was there, "Reading who offers it…" took the place of the seller's record (paid jobs, work
 *    turned down, disputes lost). The quote reads the service afresh in the wallet, and its own copy of the record is
 *    usually still loading.
 *  - A form opened before the record was read never showed it: an open row holds the list still, so nothing read it.
 *
 * The whole Market panel on a fake clock over the pretend Market (`helpers/market-read-counter.ts`), with the Hire
 * list and the quotes answered as the live wallet answered them.
 */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountCountedMarket, NETWORK, type Counter } from "./helpers/market-read-counter.js";
import { MiniEvent } from "./helpers/mini-dom.js";
import { installDraftDB } from "./helpers/market-draft-db.js";
import type { ServiceView } from "../src/vendor/agenc-wallet/types.js";

const MINUTE = 60_000;
/** `HIRE_READ_MS` in useServices.ts. */
const EVERY = 20_000;
const HAIKU = "HaikuWriter1111111111111111111111111111111";
const TINY = "TinyStory11111111111111111111111111111111";
const HIRE = "#market-place-hire";
const LIST = `${HIRE} .market-services`;
const FORM = `${HIRE} .market-hire-form`;
const READING = "Reading who offers it…";
const WORDS = "A three-line poem about anything you name.";
/** The button names what the hire costs only while its quote is there. */
const QUOTED = /Hire for \$[\d.,]+ in all/;

type Answer = { ok: boolean; result?: Record<string, unknown> };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.resetModules();
  installDraftDB();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const none = { lamports: "0", usdCents: 0 };
/** A service whose record was not read, as the wallet sends one. */
const noRecord = (record: "loading" | "unavailable") => (row: ServiceView): ServiceView =>
  ({ ...row, record, offeredBy: null, rating: null, ratingCount: 0, jobsDone: 0, paid: none, buyers: 0 });
/** Its record and what the provider wrote about it, both still being read. */
const stillLoading = (row: ServiceView): ServiceView =>
  ({ ...noRecord("loading")(row), details: "loading", summary: null, description: null, tags: [], inputs: [], outputs: [], terms: [] });

/** Hire on screen. The list's rows and each quote's copy of the service are changed as the test says. */
async function openHire(start: { rows?: (row: ServiceView) => ServiceView } = {}) {
  const state = {
    list: (rows: ServiceView[]): ServiceView[] => (start.rows ? rows.map(start.rows) : rows),
    /** What a first quote carried on mainnet. */
    quoted: stillLoading,
    failing: false,
    /** How long the list takes to answer. */
    takes: 0,
  };
  const market = await mountCountedMarket("answers", { find: async (_params, answer) => {
    const { list, failing, takes } = state;
    const base = await answer() as Answer;
    if (takes > 0) await new Promise((resolve) => setTimeout(resolve, takes));
    if (failing) return NETWORK;
    const services = list(base.result!.services as ServiceView[]);
    return { ok: true, result: { ...base.result, services, total: services.length } };
  } });
  const agenc = (market.dom.window as unknown as { agenc: { marketCall(method: string, params: unknown): Promise<Answer> } }).agenc;
  const call = agenc.marketCall;
  agenc.marketCall = async (method, params) => {
    const answer = await call(method, params);
    if (method !== "wallet.quoteHire" || !answer.ok) return answer;
    const approval = answer.result!.approval as { service: ServiceView };
    return { ok: true, result: { ...answer.result, approval: { ...approval, service: state.quoted(approval.service) } } };
  };
  await market.go("hire");
  await market.advance(2_000);
  const box = () => market.dom.document.querySelector(".market-hire-form")!.querySelector("textarea")!;
  return {
    market,
    state,
    box,
    /** Say what should be done, and wait for its quote. */
    ask: async (words: string) => {
      await act(async () => { box().value = words; box().dispatchEvent(new MiniEvent("input")); });
      await market.advance(1_000);
      expect(market.textOf(FORM)).toMatch(QUOTED);
    },
  };
}

/** What a person weighs a seller by is in the form, and nothing says it is still being read. */
function expectRecord(market: Counter): void {
  const form = market.textOf(FORM);
  expect(form).not.toContain(READING);
  expect(form).toContain("Who offers it");
  expect(form).toMatch(/Paid jobs, all services\d+ jobs/);
  expect(form).toContain("Turned down");
  expect(form).toContain("Disputes lost");
}

describe("the seller's record in the hire form (0.1.35)", () => {
  it("stays next to the quote, with the description, while the quote's own copy of both is still loading", async () => {
    const { market, ask } = await openHire();
    await market.press("Hire", LIST);
    expectRecord(market);
    const record = market.textOf(`${FORM} .market-provider`);
    await ask("A haiku about the sea");
    expect(market.calls()["wallet.quoteHire"]).toBe(1);
    expectRecord(market);
    expect(market.textOf(`${FORM} .market-provider`)).toBe(record);
    expect(market.textOf(FORM)).toContain(WORDS);
    expect(market.textOf(FORM)).not.toContain("Reading what this service does…");
    await market.unmount();
  }, 60_000);

  it("arrives in a form opened before it was read, and nothing else moves under the form", async () => {
    const { market, state, box, ask } = await openHire({ rows: stillLoading });
    await market.press("Hire", LIST);
    expect(market.textOf(FORM)).toContain(READING);
    await ask("A haiku about the sea");
    // Read by now. The same answer also has another price, a service put on offer and one taken off.
    state.list = ([first, second, ...others]) => [
      { ...second!, listing: TINY, name: "Tiny Story" },
      ...others,
      { ...first!, price: { lamports: "90000000", usdCents: 900 } },
    ];
    market.reset();
    await market.advance(12_000);
    expectRecord(market);
    expect(market.textOf(FORM)).toContain(WORDS);
    expect(market.textOf(LIST)).toContain("$0.20");
    expect(market.textOf(LIST)).toContain("Plain English Summary");
    expect(market.textOf(LIST)).not.toContain("Tiny Story");
    expect(box().value).toBe("A haiku about the sea");
    expect(market.calls()["wallet.quoteHire"] ?? 0).toBe(0);
    // All of it was read: the list holds still until the form closes, then it catches up.
    expect(market.calls()["market.find"]).toBe(1);
    await market.advance(3 * MINUTE);
    expect(market.calls()["market.find"]).toBe(1);
    await market.press("Close", LIST);
    await market.advance(EVERY);
    expect(market.textOf(LIST)).toContain("Tiny Story");
    expect(market.textOf(LIST)).toContain("$9.00");
    await market.unmount();
  }, 60_000);

  it("is asked for again while the reads fail, later each time, with no error over the form", async () => {
    const { market, state } = await openHire({ rows: stillLoading });
    await market.press("Hire", LIST);
    state.failing = true;
    market.reset();
    await market.advance(4 * MINUTE);
    expect(market.textOf(FORM)).toContain(READING);
    expect(market.textOf(HIRE)).not.toContain("could not be reached");
    // 10, 10, 20, 40, 80 s, then every 2 minutes (`rereadMs`).
    expect(market.calls()["market.find"]).toBe(5);
    state.failing = false;
    state.list = (rows) => rows;
    await market.advance(2 * MINUTE);
    expectRecord(market);
    await market.unmount();
  }, 60_000);

  it("stays once a quote brought it, though the next quote and the list have not read it", async () => {
    const { market, state, box, ask } = await openHire({ rows: noRecord("unavailable") });
    await market.press("Hire", LIST);
    expect(market.textOf(FORM)).toContain("Who offers it could not be read right now.");
    state.quoted = (row) => row;
    await ask("A haiku about the sea");
    expectRecord(market);
    // The words change: that quote goes, and the next one is still reading the record.
    state.quoted = stillLoading;
    await act(async () => { box().value = "A haiku about the rain"; box().dispatchEvent(new MiniEvent("input")); });
    expect(market.textOf(FORM)).not.toMatch(QUOTED);
    expectRecord(market);
    await market.advance(1_000);
    expectRecord(market);
    await market.unmount();
  }, 60_000);

  it("keeps the form open if a read started before Hire was pressed returns without that row", async () => {
    const { market, state, box, ask } = await openHire();
    state.takes = 5_000;
    state.list = rows => rows.filter(row => row.listing !== HAIKU);
    market.reset();
    await market.advance(EVERY - 1_000);
    expect(market.calls()["market.find"]).toBe(1);
    await market.press("Hire", LIST);
    const draft = box();
    await ask("A haiku about the sea");
    await market.advance(6_000);
    expect(market.dom.document.querySelector(".market-hire-form")?.querySelector("textarea") === draft).toBe(true);
    expect(draft.value).toBe("A haiku about the sea");
    await market.press("Close", LIST);
    await market.advance(EVERY + state.takes);
    expect(market.textOf(LIST)).not.toContain("Haiku Writer");
    await market.unmount();
  }, 60_000);

  it("is not taken away by a list read that was under way when the row was opened, which still brings its new price", async () => {
    const { market, state } = await openHire();
    state.takes = 5_000;
    state.list = (rows) => rows.map((row) => ({ ...stillLoading(row), price: { lamports: "90000000", usdCents: 900 } }));
    market.reset();
    await market.advance(EVERY - 1_000);
    expect(market.calls()["market.find"]).toBe(1);
    await market.press("Hire", LIST);
    await market.advance(6_000);
    expectRecord(market);
    expect(market.textOf(FORM)).toContain(WORDS);
    expect(market.textOf(`${LIST} .market-service-meta`)).toContain("19 buyers paid $6.20");
    expect(market.textOf(`${LIST} .market-service-price`)).toBe("$9.00");
    await market.unmount();
  }, 60_000);
});
