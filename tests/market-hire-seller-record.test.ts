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
/** The rows of the record stand there from the start, with a shimmer where the values will be. */
const isReading = (market: Counter): boolean =>
  !!market.dom.document.querySelector(".market-hire-form")?.querySelector(`[aria-label="${READING}"]`);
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
  expect(isReading(market)).toBe(false);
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
    expect(isReading(market)).toBe(true);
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
    expect(isReading(market)).toBe(true);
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

it("fills each seller from the local snapshot within three seconds without moving rows or changing prices", async () => {
  let ready = 0, checks = 0, searches = 0;
  const market = await mountCountedMarket("answers", { find: async (params, answer) => {
    const base = (await answer() as Answer).result!;
    const rows = base.services as ServiceView[];
    const local = params.recordCursor === "reading";
    if (local) checks++;
    else searches++;
    const services = rows.map((row, i) => i >= ready ? noRecord("loading")(row) :
      { ...row, rating: 4.1 + i * 0.1, ratingCount: 2, price: local ? { lamports: "90000000", usdCents: 900 } : row.price });
    return { ok: true, result: { ...base, recordCursor: "reading", services: local ? services.reverse() : services } };
  } });
  try {
    await market.go("hire");
    await market.advance(1000);
    const before = searches;
    ready = 1;
    await market.advance(2900);
    expect(market.textOf(LIST)).toContain("4.1 from 2 ratings");
    expect(market.textOf(LIST)).not.toContain("4.2 from 2 ratings");
    expect(market.textOf(LIST)).toContain("$0.20");
    expect(market.textOf(LIST)).not.toContain("$9.00");
    await market.setVisible(false);
    const stopped = checks;
    expect(searches).toBe(before);
    await market.advance(5000);
    expect(checks).toBe(stopped);
    ready = 100;
    await market.setVisible(true);
    await market.advance(2900);
    expect(market.textOf(LIST)).toMatch(/4\.1 from 2 ratings.*4\.2 from 2 ratings/);
    const done = checks;
    await market.advance(4000);
    expect(checks).toBe(done);
    // Showing the window again makes the ordinary full read due at ten seconds.
    expect(searches).toBe(before + 1);
  } finally { await market.unmount(); }
}, 60_000);

it("updates a record kept on screen when the next search is still reading it", async () => {
  let refreshing = false;
  const market = await mountCountedMarket("answers", { find: async (params, answer) => {
    const base = (await answer() as Answer).result!;
    const rows = base.services as ServiceView[];
    const services = !refreshing ? rows : params.recordCursor
      ? rows.map(row => ({ ...row, rating: 3.2, ratingCount: 123 })) : rows.map(noRecord("loading"));
    return { ok: true, result: { ...base, recordCursor: "snapshot", services } };
  } });
  try {
    await market.go("hire");
    await market.advance(1000);
    refreshing = true;
    await market.advance(EVERY);
    expect(market.textOf(LIST)).toContain("19 buyers paid $6.20");
    await market.advance(2900);
    expect(market.textOf(LIST)).toContain("3.2 from 123 ratings");
  } finally { await market.unmount(); }
}, 60_000);

it("keeps checking local records while a full search is slow", async () => {
  let slow = false, inFlight = false, ready = false;
  const market = await mountCountedMarket("answers", { find: async (params, answer) => {
    const base = (await answer() as Answer).result!;
    const rows = base.services as ServiceView[];
    const services = ready ? rows : rows.map(noRecord("loading"));
    if (slow && !params.recordCursor) {
      inFlight = true;
      await new Promise(resolve => setTimeout(resolve, 8000));
      inFlight = false;
    }
    return { ok: true, result: { ...base, recordCursor: "snapshot", services } };
  } });
  try {
    await market.go("hire");
    await market.advance(1000);
    slow = true;
    await market.advance(10000);
    expect(inFlight).toBe(true);
    ready = true;
    await market.advance(2900);
    expect(market.textOf(LIST)).toContain("19 buyers paid $6.20");
    expect(inFlight).toBe(true);
    await market.advance(6000);
    expect(market.textOf(LIST)).toContain("19 buyers paid $6.20");
  } finally { await market.unmount(); }
}, 60_000);

it("shows one online status per seller before and after Hire opens", async () => {
  const { market } = await openHire({ rows: row => ({ ...row, lastReport: Date.now() }) });
  const first = () => market.dom.document.querySelector(".market-service")!.textContent.match(/Online now/g);
  expect(first()).toHaveLength(1);
  await market.press("Hire", LIST);
  expect(first()).toHaveLength(1);
  await market.unmount();
});

it("distinguishes a new service from its seller's paid jobs", async () => {
  const { market } = await openHire({ rows: row => ({
    ...row, rating: null, ratingCount: 0, jobsDone: 0, buyers: 0, paid: none,
    offeredBy: { ...row.offeredBy!, jobsDone: 48 },
  }) });
  try {
    expect(market.textOf(`${LIST} .market-service-meta`)).toContain("New service, 48 paid jobs by this seller");
    expect(market.textOf(LIST)).not.toContain("No paid jobs yet");
  } finally { await market.unmount(); }
});

it("checks only the open seller, replacing a ready record without moving the form or its quote", async () => {
  let proved = false;
  const opened: unknown[] = [];
  const market = await mountCountedMarket("answers", { find: async (params, answer) => {
    const base = (await answer() as Answer).result!;
    const rows = base.services as ServiceView[];
    if (params.proveListing) opened.push(params.proveListing);
    const services = rows.map(row => row.listing !== HAIKU ? row : {
      ...row, offeredBy: { ...row.offeredBy!, jobsDone: proved ? 47 : 48 },
      ...(proved && { price: { lamports: "90000000", usdCents: 900 }, buyers: 17 }),
    });
    return { ok: true, result: { ...base, recordCursor: "sales", proving: !proved, services: proved ? services.reverse() : services } };
  } });
  try {
    await market.go("hire");
    await market.advance(3000);
    expect(opened).toEqual([]);
    await market.press("Hire", LIST);
    const form = market.dom.document.querySelector(".market-hire-form")!;
    const box = form.querySelector("textarea")!;
    await act(async () => { box.value = "Write about the sea"; box.dispatchEvent(new MiniEvent("input")); });
    await market.advance(2500);
    expect(market.textOf(FORM)).toContain("48 jobs");
    expect(market.textOf(FORM)).toMatch(QUOTED);
    expect(opened).toContain(HAIKU);
    market.reset();
    proved = true;
    await market.advance(3000);
    expect(market.textOf(FORM)).toContain("47 jobs");
    expect(market.textOf(LIST)).toMatch(/Haiku Writer.*31 paid jobs.*17 buyers paid.*Plain English SummaryWriting/s);
    expect(market.textOf(`${LIST} .market-service-meta`)).not.toContain("47 paid jobs");
    expect(market.textOf(LIST)).not.toContain("$9.00");
    expect(market.dom.document.querySelector(".market-hire-form")).toBe(form);
    expect(form.querySelector("textarea")).toBe(box);
    expect(box.value).toBe("Write about the sea");
    expect(market.calls()["wallet.quoteHire"] ?? 0).toBe(0);
    const done = opened.length;
    await market.advance(8000);
    expect(opened).toEqual(Array(done).fill(HAIKU));
  } finally { await market.unmount(); }
});

it("keeps finished jobs separate from payments through a hire quote", async () => {
  const { market, ask } = await openHire({ rows: row => ({ ...noRecord("unavailable")(row), sellerFinished: 7 }) });
  try {
    expect(market.textOf(LIST)).toContain("7 jobs finished by this seller");
    expect(market.textOf(LIST)).not.toContain("paid jobs");
    await market.press("Hire", LIST);
    await ask("Write a haiku about ice.");
    expect(market.textOf(FORM)).toContain("7 jobs finished by this seller");
    expect(market.textOf(FORM)).not.toContain("none yet");
  } finally { await market.unmount(); }
});

it("stops asking for missing payments while an open seller's finished count sits idle", async () => {
  const { market } = await openHire({ rows: row => ({ ...noRecord("unavailable")(row), sellerFinished: 1 }) });
  try {
    await market.press("Hire", LIST);
    await market.advance(10 * MINUTE);
    market.reset();
    await market.advance(5 * MINUTE);
    expect(market.calls()["market.find"] ?? 0).toBe(0);
    expect(market.textOf(FORM)).toContain("1 job finished by this seller");
  } finally { await market.unmount(); }
});

it("shows a verified service payment and the seller's wider completion count separately", async () => {
  const { market } = await openHire({ rows: row => ({
    ...row, jobsDone: 1, buyers: 1, sellerFinished: 6, offeredBy: { ...row.offeredBy!, jobsDone: 1 },
  }) });
  try {
    expect(market.textOf(LIST)).toContain("1 paid job");
    await market.press("Hire", LIST);
    expect(market.textOf(FORM)).toContain("6 jobs finished by this seller");
    expect(market.textOf(FORM)).not.toContain("Paid jobs, all services");
  } finally { await market.unmount(); }
});

it("replaces an old zero when a later read knows the seller finished jobs", async () => {
  const { market, state } = await openHire({ rows: row => ({
    ...row, rating: null, ratingCount: 0, jobsDone: 0, buyers: 0, paid: none,
    offeredBy: { ...row.offeredBy!, jobsDone: 0 },
  }) });
  try {
    expect(market.textOf(LIST)).toContain("No paid jobs yet");
    state.list = rows => rows.map(row => ({ ...noRecord("unavailable")(row), sellerFinished: 3 }));
    await market.advance(EVERY);
    expect(market.textOf(LIST)).toContain("3 jobs finished by this seller");
    expect(market.textOf(LIST)).not.toContain("No paid jobs yet");
  } finally { await market.unmount(); }
});
