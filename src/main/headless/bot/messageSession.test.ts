import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPaths } from "./paths.js";
import { MessageSession } from "./messageSession.js";

const homes: string[] = [];
function folder() {
  const home = mkdtempSync(join(tmpdir(), "bot-session-"));
  homes.push(home);
  return botPaths(home);
}
afterEach(() => {
  vi.useRealTimers();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it("keeps an active routine restricted until its last response and across a restart", () => {
  vi.useFakeTimers();
  const paths = folder(), original = new MessageSession(paths);
  const end = original.routine();
  vi.advanceTimersByTime(60000);
  expect(original.running("c")).toBe(true);
  end();
  const next = new MessageSession(paths);
  vi.advanceTimersByTime(19999);
  expect(next.running("c")).toBe(true);
  vi.advanceTimersByTime(1);
  expect(next.running("c")).toBe(false);
  vi.setSystemTime(Date.now() - 30000);
  expect(next.running("c")).toBe(true);
});

it("also respects a longer routine in the background's event log", () => {
  const paths = folder(), session = new MessageSession(paths);
  mkdirSync(join(paths.home, "state"));
  const key = "routine_goes:one:" + (Math.ceil(Date.now() / 60000) + 1);
  writeFileSync(paths.events, JSON.stringify({ key, type: "run", what: "routine_goes" }) + "\n", { mode: 0o600 });
  expect(session.running("one")).toBe(true);
  expect(session.running("two")).toBe(true);
});

it("applies the persisted run to the whole bot home within its work window", () => {
  vi.useFakeTimers();
  const now = 30_000_000;
  vi.setSystemTime(now);
  const paths = folder();
  const end = new MessageSession(paths).routine();
  end();
  mkdirSync(join(paths.home, "state"));
  const events = (minutes: number) => JSON.stringify({
    key: "routine_goes:first:" + (now / 60_000 + minutes), type: "run", what: "routine_goes",
  }) + "\n";
  writeFileSync(paths.events, events(5) + events(90), { mode: 0o600 });
  vi.advanceTimersByTime(21_000);
  const next = new MessageSession(paths);
  expect(next.running("second")).toBe(true);
  expect(new MessageSession(folder()).running("second")).toBe(false);
  vi.setSystemTime(now + 5 * 60_000);
  expect(next.running("second")).toBe(false);
  expect(next.running("first")).toBe(false);
});

it.each(["stop", "block"])("%s cancels a held wait without canceling a second conversation", action => {
  const calls = new MessageSession(folder()), signal = new AbortController().signal;
  const first = calls.begin("one", "wait", signal)!;
  const second = calls.begin("two", "wait", signal)!;
  expect(calls.begin("one", "allow", signal)).toBeUndefined();
  const stop = calls.begin("one", action, signal)!;
  expect(first.signal.aborted).toBe(true);
  expect(second.signal.aborted).toBe(false);
  first.end();
  expect(calls.begin("one", "allow", signal)).toBeUndefined();
  stop.end();
  second.end();
  expect(calls.begin("one", "read", signal)).toBeDefined();
});

it.each(["stop", "block"])("%s only interrupts the named wait, including inferred contacts", action => {
  const calls = new MessageSession(folder()), signal = new AbortController().signal;
  for (const explicit of [true, false]) {
    const wait = calls.begin("one", "wait", signal, explicit ? "@John" : undefined)!;
    if (!explicit) wait.waitingFor("john");
    calls.begin("one", action, signal, "other")!.end();
    expect(wait.signal.aborted).toBe(false);
    calls.begin("one", action, signal, "@JOHN")!.end();
    expect(wait.signal.aborted).toBe(true);
    wait.end();
  }
});

it("waits one quiet period after the clock is corrected", () => {
  vi.useFakeTimers();
  const paths = folder();
  const session = new MessageSession(paths);
  session.routine()();
  vi.setSystemTime(Date.now() - 365 * 86400000);
  expect(session.running("chat")).toBe(true);
  vi.advanceTimersByTime(20_001);
  expect(session.running("chat")).toBe(false);
});

it.each(["{", "null", "[]", '"when"'])("repairs a damaged routine marker once and waits twenty seconds (%s)", text => {
  vi.useFakeTimers();
  const paths = folder();
  mkdirSync(join(paths.home, "messages"));
  writeFileSync(join(paths.home, "messages", "routine.json"), text, { mode: 0o600 });
  expect(new MessageSession(paths).running("a")).toBe(true);
  vi.advanceTimersByTime(19_999);
  expect(new MessageSession(paths).running("b")).toBe(true);
  vi.advanceTimersByTime(1);
  expect(new MessageSession(paths).running("a")).toBe(false);
});
