import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  WALLET_CLIENT_MANIFEST,
  WALLET_SERVICE_BUNDLE,
  WALLET_SERVICE_PIN,
  readWalletServicePin,
  sha256,
  stageWalletService,
  validateWalletServicePin,
  verifyWalletService,
  writeWalletServicePin,
} from "./stage-wallet-service.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = "f".repeat(40);
const CLIENT = { "protocol.ts": "a".repeat(64), "types.ts": "b".repeat(64) };

/** A project with a built bundle, a vendored client manifest and a pin naming both. */
function project(t, { ship = true, bundle = Buffer.from("// the wallet service\n"), pinned } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-wallet-stage-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [WALLET_SERVICE_BUNDLE, WALLET_CLIENT_MANIFEST, WALLET_SERVICE_PIN]) mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, WALLET_SERVICE_BUNDLE), bundle);
  writeFileSync(join(root, WALLET_CLIENT_MANIFEST), JSON.stringify({ package: "@tetsuo-ai/agenc-wallet", version: "0.1.0", files: CLIENT }));
  const pin = {
    schemaVersion: 1,
    package: "@tetsuo-ai/agenc-wallet",
    version: "0.1.0",
    surfaceRevision: 9,
    ship,
    source: { repository: "tetsuo-ai/agenc-protocol", commit: COMMIT },
    bundle: { sha256: sha256(pinned ?? bundle), bytes: (pinned ?? bundle).length },
    client: CLIENT,
  };
  writeFileSync(join(root, WALLET_SERVICE_PIN), JSON.stringify(pin));
  const resources = join(root, "out", "resources");
  mkdirSync(resources, { recursive: true });
  return { root, resources, pin };
}

test("the checked-in pin is valid, is built for revision 9, and names the client this app vendors", () => {
  const pin = readWalletServicePin(repo);
  assert.equal(pin.surfaceRevision, 9);
  const vendored = JSON.parse(readFileSync(join(repo, WALLET_CLIENT_MANIFEST), "utf8"));
  assert.deepEqual(pin.client, vendored.files, "vendor the client and pin the service from the same wallet build");
  assert.equal(pin.version, vendored.version);
  for (const [file, hash] of Object.entries(pin.client)) {
    assert.equal(sha256(readFileSync(join(repo, "src/vendor/agenc-wallet", file))), hash, file);
  }
});

test("vendors identical service bytes from sibling and nested protocol checkouts", t => {
  const { root } = project(t);
  const script = join(root, "scripts", "vendor-agenc-wallet.mjs");
  mkdirSync(dirname(script));
  copyFileSync(join(repo, "scripts", "vendor-agenc-wallet.mjs"), script);
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "junction");
  const build = protocolDir => {
    const wallet = join(protocolDir, "packages", "agenc-wallet");
    mkdirSync(join(wallet, "src", "client"), { recursive: true });
    mkdirSync(join(wallet, "dist"));
    writeFileSync(join(wallet, "package.json"), JSON.stringify({ name: "@tetsuo-ai/agenc-wallet", version: "0.1.0" }));
    // This client module also shipped with the dcab4e2d wallet.
    copyFileSync(join(repo, "src/vendor/agenc-wallet/format.ts"), join(wallet, "src/client/format.ts"));
    writeFileSync(join(wallet, "dist/cli.js"), 'export { formatSol } from "../src/client/format.ts";');
    const run = spawnSync(process.execPath, [script, "--service"], {
      cwd: root, env: { ...process.env, AGENC_PROTOCOL_DIR: protocolDir }, encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    return readFileSync(join(root, WALLET_SERVICE_BUNDLE));
  };
  assert.deepEqual(build(join(root, "protocol")), build(join(root, "some", "other", "checkout")));
});

test("the packaging hook stages it into the app's resources before signing, on every target", () => {
  const hook = readFileSync(join(repo, "scripts", "electron-builder-after-pack.cjs"), "utf8");
  const staging = hook.indexOf("wallet.stageWalletService({ projectRoot, resourcesDirectory: resourcesDirectory(context) })");
  assert.ok(staging > hook.indexOf("await runtime.stagePrivateCoreRuntime("), "after Core");
  // Before the Whisper step, which ends the hook early on a target without an engine.
  assert.ok(staging < hook.indexOf("if (!whisper.WHISPER_SOURCE.targets.includes(target))"));
  // Where the app looks for it once packaged.
  assert.match(readFileSync(join(repo, "src", "main", "market", "marketBoot.ts"), "utf8"), /join\(options\.resourcesPath, "agenc-wallet", "service\.mjs"\)/);
});

test("stages nothing while the pin says the service does not ship", (t) => {
  const { root, resources } = project(t, { ship: false });
  assert.equal(stageWalletService({ projectRoot: root, resourcesDirectory: resources }), null);
  assert.throws(() => statSync(join(resources, "agenc-wallet")), { code: "ENOENT" });
});

test("stages the pinned build where a packaged app looks for it, with a record of what it is", (t) => {
  const { root, resources, pin } = project(t);
  const staged = stageWalletService({ projectRoot: root, resourcesDirectory: resources });
  assert.equal(staged.file, join(resources, "agenc-wallet", "service.mjs"));
  assert.equal(staged.surfaceRevision, 9);
  assert.equal(readFileSync(staged.file, "utf8"), "// the wallet service\n");
  if (process.platform !== "win32") assert.equal(statSync(staged.file).mode & 0o777, 0o644);
  const record = JSON.parse(readFileSync(join(resources, "agenc-wallet", "service.json"), "utf8"));
  assert.deepEqual(record, {
    package: pin.package,
    version: pin.version,
    surfaceRevision: 9,
    source: pin.source,
    sha256: pin.bundle.sha256,
    bytes: pin.bundle.bytes,
  });
});

test("refuses a bundle that is not the pinned build, or none at all", (t) => {
  const changed = project(t, { bundle: Buffer.from("// another build\n"), pinned: Buffer.from("// the wallet service\n") });
  assert.throws(() => stageWalletService({ projectRoot: changed.root, resourcesDirectory: changed.resources }), /is not the build packaging\/wallet-service\.json pins/);
  const missing = project(t);
  rmSync(join(missing.root, WALLET_SERVICE_BUNDLE));
  assert.throws(() => stageWalletService({ projectRoot: missing.root, resourcesDirectory: missing.resources }), /no wallet service at vendor\/agenc-wallet-service\.mjs.*ffffffff/);
});

test("refuses a vendored client from another wallet build", (t) => {
  const { root, resources } = project(t);
  writeFileSync(join(root, WALLET_CLIENT_MANIFEST), JSON.stringify({ package: "@tetsuo-ai/agenc-wallet", version: "0.1.0", files: { ...CLIENT, "types.ts": "c".repeat(64) } }));
  assert.throws(() => stageWalletService({ projectRoot: root, resourcesDirectory: resources }), /vendored wallet client is not the one this service was built with/);
});

test("refuses a pin that does not say exactly what ships", () => {
  const good = {
    schemaVersion: 1, package: "@tetsuo-ai/agenc-wallet", version: "0.1.0", surfaceRevision: 9, ship: false,
    source: { repository: "tetsuo-ai/agenc-protocol", commit: COMMIT }, bundle: { sha256: "0".repeat(64), bytes: 10 }, client: CLIENT,
  };
  assert.equal(validateWalletServicePin(good), good);
  for (const [change, why] of [
    [{ schemaVersion: 2 }, /schemaVersion/],
    [{ package: "@tetsuo-ai/other" }, /package/],
    [{ surfaceRevision: 9.5 }, /surfaceRevision/],
    [{ ship: "yes" }, /ship/],
    [{ source: { repository: "tetsuo-ai/agenc-protocol", commit: "f3b5820" } }, /full commit/],
    [{ bundle: { sha256: "0".repeat(63), bytes: 10 } }, /sha256/],
    [{ bundle: { sha256: "0".repeat(64), bytes: 0 } }, /size/],
    [{ client: {} }, /client/],
  ]) {
    assert.throws(() => validateWalletServicePin({ ...good, ...change }), why);
  }
});

test("writes a pin from the built bundle, the vendored client and the protocol commit, and refuses changed sources", (t) => {
  const { root, resources } = project(t, { ship: false });
  const protocol = join(root, "agenc-protocol");
  mkdirSync(join(protocol, "packages", "agenc-wallet"), { recursive: true });
  writeFileSync(join(protocol, "packages", "agenc-wallet", "package.json"), "{}\n");
  const git = (...args) => {
    const run = spawnSync("git", ["-C", protocol, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "wallet");
  const head = git("rev-parse", "HEAD");
  const pin = writeWalletServicePin({ projectRoot: root, protocolDir: protocol, ship: true, surfaceRevision: 9 });
  assert.equal(pin.source.commit, head);
  assert.equal(pin.ship, true);
  assert.deepEqual(readWalletServicePin(root), pin);
  assert.equal(stageWalletService({ projectRoot: root, resourcesDirectory: resources }).sha256, sha256(Buffer.from("// the wallet service\n")));
  verifyWalletService({ projectRoot: root, pin });
  // A change in what the service is built from is another service.
  writeFileSync(join(protocol, "packages", "agenc-wallet", "package.json"), '{"changed":true}\n');
  assert.throws(() => writeWalletServicePin({ projectRoot: root, protocolDir: protocol, ship: true, surfaceRevision: 9 }), /has changes in the packages the service is built from/);
  assert.equal(writeWalletServicePin({ projectRoot: root, protocolDir: protocol, ship: false, surfaceRevision: 9, allowDirty: true }).ship, false);
});
