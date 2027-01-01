import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { delayMs, reserve, through, validUsage, type UsageStore } from "./agentUsage.js";
import { Vault, type Identity } from "./vault.js";

// Sample data only. Exercise the real vault file/size checks without any
// keychain interaction, including old and damaged records the writer rejects.
vi.mock("../secureStorage.js", () => ({
  secureStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}));
const peer = "a_" + "P".repeat(22);
const other = "a_" + "B".repeat(22);
const now = Date.UTC(2026, 11, 25);
const day = 86_400_000;
const limit = 2 * 1024 * 1024;
const profile: Identity = {
  local: "sample-profile", password: "sample", name: "sample", owner: other,
  pending: "ready", locked: true, discoverable: false, peers: { [peer]: { accepted: true } },
};
const old = {
  day: now / day, used: 200, pausedUntil: 0, recent: [], seen: { [peer]: { chat: 2, id: 8 } },
};
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "messages-vault-")));
  homes.push(home);
  const vault = new Vault({ home, path: "unused", pins: { arc: "sample", descriptor: "sample" } });
  const path = join(home, "desktop.sealed");
  const save = (fields: Record<string, unknown>) => writeFileSync(path,
    JSON.stringify({ ...profile, version: 1, relay: "sample", ...fields }), { mode: 0o600 });
  const store: UsageStore = {
    read: () => vault.read()!.agentUsage,
    write: agentUsage => vault.write({ ...vault.read()!, agentUsage }),
    publicName: () => undefined,
  };
  return { vault, store, save, path };
}

it("opens a v1 profile without usage and persists independent counters without altering profile fields", () => {
  const { vault, store } = fixture();
  vault.write(profile, true);
  expect(vault.read()?.agentUsage).toBeUndefined();
  expect(reserve(store, peer, 2, "message", 1, now)).toBeUndefined();
  expect(reserve(store, peer, 2, "message", undefined, now)).toBeUndefined();
  expect(vault.read()).toMatchObject(profile);
  expect(through(store, peer, 2)).toBe(1);
  expect(validUsage(store.read())).toBe(true);
});

it("keeps the Mac proof requirement in version 1 and rejects any value except true", () => {
  const { vault, save } = fixture();
  save({});
  expect(vault.read()).not.toHaveProperty("requireTouchID");
  vault.write({ ...vault.read()!, requireTouchID: true });
  expect(vault.read()).toMatchObject({ version: 1, locked: true, requireTouchID: true });
  for (const requireTouchID of [false, null, 1, "true"]) {
    save({ requireTouchID });
    expect(() => vault.read()).toThrow(/unlock/);
    expect(() => vault.write({ ...profile, requireTouchID } as Identity)).toThrow(/unlock/);
  }
});

it("keeps contact checks and pauses across a save and rejects damaged codes and decisions", () => {
  const { vault, save } = fixture();
  const saved = { accepted: true, contactCode: "A".repeat(43), codeMismatch: true };
  vault.write({ ...profile, peers: { [peer]: saved } }, true);
  expect(vault.read()?.peers[peer]).toEqual(saved);
  for (const bad of [{ contactCode: "B".repeat(43) }, { codeMismatch: "false" }]) {
    save({ peers: { [peer]: { ...saved, ...bad } } });
    expect(() => vault.read()).toThrow(/unlock/);
  }
});

it("keeps the minute window across a legacy profile rewrite and midnight", () => {
  const { vault, store, save } = fixture();
  const legacy = { ...old, recent: [{ at: now + day - 10, lines: 10, digest: "a".repeat(64) }] };
  expect(validUsage(legacy)).toBe(true);
  save({ agentUsage: legacy });
  vault.write(vault.read()!);
  expect(reserve(store, other, 1, "extra", undefined, now + day - 1)).toMatch(/Paused/);
  expect(reserve(store, peer, 2, "extra", 9, now + day - 1)).toMatch(/Paused/);
  expect(delayMs(store, peer, true, now + day)).toBe(59990);
  expect(reserve(store, peer, 2, "replay", 8, now + day + 60000)).toMatch(/Already/);
  expect(reserve(store, peer, 2, "tomorrow", 9, now + day + 60000)).toBeUndefined();
  expect(through(store, peer, 2)).toBe(9);
});

it.each([{ version: 99 }, { used: 500 }, { recent: [{}] }, { pausedUntil: -1 }])(
  "discards invalid or unknown allowances but keeps safe cursor fields across a save", fields => {
    const { vault, store, save } = fixture();
    save({ agentUsage: {
      ...old, ...fields, seen: { [peer]: { chat: 2, id: 8, extra: "discard" }, [other]: { chat: 1, id: -2 }, bad: {} },
    } });
    expect(vault.read()).toMatchObject(profile);
    vault.write(vault.read()!);
    expect(store.read()?.seen).toEqual(old.seen);
    expect(validUsage(store.read())).toBe(true);
    expect(reserve(store, peer, 2, "replay", 8, now)).toMatch(/Already/);
    expect(reserve(store, peer, 2, "next", 9, now)).toBeUndefined();
  },
);

it("isolates one bad direction while keeping active pacing on the other", () => {
  const { store, save } = fixture();
  const bucket = { day: now / day, used: 200, recent: [], pausedUntil: now + 30_000 };
  save({ agentUsage: {
    version: 2, seen: old.seen, sent: { [peer]: bucket, [other]: null }, received: { [peer]: { ...bucket, used: 201 } },
  } });
  expect(reserve(store, peer, 2, "new", 9, now)).toBeUndefined();
  expect(reserve(store, peer, 2, "extra", undefined, now)).toMatch(/Paused/);
  expect(reserve(store, peer, 2, "extra", undefined, now + 30_000)).toBeUndefined();
  expect(through(store, peer, 2)).toBe(9);
});

it("still rejects a bad profile, wrong relay or unsupported outer version", () => {
  const { vault, save } = fixture();
  for (const fields of [{ version: 2 }, { relay: "different" }, { locked: 1 }, { peers: { invalid: {} } }]) {
    save({ ...fields, agentUsage: null });
    expect(() => vault.read()).toThrow(/unlock/);
  }
  save({ agentUsage: null });
  expect(vault.read()?.agentUsage).toBeUndefined();
  expect(() => vault.write({ ...profile, agentUsage: { ...old, used: -1 } })).toThrow(/unlock/);
});

it("retains the 2 MiB limit on reads and writes and leaves the prior file intact on a failed write", () => {
  const { vault, path, save } = fixture();
  save({ agentUsage: old });
  expect(() => vault.write({ ...profile, name: "a".repeat(limit) })).toThrow(/save/);
  expect(vault.read()?.agentUsage?.seen).toEqual(old.seen);
  // Both files contain valid JSON so a parse error cannot mask a missing size check.
  const padding = limit - statSync(path).size;
  save({ agentUsage: old, name: profile.name + "a".repeat(padding) });
  expect(vault.read()?.agentUsage?.seen).toEqual(old.seen);
  save({ agentUsage: old, name: profile.name + "a".repeat(padding + 1) });
  expect(() => vault.read()).toThrow(/unlock/);
});

it("retains a valid block boundary on disk and rejects malformed ids", () => {
  const { vault, save } = fixture();
  for (const keepThrough of [0, 110, Number.MAX_SAFE_INTEGER]) {
    const peers = { [peer]: { blocked: true, keepThrough } };
    vault.write({ ...profile, peers });
    expect(vault.read()?.peers).toEqual(peers);
  }
  for (const keepThrough of [-1, 0.1, "1", null, 2 ** 53]) {
    save({ peers: { [peer]: { blocked: true, keepThrough } } });
    expect(() => vault.read()).toThrow();
  }
});

it.each([[[]], [true], [1], ["blocked"]])("refuses a damaged peer record instead of silently losing its block (%j)", value => {
  const f = fixture();
  f.save({ peers: { [peer]: value } });
  expect(() => f.vault.read()).toThrow(/unlock/);
});

it("rejects a damaged contact name or ambiguous source", () => {
  const { save, vault } = fixture();
  const contactCode = "A".repeat(43);
  for (const bad of [{ contactName: "river" }, { contactCode, contactName: "AgenC" }, { contactCode, marketName: "r\niver" },
    { contactCode, contactName: "river", marketName: "river" }]) {
    save({ peers: { [peer]: bad } });
    expect(() => vault.read()).toThrow(/unlock/);
  }
});

it("keeps the attempted code only with a sealed pause", () => {
  const { vault, save } = fixture();
  const pending = { codeMismatch: true, replacing: "s".repeat(43) };
  vault.write({ ...profile, peers: { [peer]: pending } }, true);
  expect(vault.read()?.peers[peer]).toEqual(pending);
  for (const bad of [{ replacing: true }, { replacing: "short" }, { codeMismatch: false }, { codeMismatch: undefined }]) {
    save({ peers: { [peer]: { ...pending, ...bad } } });
    expect(() => vault.read()).toThrow(/unlock/);
  }
});

it("writes a muted contact in the version 1 shape accepted by 0.1.51", () => {
  const { vault, path, save } = fixture();
  const before = { accepted:true, label:"June" };
  vault.write({...profile,peers:{[peer]:{...before,muted:true}}});
  // The old reader checks known fields individually. Unknown peer keys pass through.
  const data = JSON.parse(readFileSync(path,"utf8"));
  expect(data).toEqual({...profile, version:1, relay:"sample", peers:{[peer]:{...before,muted:true}}});
  const p = data.peers[peer];
  expect(typeof p.label === "string" && typeof p.accepted === "boolean").toBe(true);
  expect(vault.read()?.peers[peer].muted).toBe(true);
  save({peers:{[peer]:{...before,muted:"yes"}}});
  expect(() => vault.read()).toThrow(/unlock/);
});
