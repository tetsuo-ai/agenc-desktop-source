import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  KEYCHAIN_ACCOUNT,
  KEYCHAIN_SERVICE,
  SIGNING_KEY_FILE,
  generateSigningKey,
  keychainValueFromPrivateKey,
  main,
  privateKeyFromKeychainValue,
  rawPublicKey,
  signManifest,
  targetForChannelFile,
  validateReleaseManifest,
  verifyManifest,
} from "./desktop-update-signing.mjs";

async function directory(context) {
  const root = await mkdtemp(join(tmpdir(), "agenc-update-signing-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("generates an Ed25519 key whose raw public half is 32 bytes", () => {
  const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
  assert.match(privateKeyPem, /^-----BEGIN PRIVATE KEY-----/);
  assert.equal(Buffer.from(publicKeyBase64, "base64").length, 32);
  assert.equal(rawPublicKey(privateKeyPem).toString("base64"), publicKeyBase64);
});

test("signs the exact manifest bytes and refuses any change", () => {
  const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
  const manifest = Buffer.from("version: 0.1.1\nfiles:\n  - url: a.zip\n");
  const signature = signManifest("latest.yml", manifest, privateKeyPem);
  assert.equal(Buffer.from(signature, "base64").length, 64);
  assert.equal(verifyManifest("latest.yml", manifest, signature, publicKeyBase64), true);
  assert.equal(verifyManifest("latest.yml", Buffer.concat([manifest, Buffer.from(" ")]), signature, publicKeyBase64), false);
  assert.equal(verifyManifest("latest.yml", manifest, signature, generateSigningKey().publicKeyBase64), false);
  assert.equal(verifyManifest("latest.yml", manifest, "AAAA", publicKeyBase64), false);
  assert.equal(verifyManifest("latest-linux.yml", manifest, signature, publicKeyBase64), false);
});

test("the command line writes a private key readable only by its owner and signs manifests", async (context) => {
  const root = await directory(context);
  const logs = [];
  const original = console.log;
  console.log = (line) => logs.push(String(line));
  try {
    assert.equal(await main(["keygen", join(root, "keys")]), 0);
    const keyFile = join(root, "keys", SIGNING_KEY_FILE);
    if (process.platform !== "win32") assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
    await assert.rejects(main(["keygen", join(root, "keys")]), /EEXIST/);
    const publicKey = logs.find((line) => line.startsWith("signingPublicKey: ")).slice("signingPublicKey: ".length);
    const manifest = join(root, "latest.yml");
    const artifact = Buffer.from("test installer");
    await writeFile(join(root, "AgenC-0.1.1-win-x64.exe"), artifact);
    await writeFile(manifest, `version: 0.1.1\nfiles:\n  - url: AgenC-0.1.1-win-x64.exe\n    sha512: ${createHash("sha512").update(artifact).digest("base64")}\n    size: ${artifact.length}\n`);
    assert.equal(await main(["sign", "--key", keyFile, "--version", "0.1.1", manifest]), 0);
    const signature = await readFile(`${manifest}.sig`, "utf8");
    assert.equal(verifyManifest("latest.yml", await readFile(manifest), signature, publicKey), true);
    assert.equal(verifyManifest("latest-linux.yml", await readFile(manifest), signature, publicKey), false);
    assert.equal(await main(["verify", "--public-key", publicKey, manifest]), 0);
    assert.equal(await main(["verify", "--public-key", publicKey, "--version", "0.1.1", "--check-assets", manifest]), 0);
    await writeFile(join(root, "AgenC-0.1.1-win-x64.exe"), "test installEr");
    await assert.rejects(main(["verify", "--public-key", publicKey, "--version", "0.1.1", "--check-assets", manifest]), /SHA-512 does not match/);
    await writeFile(manifest, "version: 0.1.2\nfiles:\n  - url: a.zip\n");
    assert.equal(await main(["verify", "--public-key", publicKey, manifest]), 1);
    await assert.rejects(main(["sign", "--version", "0.1.1", manifest]), /--key/);
    await assert.rejects(main(["nonsense"]), /usage/);
  } finally {
    console.log = original;
  }
});

/**
 * A stand-in for /usr/bin/security: an in-memory login Keychain that records
 * every call, so the tests can prove the key only ever travels on stdin.
 */
function fakeKeychain(initial = new Map()) {
  const items = new Map(initial);
  const calls = [];
  const run = (args, input) => {
    calls.push({ args: [...args], input });
    const value = (flag) => args[args.indexOf(flag) + 1];
    const id = `${value("-s")}\u0000${value("-a")}`;
    if (args[0] === "find-generic-password") {
      if (!items.has(id)) return { status: 44, stdout: "" };
      return { status: 0, stdout: args.includes("-w") ? `${items.get(id)}\n` : "" };
    }
    if (args[0] === "add-generic-password") {
      if (items.has(id)) return { status: 45, stdout: "" };
      const [first, second] = String(input).split("\n");
      assert.equal(first, second, "the new item's secret is typed twice on stdin");
      items.set(id, first);
      return { status: 0, stdout: "" };
    }
    return { status: 1, stdout: "" };
  };
  return { run, calls, items };
}

async function project(context, signingPublicKey, kind = "release") {
  const root = await directory(context);
  await mkdir(join(root, "packaging"));
  const url = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify({
    schemaVersion: 2, kind, signingPublicKey,
    feeds: { "darwin-arm64": { url, channel: "latest-arm64" }, "darwin-x64": { url, channel: "latest-x64" },
      "linux-x64": { url, channel: "latest" }, "win32-x64": { url, channel: "latest" } },
  }));
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "0.1.5" }));
  const artifact = Buffer.from("mac archive");
  await writeFile(join(root, "AgenC-0.1.5-mac-arm64.zip"), artifact);
  await writeFile(join(root, "latest-arm64-mac.yml"), `version: 0.1.5\nfiles:\n  - url: AgenC-0.1.5-mac-arm64.zip\n    sha512: ${createHash("sha512").update(artifact).digest("base64")}\n    size: ${artifact.length}\n`);
  return root;
}

function captureOutput(context) {
  const lines = [];
  const log = console.log;
  const error = console.error;
  console.log = (line) => lines.push(String(line));
  console.error = (line) => lines.push(String(line));
  context.after(() => { console.log = log; console.error = error; });
  return lines;
}

test("keygen --keychain stores the release key in the login Keychain through stdin and prints only its public half", async (context) => {
  const lines = captureOutput(context);
  const keychain = fakeKeychain();
  assert.equal(await main(["keygen", "--keychain"], { runSecurity: keychain.run, platform: "darwin" }), 0);
  const stored = keychain.items.get(`${KEYCHAIN_SERVICE}\u0000${KEYCHAIN_ACCOUNT}`);
  assert.equal(KEYCHAIN_SERVICE, "agenc-desktop-update-signing");
  assert.equal(KEYCHAIN_ACCOUNT, "release");
  assert.match(stored, /^[A-Za-z0-9+/]+={0,2}$/, "one line of base64, so security -w prints it verbatim");
  const publicKey = lines.find((line) => line.startsWith("signingPublicKey: ")).slice("signingPublicKey: ".length);
  assert.equal(rawPublicKey(privateKeyFromKeychainValue(stored)).toString("base64"), publicKey);
  const add = keychain.calls.find(call => call.args[0] === "add-generic-password");
  assert.deepEqual(add.args.slice(add.args.indexOf("-T"), add.args.indexOf("-T") + 2), ["-T", ""]);
  for (const call of keychain.calls) assert.ok(!call.args.join(" ").includes(stored), "the key never appears in argv");
  assert.ok(!lines.join("\n").includes(stored), "the key is never printed");
  await assert.rejects(main(["keygen", "--keychain"], { runSecurity: keychain.run, platform: "darwin" }), /already holds/);
  assert.equal(keychain.items.get(`${KEYCHAIN_SERVICE}\u0000${KEYCHAIN_ACCOUNT}`), stored, "an existing key is never replaced");
  await assert.rejects(main(["keygen", "--keychain"], { runSecurity: keychain.run, platform: "linux" }), /macOS/);
});

test("sign --keychain reads the key at signing time and signs only for the configured release key", async (context) => {
  const lines = captureOutput(context);
  const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
  const stored = keychainValueFromPrivateKey(privateKeyPem);
  const keychain = fakeKeychain(new Map([[`${KEYCHAIN_SERVICE}\u0000${KEYCHAIN_ACCOUNT}`, stored]]));
  const root = await project(context, publicKeyBase64);
  const manifest = join(root, "latest-arm64-mac.yml");
  const options = { runSecurity: keychain.run, platform: "darwin", projectRoot: root };
  assert.equal(await main(["public-key", "--keychain"], options), 0);
  assert.ok(lines.includes(`signingPublicKey: ${publicKeyBase64}`));
  assert.equal(await main(["sign", "--keychain", manifest], options), 0);
  assert.equal(verifyManifest("latest-arm64-mac.yml", await readFile(manifest), await readFile(`${manifest}.sig`, "utf8"), publicKeyBase64), true);
  assert.ok(!lines.join("\n").includes(stored), "the key is never printed");
  for (const call of keychain.calls) assert.ok(!call.args.join(" ").includes(stored));

  const other = await project(context, generateSigningKey().publicKeyBase64);
  await assert.rejects(main(["sign", "--keychain", join(other, "latest-arm64-mac.yml")], { ...options, projectRoot: other }),
    /does not match signingPublicKey/);
  const placeholder = await project(context, "SET-RELEASE-PUBLIC-KEY-BEFORE-PACKAGING");
  await assert.rejects(main(["sign", "--keychain", join(placeholder, "latest-arm64-mac.yml")], { ...options, projectRoot: placeholder }),
    /placeholder/);
  const testKind = await project(context, publicKeyBase64, "test");
  await assert.rejects(main(["sign", "--keychain", join(testKind, "latest-arm64-mac.yml")], { ...options, projectRoot: testKind }),
    /release configuration/);
  const empty = fakeKeychain();
  await assert.rejects(main(["sign", "--keychain", manifest], { ...options, runSecurity: empty.run }), /No release signing key/);
});

test("a key file is for throwaway test keys and is refused when it holds the release key", async (context) => {
  captureOutput(context);
  const root = await directory(context);
  assert.equal(await main(["keygen", join(root, "keys")]), 0);
  const keyFile = join(root, "keys", SIGNING_KEY_FILE);
  const releaseKey = rawPublicKey(await readFile(keyFile, "utf8")).toString("base64");
  const configured = await project(context, releaseKey);
  await assert.rejects(main(["sign", "--key", keyFile, join(configured, "latest-arm64-mac.yml")], { projectRoot: configured }),
    /login Keychain/);
  const unrelated = await project(context, generateSigningKey().publicKeyBase64);
  assert.equal(await main(["sign", "--key", keyFile, join(unrelated, "latest-arm64-mac.yml")], { projectRoot: unrelated }), 0);
  // A test channel is signed with its own throwaway key file.
  const testChannel = await project(context, releaseKey, "test");
  assert.equal(await main(["sign", "--key", keyFile, join(testChannel, "latest-arm64-mac.yml")], { projectRoot: testChannel }), 0);
});

test("sign refuses missing, stale and wrong-platform release contents", async (context) => {
  captureOutput(context);
  const { privateKeyPem } = generateSigningKey();
  const root = await project(context, generateSigningKey().publicKeyBase64);
  const keyFile = join(root, "test.key");
  await writeFile(keyFile, privateKeyPem);
  const manifest = join(root, "latest-arm64-mac.yml");
  const sign = () => main(["sign", "--key", keyFile, manifest], { projectRoot: root });
  await writeFile(join(root, "AgenC-0.1.5-mac-arm64.zip"), "MAC archive");
  await assert.rejects(sign(), /SHA-512 does not match/);
  await rm(join(root, "AgenC-0.1.5-mac-arm64.zip"));
  await assert.rejects(sign(), /missing artifact/);
  await writeFile(manifest, "version: 0.1.6\nfiles:\n  - url: AgenC-0.1.6-arm64.dmg\n    sha512: x\n    size: 1\n");
  await assert.rejects(sign(), /version or files do not match/);
  await writeFile(manifest, "version: 0.1.5\nfiles:\n  - url: AgenC-0.1.5-win-x64.exe\n    sha512: x\n    size: 1\n");
  await assert.rejects(sign(), /does not belong/);
  await assert.rejects(readFile(`${manifest}.sig`), { code: "ENOENT" });
});

test("sign refuses an installer from an older version even when its digest matches", async (context) => {
  captureOutput(context);
  const root = await directory(context);
  const { privateKeyPem } = generateSigningKey();
  const keyFile = join(root, "test.key");
  await writeFile(keyFile, privateKeyPem);
  const old = Buffer.from("old installer");
  await writeFile(join(root, "AgenC-0.1.7-win-x64.exe"), old);
  const manifest = join(root, "latest.yml");
  await writeFile(manifest, `version: 0.1.8\nfiles:\n  - url: AgenC-0.1.7-win-x64.exe\n    sha512: ${createHash("sha512").update(old).digest("base64")}\n    size: ${old.length}\n`);
  await assert.rejects(main(["sign", "--key", keyFile, "--version", "0.1.8", manifest], { projectRoot: root }), /version/);
  await assert.rejects(readFile(`${manifest}.sig`), { code: "ENOENT" });
});

test("sign refuses symlinks and non-files in the release directory", async (context) => {
  captureOutput(context);
  const root = await directory(context);
  const { privateKeyPem } = generateSigningKey();
  const keyFile = join(root, "test.key");
  await writeFile(keyFile, privateKeyPem);
  const external = join(await directory(context), "external-installer");
  const artifact = Buffer.from("external installer");
  await writeFile(external, artifact);
  const asset = join(root, "AgenC-0.1.8-win-x64.exe");
  const manifest = join(root, "latest.yml");
  await writeFile(manifest, `version: 0.1.8\nfiles:\n  - url: AgenC-0.1.8-win-x64.exe\n    sha512: ${createHash("sha512").update(artifact).digest("base64")}\n    size: ${artifact.length}\n`);
  const sign = () => main(["sign", "--key", keyFile, "--version", "0.1.8", manifest], { projectRoot: root });
  await symlink(external, asset);
  await assert.rejects(sign(), /regular file|symlink/);
  await rm(asset);
  await mkdir(asset);
  await assert.rejects(sign(), /regular file/);
  await assert.rejects(readFile(`${manifest}.sig`), { code: "ENOENT" });
});

test("the .deb has its own channel file, which vouches only for the deb", async (context) => {
  captureOutput(context);
  const root = await directory(context);
  const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
  const keyFile = join(root, "test.key");
  await writeFile(keyFile, privateKeyPem);
  assert.equal(targetForChannelFile("latest-deb-linux.yml"), "linux-x64-deb");
  assert.equal(targetForChannelFile("latest-linux.yml"), "linux-x64");
  const entry = (file, bytes) => `  - url: ${file}\n    sha512: ${createHash("sha512").update(bytes).digest("base64")}\n    size: ${bytes.length}\n`;
  const deb = Buffer.from("deb package");
  const appImage = Buffer.from("AppImage");
  await writeFile(join(root, "AgenC-0.1.8-linux-amd64.deb"), deb);
  await writeFile(join(root, "AgenC-0.1.8-linux-x86_64.AppImage"), appImage);
  const debChannel = join(root, "latest-deb-linux.yml");
  const appImageChannel = join(root, "latest-linux.yml");
  await writeFile(debChannel, `version: 0.1.8\nfiles:\n${entry("AgenC-0.1.8-linux-amd64.deb", deb)}`);
  await writeFile(appImageChannel, `version: 0.1.8\nfiles:\n${entry("AgenC-0.1.8-linux-x86_64.AppImage", appImage)}`);
  assert.equal(await main(["sign", "--key", keyFile, "--version", "0.1.8", debChannel, appImageChannel], { projectRoot: root }), 0);
  assert.equal(await main(["verify", "--public-key", publicKeyBase64, "--version", "0.1.8", "--check-assets", debChannel, appImageChannel]), 0);
  // The signature names the file: the deb's manifest cannot be served as the AppImage's.
  const signature = await readFile(`${debChannel}.sig`, "utf8");
  assert.equal(verifyManifest("latest-linux.yml", await readFile(debChannel), signature, publicKeyBase64), false);
  // Released AppImages refuse a deb in latest-linux.yml, and the deb's file lists only the deb.
  await assert.rejects(validateReleaseManifest(appImageChannel, Buffer.from(`version: 0.1.8\nfiles:\n${entry("AgenC-0.1.8-linux-amd64.deb", deb)}`), "0.1.8"),
    /does not belong to linux-x64 /);
  await assert.rejects(validateReleaseManifest(debChannel, Buffer.from(`version: 0.1.8\nfiles:\n${entry("AgenC-0.1.8-linux-x86_64.AppImage", appImage)}`), "0.1.8"),
    /does not belong to linux-x64-deb/);
  await assert.rejects(validateReleaseManifest(debChannel, Buffer.from(`version: 0.1.8\nfiles:\n${entry("AgenC-0.1.8-linux-amd64.deb", Buffer.from("other"))}`), "0.1.8"),
    /size does not match|SHA-512 does not match/);
  await writeFile(join(root, "AgenC-0.1.8-linux-amd64.deb"), "deb packagE");
  await assert.rejects(main(["verify", "--public-key", publicKeyBase64, "--version", "0.1.8", "--check-assets", debChannel]), /SHA-512 does not match/);
});
