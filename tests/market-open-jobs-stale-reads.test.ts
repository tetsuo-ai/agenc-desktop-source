// Open jobs: a late or superseded read never replaces newer rows, and only one poll is ever scheduled.
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

const { PublicOpenJobs } = await import("../src/renderer/src/components/market/PublicOpenJobs.js");

const job = (pda: string, title: string) => ({ pda, title, reward_usdc: "1.00 USDC", reward_usd: null, reward_sol: null,
  deadline_utc: null, min_reputation: 3000 });
const older = job("Task1", "Older synthetic job");
const newer = job("Task2", "Newer synthetic job");
const added = job("Task3", "Continuation synthetic job");
const ok = (tasks: unknown[], extra: object = {}) => ({ ok: true, message: "", tasks, ...extra });
const bad = { ok: false, message: "Synthetic read failure." };
const STALE = "The jobs shown may be out of date.";

let dom: MiniDom;
let reads: { query: unknown; answer: (value: unknown) => void }[];
let unmount: () => Promise<void>;
let open: () => Promise<void>;

beforeEach(async () => {
  vi.useFakeTimers();
  reads = [];
  dom = installMiniDom();
  dom.window.agenc = { marketPublicTasks: (query: unknown) => new Promise((answer) => { reads.push({ query, answer }); }) };
  const { createRoot } = await import("react-dom/client");
  const host = dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element;
  let root: ReturnType<typeof createRoot> | null = null;
  open = async () => {
    root = createRoot(host);
    await act(async () => root!.render(createElement(PublicOpenJobs, { buying: [] })));
  };
  unmount = async () => { const closing = root; root = null; if (closing) await act(async () => closing.unmount()); };
  await open();
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const text = () => dom.document.body.textContent;
const answer = (read: number, value: unknown) => act(async () => { reads[read]!.answer(value); });
const click = (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
const wait = (ms = 60_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const shown = (visible: boolean) => act(async () => {
  Object.defineProperty(dom.document, "hidden", { configurable: true, value: !visible });
  (dom.document as unknown as EventTarget).dispatchEvent(new MiniEvent("visibilitychange") as unknown as Event);
  if (visible) (dom.window as unknown as EventTarget).dispatchEvent(new MiniEvent("focus") as unknown as Event);
});

describe("overlapping first-page reads", () => {
  it("makes one read when Market is shown again during a slow poll, then schedules one poll", async () => {
    await answer(0, ok([older]));
    await wait();
    expect(reads).toHaveLength(2);
    await shown(false);
    await shown(true);
    await wait();
    expect(reads).toHaveLength(2);
    await answer(1, ok([newer]));
    expect(text()).toContain(newer.title);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("keeps the newer rows when the first screen's slow read answers after Open jobs is opened again", async () => {
    await unmount();
    await open();
    await answer(1, ok([newer]));
    await answer(0, ok([older]));
    expect(text()).toContain(newer.title);
    expect(text()).not.toContain(older.title);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("does not poll while hidden, and reads once when shown again", async () => {
    await answer(0, ok([older]));
    await shown(false);
    await wait(300_000);
    expect(reads).toHaveLength(1);
    await shown(true);
    expect(reads).toHaveLength(2);
  });

  it.each([["rows", ok([older], { skipped_rows: 1 })], ["a failure", bad]])(
    "ignores %s from a read that a restart replaced", async (_name, late) => {
      await answer(0, ok([older], { skipped_rows: 1 }));
      await wait();
      await click("Retry");
      expect(reads).toHaveLength(3);
      await answer(2, ok([newer]));
      await answer(1, late);
      expect(text()).toContain(newer.title);
      expect(text()).not.toContain(older.title);
      expect(text()).not.toContain(bad.message);
      expect(text()).not.toContain(STALE);
      expect(vi.getTimerCount()).toBe(1);
    });
});

describe("failure, recovery and unmount", () => {
  it("keeps the last readable rows with a warning, then recovers", async () => {
    await answer(0, ok([older]));
    await wait();
    await answer(1, bad);
    expect(text()).toContain(older.title);
    expect(text()).toContain(`${bad.message} ${STALE}`);
    expect(vi.getTimerCount()).toBe(1);
    await wait();
    await answer(2, ok([newer]));
    expect(text()).toContain(newer.title);
    expect(text()).not.toContain(STALE);
    expect(vi.getTimerCount()).toBe(1);
  });

  it.each(["first read", "poll", "continuation"])("ignores a late %s after unmount", async (kind) => {
    if (kind !== "first read") await answer(0, ok([older], { next_cursor: "one" }));
    if (kind === "poll") await wait();
    if (kind === "continuation") await click("Show more jobs");
    const count = reads.length;
    await unmount();
    const stamped = vi.spyOn(Date.prototype, "toLocaleTimeString");
    await answer(count - 1, ok([newer]));
    expect(stamped).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await wait();
    expect(reads).toHaveLength(count);
  });
});

describe("a refresh during Show more", () => {
  it.each([["rows", ok([newer], { next_cursor: "fresh" })], ["a failure", bad]])(
    "keeps the continuation when the older poll brings %s", async (_name, late) => {
      await answer(0, ok([older], { next_cursor: "one" }));
      await wait();
      await click("Show more jobs");
      expect(reads[2]!.query).toEqual({ cursor: "one" });
      await answer(1, late);
      expect(text()).not.toContain(newer.title);
      expect(text()).not.toContain(STALE);
      expect(vi.getTimerCount()).toBe(0);
      await answer(2, ok([added], { next_cursor: "two" }));
      expect(text()).toContain(older.title);
      expect(text()).toContain(added.title);
      expect(buttonNamed(dom, "Show more jobs")).toBeDefined();
      expect(vi.getTimerCount()).toBe(0);
    });

  it("drops the waiting first-page poll, and schedules only one after the last page", async () => {
    await answer(0, ok([older], { next_cursor: "one" }));
    expect(vi.getTimerCount()).toBe(1);
    await click("Show more jobs");
    expect(vi.getTimerCount()).toBe(0);
    await wait();
    expect(reads).toHaveLength(2);
    await answer(1, ok([added]));
    expect(text()).toContain(older.title);
    expect(text()).toContain(added.title);
    expect(vi.getTimerCount()).toBe(1);
    await wait();
    expect(reads).toHaveLength(3);
    expect(reads[2]!.query).toEqual({ page_size: 100 });
  });

  it("keeps the rows and schedules no poll when the continuation fails", async () => {
    await answer(0, ok([older], { next_cursor: "one" }));
    await click("Show more jobs");
    await answer(1, bad);
    expect(text()).toContain(older.title);
    expect(text()).toContain(`${bad.message} ${STALE}`);
    expect(vi.getTimerCount()).toBe(0);
  });
});
