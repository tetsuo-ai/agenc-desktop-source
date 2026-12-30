/** Use the installer's real tree and version operations only inside a temporary home.
 * Replace the release page, download, machine probes and every program start with fixtures. */
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkComputer, verifyPackage } from "../packaging/bot/installer.mjs";
import { placesIn } from "../src/main/headless/bot/package/places.js";
import type { Setup } from "../src/main/headless/bot/package/setup.js";

vi.mock("../src/main/headless/bot/package/computer.js", () => ({
  checkComputer: async () => [{ id: "node", works: true, line: "Node", help: [] }],
}));
vi.mock("../src/main/headless/bot/package/release.js", () => ({
  assertSpace: vi.fn(),
  readRelease: async () => ({ version: second, file: { size: 12 } }),
  downloadArchive: async () => digest(second),
  unpack: async (_archive: string, into: string) => {
    const folder = join(into, "agenc-market");
    cpSync(join(home, second), folder, { recursive: true });
    // The setup command unpacks with umask 077. Keep the runner's own umask untouched.
    for (const dir of ["", "agenc-messages", "legal"]) chmodSync(join(folder, dir), 0o700);
  },
}));

// As in the setup bundle, the template calls the original verifier and wraps it for setup.ts and versions.ts.
vi.doMock("../src/main/headless/bot/package/packageTree.js", async () => ({
  ...await vi.importActual<object>("../src/main/headless/bot/package/packageTree.js"), verifyPackage,
}));
const { install, update, goBack, remove, alreadyInstalled } = await import("../src/main/headless/bot/package/setup.js");

const first = "0.1.49-preview.1", second = "0.1.49-preview.2";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const pins = (version: string) => ({
  target: "linux-x64", buildSha256: digest(binary(version)), descriptorSha256: digest("relay\n"), noticesSha256: digest("licenses"),
});
function binary(version: string) {
  return '#!/bin/sh\n# ' + version + '\n[ "$1" = --version ] || exit 1\necho "arc 0.1.0"\n';
}
const arc = "agenc-messages/arc", relay = "agenc-messages/relay.txt", licenses = "legal/ARC-LICENSES.txt";
const use = (version: string) => {
  vi.stubGlobal("__AGENC_MARKET_VERSION__", version);
  vi.stubGlobal("__AGENC_GROK_MESSAGES__", pins(version));
};

let home: string, setup: Setup;
const write = (file: string, text: string, mode = 0o600) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode });
};
function tree(folder: string, version: string, legacy = false) {
  const files: Record<string, string> = {
    "agenc-market": "sample launcher", "setup.mjs": "sample setup", "build.json": JSON.stringify({ version, messages: legacy ? undefined : pins(version) }),
  };
  if (!legacy) Object.assign(files, { [arc]: binary(version), [relay]: "relay\n", [licenses]: "licenses" });
  for (const [file, text] of Object.entries(files)) write(join(folder, file), text, file === arc || file === "agenc-market" ? 0o700 : 0o600);
  write(join(folder, "SHA256SUMS"), Object.keys(files).sort().map(file => `${digest(files[file]!)}  ${file}\n`).join(""));
  return folder;
}

describe.skipIf(process.platform !== "linux" || process.arch !== "x64")("Grok Linux x64 package", () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "grok-installer-"));
    const places = placesIn(home, join(home, "sample-data"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("AGENC_MARKET_HOME", places.state);
    setup = {
      places, feed: null, node: join(home, "mock-node"),
      background: { open: async () => null, running: async () => false, start: vi.fn(), stop: vi.fn() },
      tryParts: vi.fn(async () => ["market_answer", "market_messages"]),
      hasWallet: () => false, keepsPassphrase: () => false, tell() {},
    };
    use(first);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("routes --check and version changes to setup and gives the connector the private launch rules", () => {
    const launcher = readFileSync("packaging/bot/agenc-market", "utf8");
    expect(launcher).toContain("umask 077");
    expect(launcher).toMatch(/--check\|.*\|update\|remove\|.*\|install\|finish\) part=setup\.mjs/);
    expect(launcher).toMatch(/''\|owner\|run\)\s+unset NODE_OPTIONS [^\n]*AGENC_MARKET_PROGRAM AGENC_MARKET_SERVICE\s+ulimit -c 0/);
    expect(launcher).toContain('exec "$node" --disable-sigusr1 "$here/$part" "$@"');
  });

  it("adds a local --check finding and rejects changed bytes, links, extra files and changed modes", async () => {
    const folder = tree(join(home, "sample"), first);
    const check = () => checkComputer({}, folder);
    expect(await check()).toMatchObject([{ id: "node", works: true }, { id: "messages", works: true }]);
    for (const file of [arc, relay, licenses]) {
      const path = join(folder, file), bytes = readFileSync(path);
      writeFileSync(path, "changed");
      expect((await check()).at(-1)).toMatchObject({ id: "messages", works: false });
      expect(() => verifyPackage(folder)).toThrow(/changed/);
      writeFileSync(path, bytes);
      chmodSync(path, file === arc ? 0o600 : 0o644);
      expect(() => verifyPackage(folder)).toThrow(/permissions/);
      chmodSync(path, file === arc ? 0o700 : 0o600);
    }
    const extra = join(folder, "agenc-messages/other");
    write(extra, "extra");
    expect((await check()).at(-1).works).toBe(false);
    rmSync(extra);
    const path = join(folder, arc);
    rmSync(path);
    expect((await check()).at(-1).works).toBe(false);
    write(join(home, "copy"), binary(first));
    symlinkSync(join(home, "copy"), path);
    expect((await check()).at(-1).works).toBe(false);
    expect(() => verifyPackage(folder)).toThrow(/plain file/);
  });

  it("installs, updates with new pins, rolls back and removes both copies without changing bot data", async () => {
    const { programs, state, current, previous, command } = setup.places;
    const data = ["messages/bound-sample", "messages/requires-id", "state/events.jsonl", "jobs/sample", "config.json"];
    for (const name of data) write(join(state, name), "before " + name);
    const work = join(programs, ".download.sample");
    tree(join(work, "agenc-market"), first);
    write(join(work, "archive"), first);
    expect((await install(setup, work, digest(first))).ok).toBe(true);
    rmSync(work, { recursive: true });
    expect(alreadyInstalled(setup, first, digest(first))?.ok).toBe(true);
    expect(readlinkSync(current)).toBe(first);
    const next = tree(join(home, second), second);
    const online = { ...setup, feed: { releases: "https://example.invalid", signingPublicKey: "unused" } };
    chmodSync(join(next, arc), 0o600);
    await expect(update(online)).rejects.toThrow(/permissions/);
    expect(readlinkSync(current)).toBe(first);
    chmodSync(join(next, arc), 0o700);
    expect((await update(online)).ok).toBe(true);
    use(second);
    expect(readFileSync(join(current, arc), "utf8")).toBe(binary(second));
    expect(readlinkSync(previous)).toBe(first);
    chmodSync(join(previous, relay), 0o644);
    expect((await goBack(setup)).ok).toBe(false);
    expect(readlinkSync(current)).toBe(second);
    chmodSync(join(previous, relay), 0o600);
    expect((await goBack(setup)).ok).toBe(true);
    use(first);
    expect(readFileSync(join(current, arc), "utf8")).toBe(binary(first));
    expect(readFileSync(join(previous, arc), "utf8")).toBe(binary(second));
    expect((await remove(setup)).ok).toBe(true);
    expect(existsSync(programs)).toBe(false);
    expect(lstatSync(command, { throwIfNoEntry: false })).toBeUndefined();
    for (const name of data) {
      expect(readFileSync(join(state, name), "utf8")).toBe("before " + name);
      expect(lstatSync(join(state, name)).mode & 0o777).toBe(0o600);
    }
    expect(setup.background.start).not.toHaveBeenCalled();
  });

  it("allows a previous helper-free package only before a chat has been bound to Messages", () => {
    const old = tree(join(home, "old"), "0.1.48", true);
    expect(verifyPackage(old)).toBe("0.1.48");
    expect(() => verifyPackage(tree(join(home, "new"), first, true))).toThrow(/do not match/);
    write(join(setup.places.state, "messages/restricted"), "1");
    expect(() => verifyPackage(old)).toThrow(/separate/);
    rmSync(join(setup.places.state, "messages/restricted"));
    write(join(setup.places.state, "messages/requires-id"), "1");
    expect(() => verifyPackage(old)).toThrow(/separate/);
  });
});
