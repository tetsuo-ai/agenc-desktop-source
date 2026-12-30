// Tor Expert Bundle 16.0.4. The archive pins come from the two distributions
// checked with Tor Browser Developers key EF6E286DDA85EA2A4BA7DE684E2C6E8793298290.
// Only the files below can leave the archive. No tar path is used as a destination.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { entriesSync } from "tar";

const { checkedBytes } = createRequire(import.meta.url)("./messages-pilot.ts");
const project = resolve(import.meta.dirname, "..");
const targets = {
  "linux-x64": { slug: "linux-x86_64", names: ["tor", "libevent-2.1.so.7", "libcrypto.so.3", "libssl.so.3"] },
  "darwin-arm64": { slug: "macos-aarch64", names: ["tor", "libevent-2.1.7.dylib"] },
};
const megabyte = 1024 * 1024;
const notices = "LICENSES.txt";
const thirdParty = "THIRD-PARTY-LICENSES.txt";
const heading = "Tor Expert Bundle ";
const stat = file => lstatSync(file, { throwIfNoEntry: false });
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const mode = name => name === "tor" ? 0o755 : 0o644;
const manifest = ({ version, files }) => Buffer.from(JSON.stringify({ version, files }, null, 2) + "\n");

function read(file, limit) {
  try {
    return checkedBytes(file, null, limit);
  } catch {
    throw Error(`The Tor input ${basename(file)} is missing, unsafe or the wrong size.`);
  }
}

function check(bytes, pin, name) {
  if (bytes.length !== pin.bytes || sha256(bytes) !== pin.sha256)
    throw Error(`The Tor file ${name} differs from its size or SHA-256 pin.`);
  return bytes;
}

function exactKeys(object, names) {
  return object && Object.keys(object).length === names.length && names.every(name => Object.hasOwn(object, name));
}

// The relay has already passed publicDescriptor's ordered field checks.
export function torRelease(root, target, relay) {
  const config = JSON.parse(read(join(root, "packaging/tor.json"), 16384));
  if (config.ship !== relay.includes("\nonion-endpoint="))
    throw Error("Set ship in packaging/tor.json together with both onion fields in the Messages relay.");
  if (!config.ship) return null;
  const { version, files } = readTorPin(root, target, config);
  return { version, files };
}

export function readTorPin(root, target, config) {
  const valid = (value, limit) => Number.isSafeInteger(value?.bytes) && value.bytes > 0 && value.bytes <= limit &&
    typeof value.sha256 === "string" && /^[a-f0-9]{64}$/.test(value.sha256);
  const files = (table, names) => exactKeys(table, names) && names.every(name =>
    valid(table[name], 16 * megabyte) && exactKeys(table[name], ["sha256", "bytes"]));
  try {
    const { names, slug } = targets[target];
    const pin = (config ?? JSON.parse(read(join(root, "packaging/tor.json"), 16384)))[target];
    const url = `https://dist.torproject.org/torbrowser/16.0.4/tor-expert-bundle-${slug}-16.0.4.tar.gz`;
    const mac = target === "darwin-arm64";
    if (pin.version === "0.4.9.18" && pin.archive.url === url && valid(pin.archive, 40 * megabyte) &&
        exactKeys(pin.archive, ["url", "sha256", "bytes", ...(mac ? ["files"] : [])]) &&
        (!mac || files(pin.archive.files, names)) && files(pin.files, [...names, notices])) return pin;
  } catch { /* Report a single pin error before contacting a host. */ }
  throw Error(`Invalid Tor pin for ${target} in packaging/tor.json.`);
}

async function download({ url, bytes }) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120000) });
  const length = response.headers.get("content-length");
  if (response.status !== 200 || !response.body || (length !== null && Number(length) !== bytes))
    throw Error("Unexpected Tor download response.");
  const data = Buffer.alloc(bytes);
  let offset = 0;
  for await (const chunk of response.body) {
    if (offset + chunk.length > bytes) throw Error("Oversized Tor download.");
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data.subarray(0, offset);
}

async function inputs(root, target, pin, archivePath = process.env.AGENC_TOR_ARCHIVE) {
  const { archive, files } = pin;
  const data = archivePath == null ? await download(archive) : read(archivePath, archive.bytes);
  check(data, archive, basename(archive.url));
  const result = new Map();
  const names = targets[target].names;
  const raw = archive.files ?? files;
  const tar = gunzipSync(data, { maxOutputLength: 128 * megabyte });
  for (const entry of entriesSync(tar, { strict: true })) {
    const name = names.find(file => entry.path === "tor/" + file);
    if (!name) continue;
    if (result.has(name) || entry.type !== "File" || entry.size !== raw[name].bytes)
      throw Error(`Invalid Tor archive member ${name}.`);
    result.set(name, check(entry.bytes(), raw[name], name));
  }
  if (result.size !== names.length) throw Error("Missing Tor archive member.");
  result.set(notices, check(read(join(root, "packaging/tor", notices), files[notices].bytes), files[notices], notices));
  return result;
}

function signCommand(run, ...args) {
  const result = run("/usr/bin/codesign", args, { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
  if (result.error || result.status !== 0) throw Error(`Tor code signing failed for ${basename(args.at(-1))}.`);
  return result;
}

function checkMac(folder, run) {
  for (const name of targets["darwin-arm64"].names) {
    const file = join(folder, name);
    signCommand(run, "--verify", "--strict", "--all-architectures", file);
    const info = signCommand(run, "--display", "--verbose=4", file).stderr;
    const entitlements = signCommand(run, "--display", "--entitlements", "-", file).stdout;
    if (!/^CodeDirectory .*flags=0x2\(adhoc\)(?:\s|$)/m.test(info) || !/^Signature=adhoc$/m.test(info) || entitlements !== "")
      throw Error(`Tor needs an ad hoc signature without entitlements or hardened runtime on ${name}.`);
  }
}

function write(file, data, permissions = 0o644) {
  writeFileSync(file, data, { mode: permissions, flag: "wx" });
  chmodSync(file, permissions);
}

async function prepare(folder, pin, { projectRoot = project, target, archivePath, codesign = spawnSync }) {
  const data = await inputs(projectRoot, target, pin, archivePath);
  for (const [name, bytes] of data) write(join(folder, name), bytes, mode(name));
  if (target === "darwin-arm64") {
    // Desktop's ad hoc signing pass seals Resources as data. Sign the nested
    // code first. Signing changes both hashes, so compare the result too.
    for (const name of ["libevent-2.1.7.dylib", "tor"])
      signCommand(codesign, "--force", "--sign", "-", "--timestamp=none", join(folder, name));
    checkMac(folder, codesign);
  }
  return data.get(notices);
}

// Use the same allowlist for a folder and named members read from an installer.
export function checkTorFiles(pin, members, take) {
  const expected = [...Object.keys(pin.files), "manifest.json"];
  if (members.length !== expected.length || expected.some(name => !members.includes(name)))
    throw Error("Missing or unexpected Tor folder contents.");
  for (const [name, file] of Object.entries(pin.files)) check(take(name, file.bytes), file, name);
  if (!take("manifest.json", 16384).equals(manifest(pin))) throw Error("The Tor manifest changed.");
}

function checkFolder(folder, pin) {
  const dir = stat(folder);
  if (!dir?.isDirectory() || dir.mode & 0o022) throw Error("Missing or unsafe Tor folder.");
  checkTorFiles(pin, readdirSync(folder), (name, limit) => {
    const path = join(folder, name);
    const info = stat(path);
    if (!info?.isFile() || info.nlink !== 1 || (info.mode & 0o7777) !== mode(name))
      throw Error(`Missing or unsafe Tor file ${name}.`);
    return read(path, limit);
  });
}

function licenseList(resources) {
  const legal = join(resources, "legal");
  if (!stat(legal)?.isDirectory()) throw Error("Missing Tor license folder.");
  return join(legal, thirdParty);
}

export async function stageTor(options) {
  const { projectRoot = project, resourcesDirectory: resources, target } = options;
  const pin = readTorPin(projectRoot, target);
  const dest = join(resources, "agenc-tor");
  if (stat(dest)) throw Error("The Tor destination already exists.");
  if (!stat(resources)?.isDirectory()) throw Error("Missing Tor resources directory.");
  const list = licenseList(resources);
  const base = read(list, 64 * megabyte);
  if (base.includes(heading)) throw Error("Tor notices already exist.");
  const work = mkdtempSync(join(resources, ".tor-"));
  try {
    const doc = await prepare(work, pin, options);
    write(join(work, "manifest.json"), manifest(pin));
    chmodSync(work, 0o755);
    checkFolder(work, pin);
    // Replace only the packed copy. The no-window archive reuses build/legal.
    const extra = join(work, thirdParty);
    write(extra, Buffer.concat([base, Buffer.from("\n"), doc]));
    renameSync(extra, list);
    renameSync(work, dest);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// main is the compiled Messages entry from app.asar, or null when Messages is off.
export function verifyTor({ projectRoot = project, resourcesDirectory: resources, target, codesign = spawnSync }, main) {
  const dest = join(resources, "agenc-tor");
  const list = join(resources, "legal", thirdParty);
  if (!main) {
    if (stat(dest) || (stat(list) && read(list, 64 * megabyte).includes(heading)))
      throw Error("Unexpected Tor files in this app.");
    return;
  }
  const pin = readTorPin(projectRoot, target);
  checkFolder(dest, pin);
  checkTorNoticesAndPins(pin, read(licenseList(resources), 64 * megabyte), main);
  if (target === "darwin-arm64") checkMac(dest, codesign);
}

export function checkTorNoticesAndPins(pin, legal, main) {
  const start = legal.length - pin.files[notices].bytes;
  if (start < 2 || legal[start - 1] !== 10 || legal.indexOf(heading) !== start)
    throw Error("Missing or repeated Tor license section.");
  check(legal.subarray(start), pin.files[notices], thirdParty);
  const compiled = Object.entries(pin.files).flatMap(([name, file]) => [name, file.sha256, String(file.bytes)]);
  if (![pin.version, "agenc-tor", ...compiled].every(value => main.includes(value)))
    throw Error("The compiled app lacks the Tor release pins.");
}

// Run only after verifying the installed bytes. Use a regular torrc. This
// build rejects /dev/null. No listener, network, user config or host Tor.
export function smokeTor({ projectRoot = project, resourcesDirectory, target }, run = spawnSync) {
  const { version } = readTorPin(projectRoot, target);
  const folder = resolve(resourcesDirectory, "agenc-tor");
  const home = mkdtempSync(join(tmpdir(), "agenc-tor-check-"));
  try {
    // glibc expands the literal token relative to tor. A colon in an
    // installation path must never introduce a second search directory.
    const env = { HOME: home, ...(target === "linux-x64" && { LD_LIBRARY_PATH: "$ORIGIN" }) };
    const torrc = join(home, "torrc");
    write(torrc, "DisableNetwork 1\nSocksPort 0\n", 0o600);
    const invoke = (args, expected) => {
      const result = run(join(folder, "tor"), args, {
        cwd: home, env, timeout: 15000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      });
      if (result.error || result.status !== 0 || !result.stdout.includes(expected))
        throw Error(`Tor ${args[0]} failed for ${target}.`);
    };
    invoke(["--version"], `Tor version ${version} (`);
    invoke(["--verify-config", "-f", torrc, "--DataDirectory", join(home, "data")], "Configuration was valid");
  } finally { rmSync(home, { recursive: true, force: true }); }
}

// On a Mac, print a candidate to review before compiling Desktop. Never modify
// a source pin or approve freshly signed bytes in a packaging hook.
async function macCandidate() {
  const target = "darwin-arm64";
  const pin = readTorPin(project, target);
  const resourcesDirectory = mkdtempSync(join(tmpdir(), "agenc-tor-"));
  const folder = join(resourcesDirectory, "agenc-tor");
  try {
    mkdirSync(folder);
    await prepare(folder, pin, { target });
    smokeTor({ resourcesDirectory, target });
    for (const name of targets[target].names) {
      const bytes = read(join(folder, name), 16 * megabyte);
      pin.files[name] = { sha256: sha256(bytes), bytes: bytes.length };
    }
    const candidate = JSON.parse(read(join(project, "packaging/tor.json"), 16384));
    candidate[target] = pin;
    console.log(JSON.stringify(candidate, null, 2));
  } finally { rmSync(resourcesDirectory, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] !== "--mac-pins" || process.platform !== "darwin")
    throw Error("Run node scripts/stage-tor.mjs --mac-pins on the Mac release host.");
  macCandidate().catch(error => { console.error(error.message); process.exitCode = 1; });
}
