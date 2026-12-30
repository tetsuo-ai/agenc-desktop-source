/** Private file installs only. The archives contain inert samples, and only tar runs. */
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as tar from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkComputer, verifyPackage, tryParts } from "../packaging/bot/installer.mjs";
import { messagesRestricted, requireUnrestricted } from "../src/main/headless/bot/money-policy.js";
import { placesIn } from "../src/main/headless/bot/package/places.js";
import type { Setup } from "../src/main/headless/bot/package/setup.js";
import { botPaths } from "../src/main/headless/bot/paths.js";
import { inspect } from "../src/main/messages/process.js";

vi.mock("../src/main/headless/bot/package/tryParts.js", () => ({
  tryParts: async (_node: string, folder: string) => existsSync(join(folder, arc)) ? ["market_answer", "market_messages"] : ["market_answer"],
}));
const probe = vi.hoisted(() => vi.fn(() => ({ status: 0, stdout: "arc 0.1.0\n" })));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawnSync: probe }));
vi.mock("../src/main/headless/bot/package/computer.js", () => ({ checkComputer: async () => [] }));
vi.mock("../src/main/headless/bot/package/release.js", async original => {
  const { unpack } = await original<typeof import("../src/main/headless/bot/package/release.js")>();
  return { unpack, assertSpace: vi.fn() };
});

// Load the template against the plain tree checker first. Then route setup and versions through it as grokInstaller does.
vi.doMock("../src/main/headless/bot/package/packageTree.js", async () => ({
  ...await vi.importActual<object>("../src/main/headless/bot/package/packageTree.js"), verifyPackage,
}));
const { installFile, update, goBack, remove, alreadyInstalled } = await import("../src/main/headless/bot/package/setup.js");
const { messagesOnly, permitted, transaction } = await import("../src/main/headless/bot/messages/book.js");

const first = "0.1.49-preview.1", next = "0.1.49-preview.2", legacy = "0.1.48";
const arc = "agenc-messages/arc", relay = "agenc-messages/relay.txt", licenses = "legal/ARC-LICENSES.txt";
const descriptor = readFileSync("packaging/messages-relay.txt");
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
function sample(version: string) {
  const files = {
    [arc]: Buffer.from("sample helper " + version),
    [relay]: descriptor,
    [licenses]: Buffer.from("sample notices " + version),
  };
  const pins = {
    target: "linux-x64", buildSha256: sha(files[arc]), descriptorSha256: sha(files[relay]), noticesSha256: sha(files[licenses]),
  };
  return { files, pins };
}

let home: string, setup: Setup;
function write(path: string, bytes: Buffer | string, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, bytes, { mode });
}

// Use file-only archives like the private channel. Even a mismatched input has valid archive and tree checksums.
async function archive(version: string, mismatch?: keyof ReturnType<typeof sample>["files"]) {
  const cwd = mkdtempSync(join(home, "copy-"));
  const file = join(cwd, "sample.tar.gz");
  const { files, pins } = sample(version);
  const contents: Record<string, Buffer | string> = {
    "agenc-market": "sample launcher", "setup.mjs": "sample setup",
    "build.json": JSON.stringify({ version, messages: version === legacy ? undefined : pins }),
  };
  if (version !== legacy) Object.assign(contents, files);
  if (mismatch) contents[mismatch] = mismatch === relay ? descriptor.subarray(0, -1) : sample(first).files[mismatch];
  contents.SHA256SUMS = Object.keys(contents).sort().map(name => `${sha(contents[name]!)}  ${name}\n`).join("");
  for (const [name, bytes] of Object.entries(contents)) {
    const mode = name === "agenc-market" ? 0o755 : name === arc ? 0o700 : name in files ? 0o600 : 0o644;
    write(join(cwd, "agenc-market", name), bytes, mode);
  }
  await tar.create({ cwd, file, portable: true, noMtime: true, noDirRecurse: true, gzip: true },
    Object.keys(contents).sort().map(name => "agenc-market/" + name));
  return { file, digest: sha(readFileSync(file)), version };
}

function use(version: string) {
  vi.stubGlobal("__AGENC_MARKET_VERSION__", version);
  vi.stubGlobal("__AGENC_GROK_MESSAGES__", sample(version).pins);
}
function install(copy: Awaited<ReturnType<typeof archive>>) {
  // A pre-Messages copy is staged with the newer verifier before a chat has been bound.
  use(copy.version === legacy ? first : copy.version);
  return installFile(setup, copy.file, copy.digest);
}

const session = "1".repeat(16), owner = "a_" + "a".repeat(22);
const saved = {
  "messages/restricted": "1", "messages/requires-id": "1",
  "messages/account.json": JSON.stringify({ id: owner, login_name: "sample_me", is_removed: false }),
  "messages/profiles/inbox/key": "sample profile",
  "secret/messages.key": "sample local data",
  "messages/conversations.json": JSON.stringify({
    questions: [], contacts: [{
      owner, peer: "a_" + "b".repeat(22), name: "sample_peer", chat: 7, pin: sha("sample"), last: 100,
      grants: [{ session, ask: "2".repeat(24), since: 100, seen: [], sent: [], through: 9 }], entries: [], held: [],
    }], blocked: [], notices: [],
  }),
  "money-reservations.started": "1\n",
  "money-reservations.json": JSON.stringify({ v: 1, entries: [
    { ask: "sample", quote: "sample", at: 100, costs: [{ asset: "SOL", units: "5000" }] },
  ] }),
};
function expectProfile() {
  const paths = botPaths(setup.places.state);
  expect(existsSync(paths.wallet)).toBe(false);
  for (const dir of ["messages", "messages/profiles", "messages/profiles/inbox", "secret"]) {
    expect(lstatSync(join(paths.home, dir)).mode & 0o7777, dir).toBe(0o700);
  }
  for (const [name, value] of Object.entries(saved)) {
    const path = join(paths.home, name);
    expect(lstatSync(path).mode & 0o7777, name).toBe(0o600);
    expect(readFileSync(path, "utf8"), name).toBe(value);
  }
  expect(messagesRestricted(paths)).toBe(true);
  expect(() => requireUnrestricted(paths)).toThrow(/reads messages/);
  expect(messagesOnly(paths, "")).toBe(true);
  expect(messagesOnly(paths, session)).toBe(false);
}

async function check(version: string) {
  use(version);
  const { command, current, programs } = setup.places;
  const folder = join(programs, version);
  expect(readlinkSync(current)).toBe(version);
  expect(realpathSync(command)).toBe(join(folder, "agenc-market"));
  expect(verifyPackage(folder)).toBe(version);
  const { files } = sample(version);
  for (const [name, bytes] of Object.entries(files)) {
    expect(readFileSync(join(folder, name))).toEqual(bytes);
    expect(lstatSync(join(folder, name)).mode & 0o7777).toBe(name === arc ? 0o700 : 0o600);
  }
  expect(await checkComputer({}, folder)).toMatchObject([{ id: "messages", works: true }]);
  expect(probe).toHaveBeenLastCalledWith(join(folder, arc), ["--version"], expect.objectContaining({ cwd: folder, env: { LANG: "C" } }));
}

describe.skipIf(process.platform !== "linux" || process.arch !== "x64")("Grok private Messages copies", () => {
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "grok-retain-")));
    const places = placesIn(home, join(home, ".agenc-market"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("AGENC_MARKET_HOME", places.state);
    // Give only tar the setup command's umask. Do not change the test runner's umask.
    write(join(home, "tar"), '#!/bin/sh\numask 077\nexec /usr/bin/tar "$@"\n', 0o700);
    vi.stubEnv("PATH", home + ":/usr/bin:/bin");
    setup = {
      places, feed: null, node: join(home, "unused-node"),
      background: { open: async () => null, running: async () => false, start: vi.fn(), stop: vi.fn() },
      tryParts: vi.fn((folder: string) => tryParts(setup.node, folder)),
      hasWallet: () => false, keepsPassphrase: () => false, tell() {},
    };
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(home, { recursive: true, force: true });
  });

  it("keeps the restricted profile through private updates in both directions, removal and reinstall", async () => {
    const a = await archive(first), b = await archive(next);
    const { programs, previous, command, state } = setup.places;
    await expect(install({ ...a, digest: b.digest })).rejects.toThrow(/checksum/);
    expect(existsSync(programs)).toBe(false);
    expect((await install(a)).ok).toBe(true);
    await check(first);
    expect(existsSync(state)).toBe(false);

    for (const [name, value] of Object.entries(saved)) write(join(state, name), value);
    expect((await update(setup)).lines[0]).toContain("private version");
    expect((await install(a)).lines[0]).toContain("already installed");
    expect(setup.tryParts).toHaveBeenCalledTimes(1);
    expectProfile();

    expect((await install(b)).ok).toBe(true);
    expect(readlinkSync(previous)).toBe(first);
    await check(next);
    expectProfile();
    expect((await goBack(setup)).ok).toBe(true);
    expect(readlinkSync(previous)).toBe(next);
    await check(first);
    expectProfile();
    expect((await update(setup)).ok).toBe(true);
    await check(next);
    expectProfile();

    expect((await remove(setup)).ok).toBe(true);
    expect(existsSync(programs)).toBe(false);
    expect(lstatSync(command, { throwIfNoEntry: false })).toBeUndefined();
    expectProfile();
    expect((await install(b)).ok).toBe(true);
    await check(next);
    expect((await goBack(setup)).ok).toBe(false);
    expectProfile();
    const folder = join(programs, next);
    const pins = sample(next).pins;
    await inspect({ path: join(folder, "agenc-messages"), home: join(state, "messages/profiles"),
      pins: { arc: pins.buildSha256, descriptor: pins.descriptorSha256 } });
    transaction(join(state, "messages"), data => {
      expect(permitted(data, session, "sample_peer").grant.through).toBe(9);
      expect(() => permitted(data, "3".repeat(16), "sample_peer")).toThrow(/No permission/);
    });
    expect(setup.background.start).not.toHaveBeenCalled();
  });

  it("installs and updates Market on Linux arm64 without running or offering Messages", async () => {
    const { packaged } = await import("../src/main/headless/bot/messages/relay.js");
    vi.stubGlobal("process", Object.create(process, { arch: { value: "arm64" } }));
    for (const version of [first, next]) {
      expect((await install(await archive(version))).ok).toBe(true);
      const folder = realpathSync(setup.places.current);
      expect(verifyPackage(folder)).toBe(version);
      expect(existsSync(join(folder, arc))).toBe(true);
      vi.stubEnv("AGENC_MARKET_PROGRAM", join(folder, "agenc-market.mjs"));
      expect(packaged()).toBeUndefined();
      expect(await checkComputer({}, folder)).toMatchObject([
        { id: "messages", works: true, line: expect.stringContaining("Market can run without Messages") },
      ]);
    }
    expect(setup.tryParts).toHaveBeenCalledTimes(2);
    expect(probe).not.toHaveBeenCalled();
    expect(existsSync(setup.places.state)).toBe(false);
    const folder = realpathSync(setup.places.current);
    write(join(folder, arc), Buffer.from("changed"), 0o700);
    expect(() => verifyPackage(folder)).toThrow(/changed/);
  });

  it("keeps the working version if the verified replacement helper cannot start", async () => {
    expect((await install(await archive(first))).ok).toBe(true);
    probe.mockReturnValueOnce({ status: 1, stdout: "" });
    await expect(install(await archive(next))).rejects.toThrow(/Messages helper could not start/);
    await check(first);
    expect(existsSync(setup.places.state)).toBe(false);
  });

  it("reports a failed or unrecognized --version during --check without creating a profile", async () => {
    expect((await install(await archive(first))).ok).toBe(true);
    const folder = realpathSync(setup.places.current);
    for (const result of [{ status: 1, stdout: "arc 0.1.0" }, { status: 0, stdout: "unknown" }]) {
      probe.mockReturnValueOnce(result);
      expect(await checkComputer({}, folder)).toMatchObject([{ id: "messages", works: false, line: expect.stringContaining("start") }]);
    }
    await check(first);
    expect(existsSync(setup.places.state)).toBe(false);
  });

  it.each([arc, licenses, relay] as const)("refuses a mismatched %s before switching and repairs a damaged copy", async name => {
    const a = await archive(first);
    expect((await install(a)).ok).toBe(true);
    await expect(install(await archive(next, name))).rejects.toThrow(/SHA-256 pin/);
    expect(setup.tryParts).toHaveBeenCalledTimes(1);
    await check(first);

    const folder = realpathSync(setup.places.current);
    writeFileSync(join(folder, name), "incomplete");
    probe.mockClear();
    expect(await checkComputer({}, folder)).toMatchObject([{ id: "messages", works: false }]);
    expect(probe).not.toHaveBeenCalled();
    expect(alreadyInstalled(setup, first, a.digest)).toBeNull();
    expect((await install(a)).lines[0]).toContain("repaired");
    await check(first);
    expect(existsSync(setup.places.state)).toBe(false);
  });

  it("allows --back before any chat is bound and leaves an unused profile alone", async () => {
    expect((await install(await archive(legacy))).ok).toBe(true);
    expect((await install(await archive(first))).ok).toBe(true);
    const { state, current } = setup.places;
    const profile = join(state, "messages/profiles/inbox/key");
    write(profile, "sample profile");
    expect((await goBack(setup)).ok).toBe(true);
    expect(readlinkSync(current)).toBe(legacy);
    expect(readFileSync(profile, "utf8")).toBe("sample profile");
  });

  it.each([["market", true], ["messages", false], ["", false]] as const)(
    "checks a retained chat role (%s) before --back even without any other markers", async (role, ok) => {
      expect((await install(await archive(legacy))).ok).toBe(true);
      expect((await install(await archive(first))).ok).toBe(true);
      const path = join(setup.places.state, "messages", "chat-" + session);
      write(path, role);
      const result = await goBack(setup);
      expect(result.ok).toBe(ok);
      expect(readlinkSync(setup.places.current)).toBe(ok ? legacy : first);
      expect(readFileSync(path, "utf8")).toBe(role);
    });

  it.each(["restricted", "requires-id", "bound-" + session])("blocks --back to a pre-Messages copy with %s alone", async marker => {
    expect((await install(await archive(legacy))).ok).toBe(true);
    expect((await install(await archive(first))).ok).toBe(true);
    const { state, previous } = setup.places;
    write(join(state, "messages", marker), "1");
    const result = await goBack(setup);
    expect(result.ok).toBe(false);
    expect(result.lines[0]).toContain("separate from Market");
    expect(readFileSync(join(state, "messages", marker), "utf8")).toBe("1");
    expect(setup.tryParts).toHaveBeenCalledTimes(2);
    expect(readlinkSync(previous)).toBe(legacy);
    await check(first);
  });
});
