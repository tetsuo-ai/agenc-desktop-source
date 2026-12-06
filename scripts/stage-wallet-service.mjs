#!/usr/bin/env node
/**
 * The Market's wallet service in a packaged app.
 *
 * The wallet service holds the keys and builds every marketplace
 * transaction, so a packaged app ships exactly one build of it, named by its
 * checksum in packaging/wallet-service.json together with the client compiled
 * into the app (src/vendor/agenc-wallet): both must come from the same wallet
 * build, at the same agenc-protocol commit. electron-builder's after-pack hook
 * stages it as <resources>/agenc-wallet/service.mjs, where marketBoot.ts looks
 * for it, with a record of what it is beside it. While the pin says
 * "ship": false nothing is staged, and a packaged app says Market is not
 * included, as before.
 *
 *   node scripts/stage-wallet-service.mjs --pin [--ship] [--revision <n>] [--allow-dirty]
 *       write the pin from vendor/agenc-wallet-service.mjs (built by
 *       `npm run vendor:wallet:service` from AGENC_PROTOCOL_DIR) and the
 *       vendored client, naming the protocol commit they came from and the
 *       marketplace revision they are built for
 *   node scripts/stage-wallet-service.mjs --check
 *       fail unless the pin, the bundle and the vendored client agree
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const WALLET_SERVICE_PIN = "packaging/wallet-service.json";
export const WALLET_SERVICE_BUNDLE = "vendor/agenc-wallet-service.mjs";
export const WALLET_CLIENT_MANIFEST = "src/vendor/agenc-wallet/VENDORED.json";
/** Where marketBoot.ts finds the service in a packaged app (resolveMarketService). */
export const WALLET_SERVICE_DIRECTORY = "agenc-wallet";
export const WALLET_SERVICE_FILE = "service.mjs";
export const WALLET_SERVICE_RECORD = "service.json";
/** The bundle is about 5 MiB; anything far larger is not it. */
export const MAX_SERVICE_BYTES = 64 * 1024 * 1024;
/** What the bundle is built from in agenc-protocol: a change there is a different service. */
export const WALLET_SOURCE_PATHS = ["packages/agenc-wallet", "packages/agenc-worker", "packages/sdk-ts/src", "packages/protocol"];

const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateWalletServicePin(pin) {
  const fail = (why) => {
    throw new Error(`${WALLET_SERVICE_PIN}: ${why}`);
  };
  if (!isObject(pin)) fail("not an object");
  if (pin.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (pin.package !== "@tetsuo-ai/agenc-wallet") fail("package must be @tetsuo-ai/agenc-wallet");
  if (typeof pin.version !== "string" || pin.version.length === 0) fail("version is missing");
  if (!Number.isSafeInteger(pin.surfaceRevision) || pin.surfaceRevision < 1) fail("surfaceRevision must be a positive integer");
  if (typeof pin.ship !== "boolean") fail("ship must be true or false");
  if (!isObject(pin.source) || typeof pin.source.repository !== "string" || !COMMIT.test(pin.source.commit ?? "")) {
    fail("source must name the repository and a full commit");
  }
  if (
    !isObject(pin.bundle) ||
    !SHA256.test(pin.bundle.sha256 ?? "") ||
    !Number.isSafeInteger(pin.bundle.bytes) ||
    pin.bundle.bytes <= 0 ||
    pin.bundle.bytes > MAX_SERVICE_BYTES
  ) {
    fail("bundle must give its sha256 and its size");
  }
  if (!isObject(pin.client) || Object.keys(pin.client).length === 0 || !Object.values(pin.client).every((hash) => SHA256.test(String(hash)))) {
    fail("client must list every vendored client file by its sha256");
  }
  return pin;
}

export function readWalletServicePin(projectRoot) {
  return validateWalletServicePin(JSON.parse(readFileSync(join(projectRoot, WALLET_SERVICE_PIN), "utf8")));
}

/** A plain file, not a link, of a size a service bundle can have. */
function readPlainFile(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_SERVICE_BYTES) throw new Error(`${path} is not a plain file of a usable size`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Check that the pin, the built bundle and the vendored client agree. Returns the bundle's bytes. */
export function verifyWalletService({ projectRoot, pin }) {
  const bundlePath = join(projectRoot, WALLET_SERVICE_BUNDLE);
  if (!existsSync(bundlePath)) {
    throw new Error(
      `no wallet service at ${WALLET_SERVICE_BUNDLE}: run "npm run vendor:wallet:service" with AGENC_PROTOCOL_DIR at agenc-protocol ${pin.source.commit}`,
    );
  }
  const bytes = readPlainFile(bundlePath);
  if (bytes.length !== pin.bundle.bytes || sha256(bytes) !== pin.bundle.sha256) {
    throw new Error(`${WALLET_SERVICE_BUNDLE} is not the build ${WALLET_SERVICE_PIN} pins (${pin.bundle.sha256.slice(0, 12)})`);
  }
  const manifest = JSON.parse(readFileSync(join(projectRoot, WALLET_CLIENT_MANIFEST), "utf8"));
  if (manifest.package !== pin.package || manifest.version !== pin.version || !isDeepStrictEqual(manifest.files, pin.client)) {
    throw new Error("the vendored wallet client is not the one this service was built with: vendor both from the same agenc-protocol commit");
  }
  return bytes;
}

/**
 * Put the pinned service where a packaged app looks for it, with a record of
 * what it is. Nothing is staged, and null is returned, while the pin says it
 * does not ship.
 */
export function stageWalletService({ projectRoot, resourcesDirectory }) {
  const pin = readWalletServicePin(projectRoot);
  if (!pin.ship) return null;
  if (typeof resourcesDirectory !== "string" || !isAbsolute(resourcesDirectory)) {
    throw new Error("the resources directory must be an absolute path");
  }
  const bytes = verifyWalletService({ projectRoot, pin });
  const destination = join(resourcesDirectory, WALLET_SERVICE_DIRECTORY);
  mkdirSync(destination, { recursive: true, mode: 0o755 });
  const file = join(destination, WALLET_SERVICE_FILE);
  writeFileSync(file, bytes, { mode: 0o644 });
  const record = {
    package: pin.package,
    version: pin.version,
    surfaceRevision: pin.surfaceRevision,
    source: pin.source,
    sha256: pin.bundle.sha256,
    bytes: pin.bundle.bytes,
  };
  writeFileSync(join(destination, WALLET_SERVICE_RECORD), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 });
  return { file, sha256: pin.bundle.sha256, surfaceRevision: pin.surfaceRevision };
}

/** The commit of the agenc-protocol checkout the bundle was built from, and whether its wallet sources have changes. */
export function protocolSource(protocolDir) {
  // No optional locks: reading the checkout must never write to it.
  const git = (...args) => spawnSync("git", ["--no-optional-locks", "-C", protocolDir, ...args], { encoding: "utf8" });
  const head = git("rev-parse", "HEAD");
  if (head.status !== 0) throw new Error(`${protocolDir} is not a git checkout`);
  const status = git("status", "--porcelain", "--", ...WALLET_SOURCE_PATHS);
  return { commit: head.stdout.trim(), dirty: status.status !== 0 || status.stdout.trim().length > 0 };
}

/** Write the pin from the built bundle, the vendored client and the protocol commit they came from. */
export function writeWalletServicePin({ projectRoot, protocolDir, ship, surfaceRevision, allowDirty = false }) {
  const source = protocolSource(protocolDir);
  if (source.dirty && !allowDirty) {
    throw new Error(`${protocolDir} has changes in the packages the service is built from: commit them, or pass --allow-dirty for a build you will not ship`);
  }
  const bytes = readPlainFile(join(projectRoot, WALLET_SERVICE_BUNDLE));
  const manifest = JSON.parse(readFileSync(join(projectRoot, WALLET_CLIENT_MANIFEST), "utf8"));
  const pin = validateWalletServicePin({
    schemaVersion: 1,
    package: manifest.package,
    version: manifest.version,
    surfaceRevision,
    ship,
    source: { repository: "tetsuo-ai/agenc-protocol", commit: source.commit },
    bundle: { sha256: sha256(bytes), bytes: bytes.length },
    client: manifest.files,
  });
  writeFileSync(join(projectRoot, WALLET_SERVICE_PIN), `${JSON.stringify(pin, null, 2)}\n`);
  return pin;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  try {
    if (args.includes("--pin")) {
      const protocolDir = resolve(process.env.AGENC_PROTOCOL_DIR ?? join(projectRoot, "..", "agenc-protocol"));
      const at = args.indexOf("--revision");
      let surfaceRevision = at === -1 ? undefined : Number(args[at + 1]);
      if (surfaceRevision === undefined && existsSync(join(projectRoot, WALLET_SERVICE_PIN))) {
        surfaceRevision = JSON.parse(readFileSync(join(projectRoot, WALLET_SERVICE_PIN), "utf8")).surfaceRevision;
      }
      const pin = writeWalletServicePin({
        projectRoot,
        protocolDir,
        ship: args.includes("--ship"),
        surfaceRevision,
        allowDirty: args.includes("--allow-dirty"),
      });
      process.stdout.write(
        `stage-wallet-service: pinned ${pin.bundle.sha256.slice(0, 12)} from agenc-protocol ${pin.source.commit.slice(0, 9)} for revision ${pin.surfaceRevision}, ship ${pin.ship}\n`,
      );
    } else if (args.includes("--check")) {
      const pin = readWalletServicePin(projectRoot);
      verifyWalletService({ projectRoot, pin });
      process.stdout.write(`stage-wallet-service: the bundle and the vendored client are the pinned build ${pin.bundle.sha256.slice(0, 12)}, ship ${pin.ship}\n`);
    } else {
      process.stderr.write("usage: stage-wallet-service.mjs --pin [--ship] [--revision <n>] [--allow-dirty] | --check\n");
      process.exitCode = 2;
    }
  } catch (error) {
    process.stderr.write(`stage-wallet-service: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
