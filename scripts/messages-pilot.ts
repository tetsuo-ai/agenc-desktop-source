import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Plugin } from "vite";

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const unsafe = () => Error("Unsafe Messages input.");
const invalid = () => Error("Provide a public, pinned ARC onboarding descriptor.");

// The shell and inbox share the main entry. Check compiled IPC as well as dedicated file names.
export const excludeMessages: Plugin = {
  name: "agenc:exclude-messages",
  apply: "build",
  enforce: "post",
  generateBundle(_output, bundle) {
    for (const item of Object.values(bundle)) {
      if (/^(?:messages-assets\/|messages\.(?:html|cjs)$|assets\/messages-)/.test(item.fileName) ||
          (item.type === "chunk" && /agenc:messages(?:Open|Count)|["'`]messages:(?:request|update)["'`]/.test(item.code)))
        throw Error("Unexpected private Messages output in a standard build.");
    }
  },
};

function directory(path: string, privateMode = false) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & (privateMode ? 0o077 : 0o022))
    throw unsafe();
}

// Check the opened file and cap the read even if the input changes during staging.
export function checkedBytes(path: string, mode: number | null, max: number) {
  if (!lstatSync(path).isFile()) throw unsafe();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (mode !== null && (stat.uid !== process.getuid?.() || stat.nlink !== 1 ||
        (stat.mode & 0o7777) !== mode)) || stat.size < 1 || stat.size > max) throw unsafe();
    const bytes = Buffer.alloc(stat.size);
    let at = 0;
    while (at < bytes.length) {
      const n = readSync(fd, bytes, at, bytes.length - at, null);
      if (!n) throw unsafe();
      at += n;
    }
    if (fstatSync(fd).size !== bytes.length) throw Error("Unexpected Messages input.");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function pinned(path: string, hash: string, mode: number, max: number) {
  const bytes = checkedBytes(path, mode, max);
  if (sha256(bytes) !== hash) throw Error("Unexpected Messages input.");
  return bytes;
}

// Check the reviewed helper's native executable header without running it. Desktop ships thin targets.
export function checkArcTarget(bytes: Buffer, platform: string, arch: string) {
  if (platform === "linux" && arch === "x64" && bytes.length >= 64 &&
      bytes.toString("hex", 0, 7) === "7f454c46020101" && [2, 3].includes(bytes.readUInt16LE(16)) &&
      bytes.readUInt16LE(18) === 62 && bytes.readBigUInt64LE(24) !== 0n) return;
  if (platform === "darwin" && (arch === "arm64" || arch === "x64") && bytes.length >= 32 &&
      bytes.readUInt32LE(0) === 0xfeedfacf && bytes.readUInt32LE(4) === (arch === "arm64" ? 0x0100000c : 0x01000007) &&
      bytes.readUInt32LE(12) === 2 && bytes.readUInt32LE(16) > 0 && bytes.readUInt32LE(20) <= bytes.length - 32) return;
  throw Error("Expected a native ARC executable for the Messages build target.");
}

// arcd print-onboarding v1. ARC also accepts *invitations* as --relay input, so allow only the
// ordered public fields. The SDK remains responsible for validating the public key itself.
export function publicDescriptor(bytes: Buffer) {
  const lines = bytes.toString("utf8").split("\n");
  function field(key: string) {
    const line = lines.shift();
    if (!line?.startsWith(key + "=")) throw invalid();
    return line.slice(key.length + 1);
  }
  function binary(key: string, length: number) {
    const value = field(key);
    const decoded = Buffer.from(value, "base64url");
    if (decoded.length !== length || decoded.toString("base64url") !== value) throw invalid();
  }
  function dns(name: string, limit: number) {
    if (name.length > limit || !name.includes(".") ||
        !name.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw invalid();
  }
  function endpoint(key: string) {
    const match = /^([^:]+):([1-9][0-9]{0,4})$/.exec(field(key));
    if (!match || Number(match[2]) > 65535) throw invalid();
    return match[1];
  }
  if (lines.shift() !== "AGENC-CHAT-CONNECT/1") throw invalid();
  binary("network-id", 32);
  dns(field("server-name"), 127);
  dns(endpoint("dns-endpoint"), 253);
  binary("dns-tls-spki-sha256", 32);
  if (lines[0]?.startsWith("onion-endpoint=")) {
    if (!/^[a-z2-7]{56}\.onion$/.test(endpoint("onion-endpoint"))) throw invalid();
    binary("onion-tls-spki-sha256", 32);
  }
  binary("account-service-public-key", 1216);
  if (lines.length !== 1 || lines[0] !== "") throw invalid();
  // arcd ends the file with LF. Desktop compares the trimmed SDK settings text.
  return bytes.subarray(0, -1);
}

type Pins = { arc: string; descriptor: string };

export function checkMessagesAssets(root: string, pins: Pins) {
  const out = join(realpathSync(root), "out");
  const assets = join(out, "main/messages-assets");
  for (const dir of [root, out, join(out, "main"), assets]) directory(dir);
  if (readdirSync(assets).length !== 2) throw unsafe();
  pinned(join(assets, "arc"), pins.arc, 0o755, 200 * 1024 * 1024);
  pinned(join(assets, "relay.txt"), pins.descriptor, 0o644, 4096);
}

// Recheck what electron-builder will copy, including the pins compiled into main. The existing
// notices hook independently verifies all three bundles against their Vite file records.
export function checkMessagesStage(root: string, pins: Pins) {
  checkMessagesAssets(root, pins);
  const out = join(root, "out");
  directory(join(out, "preload"));
  directory(join(out, "renderer"));
  for (const file of ["main/index.js", "preload/messages.cjs", "renderer/messages.html"]) {
    const stat = lstatSync(join(out, file));
    if (!stat.isFile() || !stat.size) throw unsafe();
  }
  const main = readFileSync(join(out, "main/index.js"));
  if (!main.includes(pins.arc) || !main.includes(pins.descriptor)) throw Error("Messages build pins differ.");
}

function privateInputs(root: string) {
  if (process.env.AGENC_MESSAGES_PILOT !== "1" || process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1")
    throw Error("Messages requires an isolated test build.");
  if (process.env.NODE_ENV_ELECTRON_VITE === "development" ||
      process.env.REMOTE_DEBUGGING_PORT || process.env.V8_INSPECTOR_PORT || process.env.V8_INSPECTOR_BRK_PORT)
    throw Error("Use only the test CDP build switch. Refusing debugging ports and the development server.");
  if (process.platform !== "darwin" && process.platform !== "linux") throw Error("Unsupported Messages platform.");
  directory(root);
  const project = realpathSync(root);
  const input = join(project, "build/messages-pilot");
  if (lstatSync(join(project, ".public-source"), { throwIfNoEntry: false }))
    throw Error("Messages requires a private source checkout.");
  directory(join(project, "build"));
  directory(input, true);
  return input;
}

// Require the Developer ID Application certificate under Apple's Developer ID CA.
// The Team ID comes from the independently pinned manifest, never the subject being checked.
export function verifyAppleSignature(file: string, team: string, run = spawnSync) {
  if (typeof team !== "string" || !/^[A-Z0-9]{10}$/.test(team)) throw Error("Expected an approved Apple Team ID.");
  const requirement = 'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists ' +
    'and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "' + team + '"';
  const result = run("/usr/bin/codesign", ["--verify", "--strict", "--all-architectures", "-R=" + requirement, file],
    { stdio: "ignore" });
  if (result.status !== 0 || result.error) throw Error("Messages Developer ID signature verification failed.");
}

const isHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const triples: Record<string, string> = { "darwin-arm64": "aarch64-apple-darwin", "linux-x64": "x86_64-unknown-linux-gnu" };
const maxArc = 200 * 1024 * 1024;
const maxNotice = 16 * 1024 * 1024;

/** Reconstruct the one canonical candidate from the build receipt and actual final bytes.
 * Producing it never authorizes it. Packaging independently pins all three inputs. */
function candidate(root: string, input: string, arc: Buffer, team: string | null) {
  const target = process.platform + "-" + process.arch;
  const triple = triples[target];
  if (!triple) throw Error("Unsupported Messages manifest target.");
  const pin = JSON.parse(readFileSync(join(root, "packaging/messages-helper.json"), "utf8"));
  const source = pin.source;
  if (pin.schemaVersion !== 1 || pin.ship !== false || !isDeepStrictEqual(pin.targets, triples) ||
      source?.repository !== "tetsuo-ai/agenc-relay-sdk" || !/^[a-f0-9]{40}$/.test(source.commit) ||
      !/^[a-f0-9]{40}$/.test(source.serverCommit) ||
      ![source.cargoLockSha256, source.toolchainSha256, source.licenseScriptSha256].every(isHash))
    throw Error("Invalid Messages source pin.");
  const record = JSON.parse(checkedBytes(join(input, "build.json"), 0o600, 4096).toString());
  const notices = checkedBytes(join(input, "ARC-LICENSES.txt"), 0o600, maxNotice);
  const noticesSha256 = sha256(notices);
  const built = process.platform === "darwin" ? checkedBytes(join(input, "arc.unsigned"), 0o700, maxArc) : arc;
  checkArcTarget(built, process.platform, process.arch);
  const buildSha256 = sha256(built);
  // Include the measurement in new manifests and keep older pilot receipts readable.
  const glibc = target === "linux-x64" && typeof record?.glibc === "string" && /^\d+\.\d+(?:\.\d+)?$/.test(record.glibc)
    ? { glibc: record.glibc } : {};
  const expected = { schemaVersion: 1, source, target, triple, buildSha256, noticesSha256, ...glibc };
  const reviewed = pin.unsigned?.[target];
  if (!reviewed || reviewed.buildSha256 !== buildSha256 || reviewed.noticesSha256 !== noticesSha256 ||
      !isDeepStrictEqual(record, expected) ||
      !notices.toString().startsWith(`agenc-relay-cli (${target})\nSDK ${source.commit}\nServer ${source.serverCommit}\n`))
    throw Error("Messages helper or licenses differ from the pinned build.");
  if (process.platform === "darwin") verifyAppleSignature(join(input, "arc"), team ?? "");
  else if (team !== null) throw Error("Unexpected Apple Team ID.");
  const manifest = { ...expected, sha256: sha256(arc), team };
  return { notices, team, manifest: Buffer.from(JSON.stringify(manifest, null, 2) + "\n") };
}

export function helperManifest(root: string, team: string | null) {
  const input = privateInputs(root);
  const arc = checkedBytes(join(input, "arc"), 0o700, maxArc);
  checkArcTarget(arc, process.platform, process.arch);
  return candidate(root, input, arc, team).manifest;
}

function reviewedHelper(root: string, input: string, arc: Buffer) {
  const hash = process.env.AGENC_ARC_MANIFEST_SHA256;
  // The legacy, two-pin throwaway workflow has no build records.
  if (hash === undefined && !["build.json", "helper.json", "ARC-LICENSES.txt", "arc.unsigned"].some(name =>
    lstatSync(join(input, name), { throwIfNoEntry: false }))) return null;
  if (!isHash(hash)) throw Error("Provide the approved Messages manifest digest.");
  const bytes = pinned(join(input, "helper.json"), hash, 0o600, 4096);
  const result = candidate(root, input, arc, JSON.parse(bytes.toString()).team);
  if (!bytes.equals(result.manifest)) throw Error("Unexpected Messages manifest.");
  return result;
}

/** Only a deliberate pilot build includes a native client. Neither path nor pin is read from the app environment. */
export function messagesPilot(root: string) {
  if (process.env.AGENC_MESSAGES_PILOT !== "1") return null;
  const input = privateInputs(root);
  const { AGENC_ARC_SHA256: arcHash, AGENC_RELAY_SHA256: relayHash } = process.env;
  if (!isHash(arcHash) || !isHash(relayHash)) throw Error("Provide both approved Messages SHA-256 digests.");
  const descriptor = publicDescriptor(pinned(join(input, "relay.txt"), relayHash, 0o600, 4096));
  const arc = pinned(join(input, "arc"), arcHash, 0o700, maxArc);
  checkArcTarget(arc, process.platform, process.arch);
  const review = reviewedHelper(root, input, arc);
  const pins = { arc: arcHash, descriptor: sha256(descriptor) };
  const plugin: Plugin = {
    name: "agenc:messages",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "messages-assets/arc", source: arc });
      this.emitFile({ type: "asset", fileName: "messages-assets/relay.txt", source: descriptor });
    },
    writeBundle(output) {
      if (!output.dir) throw Error("Missing Messages output directory.");
      const path = join(output.dir, "messages-assets");
      directory(path);
      for (const [file, mode] of [["arc", 0o755], ["relay.txt", 0o644]] as const) {
        const fd = openSync(join(path, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.()) throw unsafe();
          fchmodSync(fd, mode);
        } finally {
          closeSync(fd);
        }
      }
    },
  };
  return { pins, plugin, review };
}
