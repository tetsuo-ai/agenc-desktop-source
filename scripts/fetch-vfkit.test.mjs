import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBytes, checkSignature, readVfkitPin, validateVfkitPin, verifyVendoredVfkit, VFKIT_FILE, VFKIT_LICENSE_FILE, VFKIT_PIN_FILE } from "./fetch-vfkit.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("the checked-in pin names Red Hat's signed vfkit release and its license", () => {
  const pin = readVfkitPin(repo);
  assert.equal(pin.binary.url, `https://github.com/crc-org/vfkit/releases/download/v${pin.version}/vfkit`);
  assert.equal(pin.licenseFile.url, `https://raw.githubusercontent.com/crc-org/vfkit/v${pin.version}/LICENSE`);
  assert.equal(pin.binary.teamId, "HYSCB8KRL2");
  assert.equal(pin.license, "Apache-2.0");
  // The room checks the same build at run time (src/main/market/jobRoom/vz.ts, VFKIT_PIN).
  const room = readFileSync(join(repo, "src/main/market/jobRoom/vz.ts"), "utf8");
  assert.ok(room.includes(`sha256: "${pin.binary.sha256}"`));
  assert.ok(room.includes(`version: "${pin.version}"`));
});

test("a pin that names no checksum, a plain-http address or another entitlement is refused", () => {
  const pin = readVfkitPin(repo);
  assert.throws(() => validateVfkitPin({ ...pin, binary: { ...pin.binary, sha256: "abc" } }), /binary must give/);
  assert.throws(() => validateVfkitPin({ ...pin, binary: { ...pin.binary, url: "http://example.com/vfkit" } }), /binary must give/);
  assert.throws(() => validateVfkitPin({ ...pin, binary: { ...pin.binary, entitlement: "com.apple.security.network.client" } }), /entitlement/);
  assert.throws(() => validateVfkitPin({ ...pin, name: "qemu" }), /not a vfkit pin/);
});

function project(t, binary, license) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-vfkit-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "vendor"), { recursive: true });
  mkdirSync(join(root, "packaging"), { recursive: true });
  writeFileSync(join(root, VFKIT_FILE), binary);
  writeFileSync(join(root, VFKIT_LICENSE_FILE), license);
  const pin = {
    ...readVfkitPin(repo),
    binary: { ...readVfkitPin(repo).binary, bytes: binary.length, sha256: sha256(binary) },
    licenseFile: { ...readVfkitPin(repo).licenseFile, bytes: license.length, sha256: sha256(license) },
  };
  writeFileSync(join(root, VFKIT_PIN_FILE), JSON.stringify(pin));
  return { root, pin };
}

test("vendor/vfkit is taken only when it is the pinned bytes and its license is there", (t) => {
  const { root, pin } = project(t, Buffer.from("vfkit bytes"), Buffer.from("Apache License"));
  assert.doesNotThrow(() => verifyVendoredVfkit({ projectRoot: root, pin, platform: "linux" }));
  writeFileSync(join(root, VFKIT_FILE), "other bytes");
  assert.throws(() => verifyVendoredVfkit({ projectRoot: root, pin, platform: "linux" }), /not the pinned build/);
  assert.throws(() => checkBytes(Buffer.from("x"), pin.binary, "x"), /not the pinned build/);
  rmSync(join(root, VFKIT_FILE));
  assert.throws(() => verifyVendoredVfkit({ projectRoot: root, pin, platform: "linux" }), /run "node scripts\/fetch-vfkit.mjs"/);
});

test("on a Mac it must also be signed by the pinned team and carry the virtualization entitlement", (t) => {
  const { root, pin } = project(t, Buffer.from("vfkit bytes"), Buffer.from("Apache License"));
  const calls = [];
  const signed = (entitled) => (command, args) => {
    calls.push(args.join(" "));
    if (args[0] === "--verify") return { status: 0, stdout: "", stderr: "" };
    return { status: 0, stdout: `<dict><key>com.apple.security.virtualization</key>${entitled ? "<true/>" : "<false/>"}</dict>`, stderr: "" };
  };
  assert.doesNotThrow(() => verifyVendoredVfkit({ projectRoot: root, pin, platform: "darwin", run: signed(true) }));
  assert.ok(calls[0].includes('-R=anchor apple generic and certificate leaf[subject.OU] = "HYSCB8KRL2"'));
  assert.throws(() => checkSignature(join(root, VFKIT_FILE), pin, signed(false)), /does not carry com\.apple\.security\.virtualization/);
  assert.throws(
    () => checkSignature(join(root, VFKIT_FILE), pin, () => ({ status: 3, stdout: "", stderr: "test-requirement: code failed to satisfy" })),
    /is not signed by HYSCB8KRL2/,
  );
});

test("the real vendor/vfkit, where it was fetched, is Red Hat's signed build", { skip: process.platform !== "darwin" ? "macOS only" : false }, (t) => {
  try {
    verifyVendoredVfkit({ projectRoot: repo });
  } catch (error) {
    if (/run "node scripts\/fetch-vfkit.mjs"/.test(String(error))) {
      t.skip("vendor/vfkit is not fetched (npm run fetch:vfkit)");
      return;
    }
    throw error;
  }
});
