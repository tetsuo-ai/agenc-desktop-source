import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountCountedMarket, type Counter } from "./helpers/market-read-counter.js";
import { MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const HIRE = "#market-place-hire";
const NONE = "zzz-no-such-words";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.resetModules();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Hire over the pretend Market. `NONE` as words, or as a tag, matches nothing. */
async function openHire(bare = false) {
  const asked: Record<string, unknown>[] = [];
  const market = await mountCountedMarket("answers", {
    find: async (params, answer) => {
      asked.push(params);
      const base = await answer() as { ok: boolean; result: Record<string, unknown> };
      return bare || params.query === NONE || params.tag === NONE
        ? { ...base, result: { ...base.result, services: [], total: 0 } }
        : base;
    },
  });
  await market.go("hire");
  await market.advance(2_000);
  return { market, asked };
}

const hire = (market: Counter) => market.dom.document.querySelector(`[id="${HIRE.slice(1)}"]`)!;
const searchBox = (market: Counter) => hire(market).querySelector('input[aria-label="Search what is on offer"]')!;
const button = (market: Counter, label: string) =>
  hire(market).querySelectorAll("button").find(node => node.textContent.trim() === label);
const emptyActions = (market: Counter) =>
  hire(market).querySelector("div.market-empty")?.querySelectorAll("button").map(node => node.textContent) ?? [];
const openRows = (market: Counter) => hire(market).querySelectorAll("li.market-service.open").length;

async function fill(market: Counter, input: MiniElement, value: string) {
  await act(async () => { input.value = value; input.dispatchEvent(new MiniEvent("input")); });
  await market.advance(1_000);
}
async function filterByTag(market: Counter, tag: string) {
  await market.press("Filters", HIRE);
  const input = hire(market).querySelectorAll("label").find(node => node.textContent === "Tag")!.querySelector("input")!;
  // A browser reports "text" for an input without a type; React reads it before it listens for typing.
  Object.assign(input, { type: "text" });
  await act(async () => { input.value = tag; input.dispatchEvent(new MiniEvent("input")); });
  const form = hire(market).querySelector('form[aria-label="Service filters"]')!;
  await act(async () => { form.dispatchEvent(new MiniEvent("submit")); });
  await market.advance(1_000);
}
async function click(market: Counter, label: string) {
  const node = button(market, label)!;
  await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  await market.advance(1_000);
}

describe("clearing a service search that found nothing", () => {
  it("removes the words only, keeps the filters and returns focus to the search field", async () => {
    const { market, asked } = await openHire();
    await filterByTag(market, "short-form");
    await fill(market, searchBox(market), NONE);
    expect(emptyActions(market)).toEqual(["Show everything", "Clear search", "Post a request"]);
    const clear = button(market, "Clear search")!;
    expect(clear.getAttribute("type")).toBe("button");
    clear.focus();
    asked.length = 0;
    market.reset();
    await click(market, "Clear search");
    expect(searchBox(market).value).toBe("");
    expect(market.dom.document.activeElement).toBe(searchBox(market));
    expect(button(market, "Filters (1)")).toBeDefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.tag).toBe("short-form");
    expect(asked[0]!.query).toBeUndefined();
    // One list read and nothing else: no request is made, the request form stays shut and no hire opens.
    expect(market.calls()).toEqual({ "market.find": 1 });
    expect(hire(market).querySelectorAll("textarea")).toHaveLength(0);
    expect(openRows(market)).toBe(0);
    // The list that comes back is still narrowed by the tag.
    expect(hire(market).querySelectorAll("li.market-service")).toHaveLength(2);
  }, 60_000);

  it("does not reopen a hire form that the words had filtered out", async () => {
    const { market } = await openHire();
    await filterByTag(market, "short-form");
    await market.press("Hire", `${HIRE} ul`);
    expect(openRows(market)).toBe(1);
    await fill(market, searchBox(market), NONE);
    await click(market, "Clear search");
    expect(hire(market).querySelectorAll("li.market-service")).toHaveLength(2);
    expect(openRows(market)).toBe(0);
  }, 60_000);

  it("keeps Show everything as the full reset", async () => {
    const { market, asked } = await openHire();
    await filterByTag(market, "short-form");
    await fill(market, searchBox(market), NONE);
    asked.length = 0;
    await click(market, "Show everything");
    expect(searchBox(market).value).toBe("");
    expect(button(market, "Filters")).toBeDefined();
    expect(asked.at(-1)!.tag).toBeUndefined();
    expect(asked.at(-1)!.query).toBeUndefined();
  }, 60_000);

  it("is not offered with filters alone", async () => {
    const { market } = await openHire();
    await filterByTag(market, NONE);
    expect(market.textOf(HIRE)).toContain("No services match these filters.");
    expect(emptyActions(market)).toEqual(["Show everything"]);
  }, 60_000);

  it("offers no action with no words and no filters", async () => {
    const { market } = await openHire(true);
    expect(market.textOf(HIRE)).toContain("Nothing is on offer right now.");
    expect(emptyActions(market)).toEqual([]);
    expect(button(market, "Clear search")).toBeUndefined();
  }, 60_000);

  it("is not offered with words and no filters", async () => {
    const { market } = await openHire();
    await fill(market, searchBox(market), NONE);
    expect(emptyActions(market)).toEqual(["Show everything", "Post a request"]);
  }, 60_000);
});
