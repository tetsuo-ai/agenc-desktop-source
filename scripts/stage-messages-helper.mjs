import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { smokeTor, stageTor, torRelease, verifyTor } from "./stage-tor.mjs";
import { MESSAGES_NOTICES } from "./legal-files.mjs";

const require = createRequire(import.meta.url);
const { checkedBytes, checkArcTarget, publicDescriptor } = require("./messages-pilot.ts");
const project = resolve(import.meta.dirname, "..");
const hash = data => createHash("sha256").update(data).digest("hex");
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const maxArc = 200 * 1024 * 1024, maxNotices = 16 * 1024 * 1024;

function pinned(path, digest, limit, mode) {
  let data;
  try {
    data = checkedBytes(path, null, limit);
  } catch {
    throw Error(`The Messages file ${basename(path)} is missing, unsafe or the wrong size.`);
  }
  if (hash(data) !== digest) throw Error(`The Messages file ${basename(path)} differs from its SHA-256 pin.`);
  if (mode && stat(path)?.nlink !== 1) throw Error("Unexpected link to an installed Messages file.");
  if (mode && (stat(path)?.mode & 0o7777) !== mode)
    throw Error(`The Messages file ${basename(path)} must have mode 0${mode.toString(8)}.`);
  return data;
}

export function messagesTarget({ electronPlatformName, arch, targets, outDir }) {
  // prepare-snap builds a directory in dist/snap and assembles the snap itself.
  if (targets?.some(t => t.name === "snap") || basename(outDir ?? "") === "snap") return "snap";
  const cpu = typeof arch === "string" ? arch : require("builder-util").Arch[arch];
  return `${electronPlatformName}-${cpu}`;
}

export function messagesRelease(root, target, log) {
  const release = arcRelease(root, target, log);
  return release && { ...release, tor: torRelease(root, target, release.relay) };
}

// The separate headless bot takes ARC alone.
export function arcRelease(root, target, log = () => {}) {
  let pin;
  try {
    pin = JSON.parse(readFileSync(join(root, "packaging/messages-helper.json"), "utf8"));
  } catch {
    throw Error("Provide a readable packaging/messages-helper.json file.");
  }
  if (pin?.schemaVersion !== 1 || typeof pin.ship !== "boolean") throw Error("Check the Messages release switch.");
  if (!pin.ship || !["darwin-arm64", "linux-x64"].includes(target)) return null;
  const input = join(root, "vendor/messages", target);
  if (stat(join(root, ".public-source")) && !stat(join(input, "arc")) && !stat(join(input, MESSAGES_NOTICES))) {
    log("This public source copy has no Messages helper, so the app will omit Messages.");
    return null;
  }
  const expected = pin.unsigned?.[target];
  if (![expected?.buildSha256, expected?.noticesSha256, expected?.descriptorSha256].every(value => /^[0-9a-f]{64}$/.test(value)))
    throw Error(`Provide all three Messages SHA-256 pins for ${target}.`);
  const raw = pinned(join(root, "packaging/messages-relay.txt"), expected.descriptorSha256, 4096);
  // ARC settings omit the final LF printed by arcd. Pin the source before removing it.
  const relay = publicDescriptor(raw.at(-1) === 10 ? raw : Buffer.concat([raw, Buffer.from("\n")]));
  return { input, relay, raw, expected, source: pin.source, triple: pin.targets?.[target],
    notices: expected.noticesSha256, pins: { arc: expected.buildSha256, descriptor: hash(relay) } };
}

// Use the loader's dynamic table, including on stripped executables. Never run arc or ldd.
function checkLinux(bytes) {
  const invalid = () => Error("Cannot read the Messages helper's ELF dependencies and version needs.");
  const u16 = at => bytes.readUInt16LE(at);
  const u32 = at => bytes.readUInt32LE(at);
  const u64 = at => {
    const n = Number(bytes.readBigUInt64LE(at));
    if (!Number.isSafeInteger(n)) throw invalid();
    return n;
  };
  const loads = [], needed = [];
  let dynamic, strings, size, needs, count;
  if (u16(54) !== 56 || u16(56) > 1024) throw invalid();
  for (let i = 0, at = u64(32); i < u16(56); i++, at += 56) {
    const offset = u64(at + 8), address = u64(at + 16), length = u64(at + 32);
    if (offset + length > bytes.length) throw invalid();
    if (u32(at) === 1) loads.push({ offset, address, length });
    if (u32(at) === 3 && bytes.toString("utf8", offset, offset + length) !== "/lib64/ld-linux-x86-64.so.2\0")
      throw Error("The Messages helper needs an unsupported Linux loader.");
    if (u32(at) !== 2) continue;
    if (dynamic) throw invalid();
    dynamic = true;
    for (let p = offset; ; p += 16) {
      if (p + 16 > offset + length) throw invalid();
      const tag = u64(p), value = u64(p + 8);
      if (!tag) break;
      if (tag === 1) needed.push(value); // DT_NEEDED
      if (tag === 5) strings = value;
      if (tag === 10) size = value;
      if (tag === 0x6ffffffe) needs = value; // DT_VERNEED
      if (tag === 0x6fffffff) count = value;
    }
  }
  function file(address, size) {
    const load = loads.find(l => address >= l.address && address - l.address + size <= l.length);
    if (!load) throw invalid();
    return load.offset + (address - load.address);
  }
  const start = file(strings, size);
  function name(index) {
    const end = bytes.indexOf(0, start + index);
    if (end < 0 || end >= start + size) throw invalid();
    return bytes.toString("utf8", start + index, end);
  }
  const libs = needed.map(name);
  if (libs.some(lib => !["libc.so.6", "libm.so.6", "libgcc_s.so.1", "ld-linux-x86-64.so.2"].includes(lib)))
    throw Error("The Messages helper needs an unsupported Linux library.");
  if (!count || count > libs.length) throw invalid();
  let glibc = false;
  for (let i = 0; i < count; i++) {
    const entry = file(needs, 16);
    if (u16(entry) !== 1 || !u16(entry + 2) || !libs.includes(name(u32(entry + 4)))) throw invalid();
    let aux = needs + u32(entry + 8);
    for (let j = 0; j < u16(entry + 2); j++) {
      const row = file(aux, 16);
      const version = name(u32(row + 8));
      // Packed relative relocations are supported since glibc 2.36.
      if (version.startsWith("GLIBC_") && version !== "GLIBC_ABI_DT_RELR") {
        const match = /^GLIBC_(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version);
        if (!match || +match[1] !== 2 || +match[2] > 38 || (+match[2] === 38 && +match[3] > 0))
          throw Error("The Messages helper must work with glibc 2.38.");
        glibc = true;
      }
      const next = u32(row + 12);
      if (!!next !== (j + 1 < u16(entry + 2))) throw invalid();
      aux += next;
    }
    const next = u32(entry + 12);
    if (!!next !== (i + 1 < count)) throw invalid();
    needs += next;
  }
  if (!glibc) throw invalid();
}

/** Both packagers check the same bounded files, native target, loader and glibc floor before writing anything. */
export function readMessagesBinaries({ input, pins, notices: noticesHash }, target) {
  if (!stat(input)?.isDirectory()) throw Error(`Provide the Messages helper and notices in vendor/messages/${target}.`);
  const arc = pinned(join(input, "arc"), pins.arc, maxArc);
  const notices = pinned(join(input, MESSAGES_NOTICES), noticesHash, maxNotices);
  checkArcTarget(arc, ...target.split("-"));
  if (target === "linux-x64") {
    try { checkLinux(arc); } catch (error) {
      if (error instanceof RangeError) throw Error("The Messages helper has an invalid ELF header.");
      throw error;
    }
  }
  return { arc, notices };
}

export function stageMessagesHelper({ projectRoot = project, resourcesDirectory, target, identity }) {
  return stageHelper(messagesRelease(projectRoot, target), resourcesDirectory, target, identity);
}

function stageHelper(release, resourcesDirectory, target, identity) {
  if (!release) return null;
  if (target === "darwin-arm64" && identity)
    throw Error("Developer ID signing would change the pinned Messages helper bytes.");
  const { relay, pins } = release;
  const { arc, notices } = readMessagesBinaries(release, target);
  const dest = join(resourcesDirectory, "agenc-messages");
  const legal = join(resourcesDirectory, "legal");
  if (stat(dest) || stat(join(legal, MESSAGES_NOTICES))) throw Error("The Messages destination already exists.");
  if (!stat(resourcesDirectory)?.isDirectory() || !stat(legal)?.isDirectory())
    throw Error("Messages needs the app's resources and legal folders.");
  mkdirSync(dest, { mode: 0o755 });
  for (const [file, bytes, mode] of [[join(dest, "arc"), arc, 0o755], [join(dest, "relay.txt"), relay, 0o644],
    [join(legal, MESSAGES_NOTICES), notices, 0o644]]) {
    writeFileSync(file, bytes, { mode, flag: "wx" });
    chmodSync(file, mode);
  }
  return pins;
}

const nativeFile = /(?:^|\/)(?:messages-assets|agenc-messages|agenc-tor|tor(?:\.json)?|arc|relay\.txt|ARC-LICENSES\.txt)$/i;
const entry = /(?:^|\/)(?:messages\.(?:cjs|html)|assets\/messages-[^/]+)$/i;

// Inspect the archive too. A stale shell can still offer the button with no helper on disk.
function checkArchive(resources, pins) {
  const asar = require("@electron/asar");
  const path = join(resources, "app.asar");
  asar.uncache(path);
  if (!stat(path)?.isFile()) throw Error("Messages verification needs the packaged app archive.");
  const names = asar.listPackage(path).map(name => name.replaceAll("\\", "/").replace(/^\//, ""));
  const unexpected = () => Error("The packaged Messages entries do not match the release switch.");
  for (const name of names) {
    if (nativeFile.test(name) || (!pins && entry.test(name))) throw unexpected();
    if (!pins && /^out\/.*\.[cm]?js$/.test(name) &&
        /agenc:messages|["'`]messages:(?:request|update|palette)["'`]|agenc-messages|agenc-tor|tor-expert-bundle-/.test(asar.extractFile(path, name)))
      throw unexpected();
  }
  if (!pins) return null;
  for (const file of ["main/index.js", "preload/index.cjs", "preload/messages.cjs", "renderer/messages.html"])
    if (!names.includes("out/" + file)) throw unexpected();
  const page = asar.extractFile(path, "out/renderer/messages.html").toString();
  const assets = [...page.matchAll(/(?:src|href)="\.\/(assets\/messages-[^"]+)"/g)];
  if (!assets.length || assets.some(([, file]) => !names.includes("out/renderer/" + file))) throw unexpected();
  const main = asar.extractFile(path, "out/main/index.js");
  if (!main.includes(pins.arc) || !main.includes(pins.descriptor) || !main.includes("agenc-messages") ||
      !asar.extractFile(path, "out/preload/index.cjs").includes("agenc:messagesOpen")) throw unexpected();
  return main;
}

export async function stagePackagedMessages(options) {
  const { projectRoot = project, resourcesDirectory, target, identity } = options;
  const release = messagesRelease(projectRoot, target);
  const pins = stageHelper(release, resourcesDirectory, target, identity);
  if (release?.tor) await stageTor(options);
  verifyMessagesHelper(options);
  return pins;
}

export function verifyMessagesHelper(options) {
  const { projectRoot = project, resourcesDirectory, target } = options;
  const release = messagesRelease(projectRoot, target);
  const dest = join(resourcesDirectory, "agenc-messages");
  const legal = join(resourcesDirectory, "legal");
  const notices = join(legal, MESSAGES_NOTICES);
  const unpacked = join(resourcesDirectory, "app.asar.unpacked");
  const loose = stat(unpacked) ? readdirSync(unpacked, { recursive: true }) : [];
  if (loose.some(file => nativeFile.test(file) || entry.test(file)) || (!release && (stat(dest) || stat(notices))))
    throw Error("Unexpected Messages files in the packaged app.");
  if (release) {
    const dir = stat(dest);
    if (!dir?.isDirectory() || dir.mode & 0o022 || readdirSync(dest).length !== 2 || !stat(legal)?.isDirectory())
      throw Error("Check the installed Messages and legal folders.");
    pinned(join(dest, "arc"), release.pins.arc, maxArc, 0o755);
    pinned(join(dest, "relay.txt"), release.pins.descriptor, 4096, 0o644);
    pinned(notices, release.notices, maxNotices, 0o644);
  }
  const main = checkArchive(resourcesDirectory, release?.pins);
  verifyTor(options, release?.tor ? main : null);
  if (release?.tor && options.smoke) smokeTor(options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [resourcesDirectory, target = "linux-x64", ...extra] = process.argv.slice(2);
    if (!resourcesDirectory || extra.length || !["linux-x64", "darwin-arm64", "darwin-x64"].includes(target))
      throw Error("Provide the installed resources directory and the Desktop target.");
    verifyMessagesHelper({ resourcesDirectory, target, smoke: true });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
