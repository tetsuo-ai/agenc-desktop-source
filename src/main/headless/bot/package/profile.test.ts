import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeWhole } from "../store/lines.js";
import { requireMarketProfile } from "./profile.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "bot-profile-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

function record(file: string, value: string) {
  const path = join(home, file);
  mkdirSync(dirname(path), { recursive: true });
  writeWhole(path, value, "create");
  return path;
}
it("accepts a new home, an ordinary Market wallet and an exclusively Market chat", () => {
  requireMarketProfile(home);
  record("config.json", "{}");
  requireMarketProfile(home);
  record("messages/chat-1234567890abcdef", "market");
  requireMarketProfile(home);
});
it.each(["messages/restricted", "messages/requires-id", "messages/bound-1234567890abcdef",
  "messages/chat-1234567890abcdef", "messages/account.json", "secret/messages.key",
  "money-reservations.started", "money-reservations.json"])("leaves a private installation with %s untouched", file => {
  const path = record(file, "messages");
  expect(() => requireMarketProfile(home)).toThrow(/private test profile/);
  expect(readFileSync(path, "utf8")).toBe("messages");
});
