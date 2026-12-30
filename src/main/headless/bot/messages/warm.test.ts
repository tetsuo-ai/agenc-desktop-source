import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { botPaths } from "../paths.js";
import { keepRelay, Messages } from "./desk.js";
import { Relay } from "./relay.js";

const homes: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it("keeps a single helper during repeated checks, expires after idle and closes on shutdown", async () => {
  vi.useFakeTimers();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "warm-chat-")));
  homes.push(root);
  const stop = vi.fn();
  const open = vi.fn(async () => Object.assign(new Relay({ call: vi.fn(), stop }, "a_" + "x".repeat(22), "my_name", []), {
    inbox: async () => [],
  }));
  const pool = keepRelay(open);
  const bot = new Messages(botPaths(root), pool.connect);
  const look = async () => bot.run("a".repeat(16), { action: "inbox" }, new AbortController().signal);
  for (let i = 0; i < 50; i++) expect((await look()).failed).toBeFalsy();
  expect(open).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();
  vi.advanceTimersByTime(120_001);
  expect(stop).toHaveBeenCalledTimes(1);
  expect((await look()).failed).toBeFalsy();
  expect(open).toHaveBeenCalledTimes(2);
  pool.close();
  expect(stop).toHaveBeenCalledTimes(2);
  expect((await look()).failed).toBe(true);
});
