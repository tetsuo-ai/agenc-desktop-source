/**
 * The record of Market calls: kept by money, agent and the chat's call, with
 * what each call asks, on disk for real money before anything is sent. A
 * call that cannot be written down is not kept, a file that cannot be read is
 * not an empty book, and compacting drops answers, never who a call was.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  askFingerprint,
  BOOK_FULL,
  BOOK_UNREADABLE,
  callKey,
  IDENTITY_KEPT_MS,
  MarketCallBook,
  NOT_SAVED,
  reserveRefusal,
  type CallRecord,
} from "./marketCalls.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function file(): string {
  const folder = mkdtempSync(join(tmpdir(), "agenc-call-book-"));
  folders.push(folder);
  return join(folder, "market-calls.json");
}

function record(callId: string, state: CallRecord["state"], at: number, network: CallRecord["network"] = "mainnet", agentId = "agent_a"): CallRecord {
  return { key: callKey(network, agentId, callId), tool: "market_hire", network, agentId, callId, ask: "ask", state, sentAt: at, createdAt: at, updatedAt: at };
}

describe("the record of Market calls", () => {
  it("keys a call by its money, agent and call, never by a connection, and fingerprints what it asks in any order", () => {
    expect(callKey("mainnet", "agent_a", "tool-1")).toBe(callKey("mainnet", "agent_a", "tool-1"));
    expect(callKey("mainnet", "agent_a", "tool-1")).not.toBe(callKey("sandbox", "agent_a", "tool-1"));
    expect(callKey("mainnet", "agent_a", "tool-1")).not.toBe(callKey("mainnet", "agent_b", "tool-1"));
    expect(askFingerprint({ a: 1, b: [1, { c: "x", d: null }] })).toBe(askFingerprint({ b: [1, { d: null, c: "x" }], a: 1 }));
    expect(askFingerprint({ a: 1 })).not.toBe(askFingerprint({ a: 2 }));
    expect(askFingerprint({ a: 1 })).toMatch(/^[0-9a-f]{32}$/);
  });

  it("writes real money's calls before it returns and reads them after a restart; practice money's stay in memory", () => {
    const path = file();
    const book = new MarketCallBook(path);
    expect(book.reserve(record("sent-1", "asked", 1), { state: "sending" })).toBe("kept");
    expect(book.reserve(record("play-1", "asked", 1, "sandbox"), { state: "sending" })).toBe("kept");
    expect(readFileSync(path, "utf8")).toContain("sent-1");
    expect(readFileSync(path, "utf8")).not.toContain("play-1");
    const again = new MarketCallBook(path);
    expect(again.get(callKey("mainnet", "agent_a", "sent-1"))?.state).toBe("sending");
    expect(again.get(callKey("mainnet", "agent_a", "sent-1"))?.ask).toBe("ask");
    expect(again.get(callKey("sandbox", "agent_a", "play-1"))).toBeUndefined();
  });

  it("keeps nothing it could not write down, so nothing is sent for it", () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-call-book-"));
    folders.push(folder);
    // The book's folder is a file: no write can succeed.
    writeFileSync(join(folder, "parent-is-a-file"), "x");
    const book = new MarketCallBook(join(folder, "parent-is-a-file", "market-calls.json"));
    expect(book.usable("mainnet")).toBe(true);
    const fresh = record("fresh", "asked", 1);
    expect(book.reserve(fresh, { state: "sending", sentAt: 5 })).toBe("not_saved");
    expect(book.get(fresh.key)).toBeUndefined();
    expect(fresh.state).toBe("asked");
    expect(fresh.sentAt).toBe(1);
    // A record already kept goes back to what it was.
    const kept = record("kept", "asked", 1, "sandbox");
    expect(book.reserve(kept)).toBe("kept");
    expect(reserveRefusal("not_saved")).toBe(NOT_SAVED);
    expect(reserveRefusal("unreadable")).toBe(BOOK_UNREADABLE);
    expect(reserveRefusal("full")).toBe(BOOK_FULL);
  });

  it("is not an empty book when its file cannot be read: nothing is kept until it can, or until it is gone", () => {
    const path = file();
    const first = new MarketCallBook(path);
    expect(first.reserve(record("lost-1", "asked", 1), { state: "unknown" })).toBe("kept");
    // Damaged on disk.
    writeFileSync(path, "{\"version\":1,\"calls\":[{\"key\":");
    const damaged = new MarketCallBook(path);
    expect(damaged.usable("mainnet")).toBe(false);
    expect(damaged.reserve(record("next", "asked", 2), { state: "sending" })).toBe("unreadable");
    // Never written over: it may hold calls this run does not know.
    damaged.put(record("other", "final", 3));
    expect(readFileSync(path, "utf8")).toBe("{\"version\":1,\"calls\":[{\"key\":");
    // Practice money keeps no file and goes on.
    expect(damaged.usable("sandbox")).toBe(true);
    // A record of the wrong shape, or a book of another version, is damaged too.
    const offerRecord = (callId: string, state: CallRecord["state"]): CallRecord => ({ ...record(callId, state, 1), tool: "market_offer" });
    const intent = { kind: "change", offerId: "offer_1", name: "Logo ideas", summary: "Three logo ideas.", price: { usdCents: 1_000 } };
    for (const bad of [
      JSON.stringify({ version: 1, calls: [{ ...record("x", "final", 1), tool: "market_steal" }] }),
      JSON.stringify({ version: 1, calls: [{ ...record("y", "final", 1) }] }),
      JSON.stringify({ version: 2, calls: [] }),
      JSON.stringify({ version: 1, calls: [{ ...record("z", "sending", 1), key: "elsewhere" }] }),
      // A saved answer must be one its tool gives, in a state that keeps one.
      JSON.stringify({ version: 1, calls: [{ ...record("a1", "final", 1), result: { note: "no ok, no message" } }] }),
      JSON.stringify({ version: 1, calls: [{ ...record("a2", "final", 1), result: { ok: false, message: "x", outcome: "refused" } }] }),
      JSON.stringify({ version: 1, calls: [{ ...offerRecord("a3", "final"), result: { ok: true, message: "x", outcome: "maybe" } }] }),
      JSON.stringify({ version: 1, calls: [{ ...record("a4", "sent", 1), result: { ok: true, message: "x" } }] }),
      // A change that went out is kept with what it asked for; a hire never is, and never waits as "asked".
      JSON.stringify({ version: 1, calls: [{ ...offerRecord("a5", "unknown") }] }),
      JSON.stringify({ version: 1, calls: [{ ...offerRecord("a6", "sending"), intent: { kind: "change", offerId: "offer_1" } }] }),
      JSON.stringify({ version: 1, calls: [{ ...record("a7", "sending", 1), intent }] }),
      JSON.stringify({ version: 1, calls: [{ ...record("a8", "asked", 1) }] }),
      JSON.stringify({ version: 1, calls: [{ ...record("a9", "unknown", 1), instance: 42 }] }),
    ]) {
      writeFileSync(path, bad);
      expect(new MarketCallBook(path).usable("mainnet"), bad).toBe(false);
    }
    // Each of them, written as this app writes it, is read.
    writeFileSync(path, JSON.stringify({ version: 1, calls: [
      { ...record("b1", "final", 1), result: { ok: false, message: "x" } },
      { ...record("b2", "final", 1), result: { ok: false, outcome: "unknown", message: "x" } },
      { ...offerRecord("b3", "final"), result: { ok: true, outcome: "done", message: "x" } },
      { ...offerRecord("b4", "unknown"), intent, instance: "child:1" },
      { ...offerRecord("b5", "asked") },
      { ...record("b6", "final", 1), compacted: true },
      { ...record("b7", "sent", 1) },
    ] }));
    expect(new MarketCallBook(path).usable("mainnet")).toBe(true);
    // Readable again: read again on the next call.
    writeFileSync(path, JSON.stringify({ version: 1, calls: [record("lost-1", "unknown", 1)] }));
    expect(damaged.usable("mainnet")).toBe(true);
    expect(damaged.get(callKey("mainnet", "agent_a", "lost-1"))?.state).toBe("unknown");
    // Gone (the person reset it): a new book.
    writeFileSync(path, "not json");
    const reset = new MarketCallBook(path);
    expect(reset.usable("mainnet")).toBe(false);
    rmSync(path);
    expect(reset.usable("mainnet")).toBe(true);
    expect(reset.reserve(record("after-reset", "asked", 4))).toBe("kept");
    // The first use: no file at all.
    expect(new MarketCallBook(join(path, "missing", "calls.json")).usable("mainnet")).toBe(true);
  });

  it("drops answers, never who a call was: settled calls are known for 30 days, unsettled ones for good", () => {
    let now = 1_000_000;
    const book = new MarketCallBook(null, undefined, { now: () => now });
    for (let index = 0; index < 30; index += 1) book.put(record(`open-${index}`, index % 2 === 0 ? "unknown" : "asked", now));
    for (let index = 0; index < 150; index += 1) {
      now += 1;
      book.put(record(`done-${index}`, "final", now), { result: { ok: false, message: `answer ${index}` } });
    }
    const pending = record("pending-pause", "sent", now);
    book.put(pending, { intent: { kind: "pause", offerId: "offer_1" } });
    expect(book.open("agent_a")).toHaveLength(30);
    // The oldest keep who they were, without their answer; the newest 100 keep it.
    const old = book.get(callKey("mainnet", "agent_a", "done-0"))!;
    expect(old).toMatchObject({ state: "final", compacted: true, ask: "ask" });
    expect(old.result).toBeUndefined();
    expect(book.get(callKey("mainnet", "agent_a", "done-149"))?.result).toEqual({ ok: false, message: "answer 149" });
    // A pause not yet confirmed keeps what it asked for.
    for (let index = 0; index < 150; index += 1) book.put(record(`more-${index}`, "final", now), { result: { ok: true, message: "x" } });
    expect(book.get(pending.key)?.intent).toEqual({ kind: "pause", offerId: "offer_1" });
    // After 30 days a settled call is forgotten; an unsettled one never is.
    now += IDENTITY_KEPT_MS + 1;
    book.put(record("today", "final", now), { result: { ok: true, message: "x" } });
    expect(book.get(callKey("mainnet", "agent_a", "done-0"))).toBeUndefined();
    expect(book.get(callKey("mainnet", "agent_a", "open-0"))?.state).toBe("unknown");
    expect(book.open("agent_a")).toHaveLength(30);
  });

  it("keeps at most so many records, all agents together, and admits no new call past them", () => {
    const book = new MarketCallBook(null, undefined, { maxRecords: 3 });
    expect(book.reserve(record("a", "asked", 1, "mainnet", "agent_a"))).toBe("kept");
    expect(book.reserve(record("b", "asked", 1, "mainnet", "agent_b"))).toBe("kept");
    const third = record("c", "asked", 1, "mainnet", "agent_c");
    expect(book.reserve(third)).toBe("kept");
    expect(book.reserve(record("d", "asked", 1, "mainnet", "agent_a"))).toBe("full");
    expect(book.size).toBe(3);
    // A call already kept still moves on.
    expect(book.reserve(third, { state: "sending" })).toBe("kept");
  });
});
