/** The power goes at every single write while a wallet moves into its place, or out of it, and once more while that is repaired. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BotConfig, BotPaths } from "../contract.js";
import { botPaths } from "../paths.js";
import { makeKey, readKey } from "../store/key.js";
import { readCreated, writeWhole } from "../store/lines.js";
import { readBackupNote, writeBackupNote } from "./backups.js";
import { Home } from "./home.js";
import { CONFIG } from "./testing/desk.js";
import { changesTo, lay, record, settled, states, type Contents, type State } from "./testing/disk.js";

vi.mock("node:fs", async (original) => {
  const { recorded } = await import("./testing/disk.js");
  return recorded(await original<typeof import("node:fs")>());
});
vi.setConfig({ testTimeout: 180_000 });

const real = await vi.importActual<typeof import("node:fs")>("node:fs");
const OLD: BotConfig = { ...CONFIG, agentId: "agent_old", createdAt: 1_000 };
const NEW: BotConfig = { ...CONFIG, agentId: "agent_new", createdAt: 2_000 };
const AT = Date.UTC(2026, 11, 22, 3, 4, 5);
const EARLIER = "earlier/2026-12-22T03-04-05-000Z";
const CONNECTION = '{"url":"http://127.0.0.1:9"}\n';

let base: string;
beforeAll(() => { base = mkdtempSync(join(tmpdir(), "agenc-home-")); });
afterAll(() => rmSync(base, { recursive: true, force: true }));
const folder = (): string => mkdtempSync(join(base, "h-"));
const paths = (root: string): BotPaths => ({ ...botPaths(root), run: join(root, "run"), box: join(root, "run", "box") });

/** Everything below `root`, without the places of a program that runs. */
function contentsOf(root: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (at: string): void => {
    for (const entry of real.readdirSync(join(root, at), { withFileTypes: true })) {
      const path = at === "" ? entry.name : `${at}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else found.set(path, real.readFileSync(join(root, path), "utf8"));
    }
  };
  walk("");
  return found;
}
const below = (found: ReadonlyMap<string, string>, place: string): Record<string, string> =>
  Object.fromEntries([...found].filter(([path]) => path.startsWith(place)).map(([path, text]) => [path.slice(place.length), text]));

/** What a program does first of all, after a start. */
function startAgain(root: string): Home {
  const home = new Home(paths(root));
  home.prepare();
  home.recover();
  return home;
}

/** Cut the power at every change of `work`, start again, check, and cut the power at every change of that repair as well. */
function atEveryCut(before: Contents, work: (home: Home, root: string) => void, check: (home: Home, root: string, state: State, done: boolean) => void): { cuts: number; repairs: number } {
  const root = folder();
  lay(real, root, before);
  const from = changesTo(before);
  const changes = record(root, () => work(new Home(paths(root)), root), from);
  let cuts = 0;
  let repairs = 0;
  const look = (state: State, done: boolean): string => {
    const after = folder();
    lay(real, after, state.contents);
    try {
      check(startAgain(after), after, state, done);
    } catch (error) {
      const there = [...state.contents].map(([path, text]) => `${path}${text === null ? "/" : text.length === 0 ? " (empty)" : ""}`);
      throw new Error(`After ${state.at - from.length} of ${changes.length - from.length} changes, ${state.flushedOnly ? "with only what was flushed" : "with all of it"}:\n${there.join("\n")}\n\n${error instanceof Error ? error.stack : String(error)}`);
    }
    return after;
  };
  for (const state of states(changes, from.length)) {
    cuts += 1;
    const done = state.at === changes.length;
    look(state, done);
    if (![...state.contents.keys()].some((path) => path.endsWith("ready.json"))) continue;
    const again = folder();
    lay(real, again, state.contents);
    const known = changesTo(state.contents);
    const repair = record(again, () => void startAgain(again), known);
    for (const second of states(repair, known.length)) {
      repairs += 1;
      look(second, done);
    }
  }
  return { cuts, repairs };
}

/** A wallet that is in use, as its files stand on the disk. */
function wallet(name: string, config: BotConfig): Map<string, string> {
  return new Map([
    ["config.json", `${JSON.stringify(config)}\n`],
    ["wallet/mainnet/vault.json", `vault of ${name}`], ["wallet/mainnet/state.json", `state of ${name}`],
    ["secret/machine.key", `${Buffer.alloc(32, name).toString("base64")}\n`], ["secret/connection.json", CONNECTION],
    ["state/owner.json", '{"v":1,"seenAt":5}\n'], ["state/events.jsonl", `events of ${name}\n`], ["jobs/one/task.txt", `job of ${name}`],
  ]);
}
function asContents(files: ReadonlyMap<string, string>): Contents {
  const contents = new Map<string, Buffer | null>();
  for (const [path, text] of files) {
    const parts = path.split("/");
    for (let count = 1; count < parts.length; count += 1) contents.set(parts.slice(0, count).join("/"), null);
    contents.set(path, Buffer.from(text));
  }
  return contents;
}
/** What the wallet service writes while a wallet is made, not flushed by anybody yet. */
function build(home: Home): string {
  const staged = home.stage();
  mkdirSync(join(staged, "wallet", "mainnet"), { mode: 0o700 });
  writeFileSync(join(staged, "wallet", "mainnet", "vault.json"), "vault of new");
  writeFileSync(join(staged, "wallet", "mainnet", "state.json"), "state of new");
  return staged;
}
function expectNew(home: Home, root: string): void {
  expect(home.config()).toEqual(NEW);
  const found = contentsOf(root);
  expect(found.get("wallet/mainnet/vault.json")).toBe("vault of new");
  expect(found.get("wallet/mainnet/state.json")).toBe("state of new");
  expect(readKey(home.paths.machineKey)).not.toBeNull();
  // Nobody has seen this wallet confirmed yet, whoever saw the one before.
  expect(home.confirmed()).toBe(false);
}
const noLitter = (home: Home, root: string): void => {
  expect(home.unfinished()).toBe(false);
  expect(readdirSync(root).filter((name) => name.startsWith("new-"))).toEqual([]);
};

describe("a wallet moves into its place", () => {
  it("on a new computer: whole or not at all, and for good once it is announced", () => {
    const own = asContents(new Map([["secret/connection.json", CONNECTION]]));
    const { cuts, repairs } = atEveryCut(own, (home) => {
      home.prepare();
      expect(home.commit(build(home), NEW, AT)).toEqual({ aside: null });
    }, (home, root, _state, done) => {
      noLitter(home, root);
      const found = contentsOf(root);
      // The owner's own Solana connection is never lost on the way.
      expect(found.get("secret/connection.json")).toBe(CONNECTION);
      if (home.config() === null) {
        expect(done).toBe(false);
        expect([...found.keys()]).toEqual(["secret/connection.json"]);
      } else expectNew(home, root);
    });
    expect(cuts).toBeGreaterThan(30);
    expect(repairs).toBeGreaterThan(30);
  });

  it("over another wallet: the old one stands there whole, or the new one does and the old one is kept whole", () => {
    const old = wallet("old", OLD);
    const { cuts } = atEveryCut(asContents(old), (home, root) => {
      home.prepare();
      expect(home.commit(build(home), NEW, AT)).toEqual({ aside: join(root, EARLIER) });
    }, (home, root, _state, done) => {
      noLitter(home, root);
      const found = contentsOf(root);
      if (home.config()!.agentId === OLD.agentId) {
        expect(done).toBe(false);
        expect(below(found, "")).toEqual(Object.fromEntries(old));
        expect(home.confirmed()).toBe(true);
      } else {
        expectNew(home, root);
        expect(below(found, `${EARLIER}/`)).toEqual(Object.fromEntries(old));
        expect(found.has("jobs/one/task.txt")).toBe(false);
      }
    });
    expect(cuts).toBeGreaterThan(40);
  });

  it.each([["on a new computer", new Map<string, string>()], ["over another wallet", wallet("old", OLD)]] as const)(
    "from a backup, %s: the restore note arrives with the wallet and Messages stays in place", (_where, there) => {
      const note = { name: "restored.json", text: '{"v":1,"at":3,"madeAt":2}\n' };
      const before = new Map(there);
      before.set("secret/messages.key", "sample local data");
      before.set("messages/account.json", "{}");
      before.set("messages/profiles/inbox/key", "sample profile");
      let arrived = 0;
      const { cuts } = atEveryCut(asContents(before), (home, root) => {
        home.prepare();
        const staged = build(home);
        writeWhole(home.within(staged).ownerKey, "sample owner");
        expect(home.commit(staged, NEW, AT, note).aside).toBe(there.size ? join(root, EARLIER) : null);
      }, (home, root, state) => {
        noLitter(home, root);
        expect(state.contents.get("secret/messages.key")?.toString()).toBe("sample local data");
        const found = contentsOf(root);
        expect([...found.keys()].filter(name => name.endsWith("messages.key"))).toEqual(["secret/messages.key"]);
        expect(readCreated(home.path("secret", "messages.key"))).toBe("sample local data");
        expect(found.get("messages/account.json")).toBe("{}");
        expect(found.get("messages/profiles/inbox/key")).toBe("sample profile");
        if (home.config()?.agentId !== NEW.agentId) return;
        arrived += 1;
        expectNew(home, root);
        expect(found.get("secret/owner.key")).toBe("sample owner");
        expect(found.get("state/restored.json")).toBe(note.text);
      });
      expect(cuts).toBeGreaterThan(30);
      expect(arrived).toBeGreaterThan(5);
    });

  it("keeps a Messages key published by relative link during setup, replacement and setting aside", () => {
    const home = new Home(paths(folder()));
    home.prepare();
    const staged = build(home);
    const key = home.path("secret", "messages.key");
    const sibling = `.messages.key.1.${"a".repeat(32)}`;
    writeWhole(home.path("secret", sibling), "sample local data");
    real.symlinkSync(sibling, key);
    expect(home.commit(staged, OLD, AT).aside).toBeNull();
    expect(readCreated(key)).toBe("sample local data");
    const { aside } = home.commit(build(home), NEW, AT);
    expect(real.readdirSync(join(aside!, "secret")).some(name => name.includes("messages.key"))).toBe(false);
    expect(readKey(join(aside!, "secret", "machine.key"))).not.toBeNull();
    expect(readCreated(key)).toBe("sample local data");
    home.setAside(AT + 1);
    expect(real.readlinkSync(key)).toBe(sibling);
    expect(readCreated(key)).toBe("sample local data");
  });

  it("is put aside: it stands there whole, or it is kept whole and the place is free", () => {
    const old = wallet("old", OLD);
    atEveryCut(asContents(old), (home, root) => {
      expect(home.setAside(AT)).toBe(join(root, EARLIER));
    }, (home, root, _state, done) => {
      noLitter(home, root);
      const found = contentsOf(root);
      if (home.config() === null) expect(below(found, "")).toEqual(Object.fromEntries([...old].map(([path, text]) => [`${EARLIER}/${path}`, text])));
      else {
        expect(done).toBe(false);
        expect(below(found, "")).toEqual(Object.fromEntries(old));
      }
    });
  });
});

describe("a move that was cut off", () => {
  it("goes on also when a program was started in between and left files of its own", () => {
    const old = wallet("old", OLD);
    const root = folder();
    lay(real, root, asContents(old));
    const changes = record(root, () => {
      const home = new Home(paths(root));
      home.commit(build(home), NEW, AT);
    }, changesTo(asContents(old)));
    let checked = 0;
    for (const state of states(changes, 0)) {
      if (![...state.contents.keys()].some((path) => path.endsWith("ready.json"))) continue;
      const after = folder();
      lay(real, after, state.contents);
      const home = new Home(paths(after));
      home.prepare();
      const had = contentsOf(after);
      // "agenc-market run" by hand: it makes a key and a wallet where it finds none, and begins its notes.
      if (!had.has("secret/machine.key")) makeKey(home.paths.machineKey);
      if (!had.has("wallet/mainnet/vault.json")) {
        real.mkdirSync(join(after, "wallet", "mainnet"), { recursive: true, mode: 0o700 });
        real.writeFileSync(join(after, "wallet", "mainnet", "vault.json"), "a wallet nobody asked for");
      }
      if (!had.has("state/events.jsonl")) real.writeFileSync(join(after, "state", "events.jsonl"), "a note\n");
      expect(home.unfinished()).toBe(true);
      expect(home.recover()).toBe("finished");
      noLitter(home, after);
      expectNew(home, after);
      // Nothing that was in the way is gone.
      const kept = [...contentsOf(after)].filter(([path]) => path.startsWith("earlier/")).map(([, text]) => text);
      for (const text of old.values()) expect(kept).toContain(text);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("throws away a wallet that was still in the making: nobody ever saw its address", () => {
    const root = folder();
    const home = new Home(paths(root));
    home.prepare();
    build(home);
    expect(home.unfinished()).toBe(false);
    expect(home.recover()).toBe("nothing");
    noLitter(home, root);
    expect(home.config()).toBeNull();
  });
});

describe("small files", () => {
  it("are the old one or the new one after a power cut, never half, and the new one once the call came back", () => {
    const before: Contents = asContents(new Map([["a.json", "the old words"]]));
    const root = folder();
    lay(real, root, before);
    const from = changesTo(before);
    const changes = record(root, () => writeWhole(join(root, "a.json"), "the new words"), from);
    for (const state of states(changes, from.length)) {
      const words = state.contents.get("a.json")?.toString();
      if (state.at === changes.length) expect(words).toBe("the new words");
      else expect(["the old words", "the new words"]).toContain(words);
    }
    expect(settled(changes).filter((change) => change.kind === "file")).toHaveLength(1);
  });
});

describe("the note about the newest backup", () => {
  const note = { v: 1 as const, file: "", mark: "KQRT", madeAt: 1, sha256: "00", services: [], confirmedAt: 2 };
  it("counts for the wallet it was made of, not for one that came into its place", () => {
    const root = folder();
    const home = new Home(paths(root));
    lay(real, root, asContents(wallet("old", OLD)));
    home.prepare();
    writeBackupNote(home, { ...note, owner: OLD.owner, file: join(root, "gone.agencbackup") });
    expect(readBackupNote(home)).toMatchObject({ mark: "KQRT" });
    const staged = build(home);
    home.commit(staged, { ...NEW, owner: NEW.bot }, AT);
    expect(readBackupNote(home)).toBeNull();
  });
  it("does not count when the file was only here and is gone", () => {
    const root = folder();
    const home = new Home(paths(root));
    lay(real, root, asContents(wallet("old", OLD)));
    home.prepare();
    const file = join(root, "backups", "AgenC-KQRT-backup-2026-12-22.agencbackup");
    writeFileSync(file, "sealed");
    writeBackupNote(home, { ...note, owner: OLD.owner, file, confirmedAt: null });
    expect(readBackupNote(home)).toMatchObject({ file });
    real.rmSync(file);
    expect(readBackupNote(home)).toBeNull();
  });
});
