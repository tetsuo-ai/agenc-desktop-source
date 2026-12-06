#!/usr/bin/env node
// Bring the AgenC wallet into this app from a local agenc-protocol checkout.
//
//   node scripts/vendor-agenc-wallet.mjs             copy the client source
//   node scripts/vendor-agenc-wallet.mjs --service   also bundle the service
//   node scripts/vendor-agenc-wallet.mjs --check     fail if the copy is stale
//
// Two things come over:
//
// 1. The wallet CLIENT (types, socket client, the four agent tools) as source,
//    into src/vendor/agenc-wallet/. It has no dependencies and is compiled as
//    part of this app. It is checked in, so a diff shows exactly what changed.
// 2. The wallet SERVICE as one bundled file, vendor/agenc-wallet-service.mjs.
//    It holds the keys and builds transactions; the app runs it as a separate
//    process and never loads it. Like vendor/agenc-sdk.mjs it is a build
//    product and is not checked in.
//
// The checkout is found at AGENC_PROTOCOL_DIR, or next to this repository.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const protocolDir = path.resolve(process.env.AGENC_PROTOCOL_DIR ?? path.join(root, "..", "agenc-protocol"));
const packageDir = path.join(protocolDir, "packages", "agenc-wallet");
const clientSource = path.join(packageDir, "src", "client");
const clientTarget = path.join(root, "src", "vendor", "agenc-wallet");
const serviceTarget = path.join(root, "vendor", "agenc-wallet-service.mjs");
const manifestFile = path.join(clientTarget, "VENDORED.json");

const args = new Set(process.argv.slice(2));
const check = args.has("--check");
const withService = args.has("--service");

function fail(message) {
  process.stderr.write(`vendor-agenc-wallet: ${message}\n`);
  process.exit(1);
}

if (!existsSync(clientSource)) {
  fail(
    `no wallet package at ${packageDir}. Set AGENC_PROTOCOL_DIR to an agenc-protocol checkout that has packages/agenc-wallet.`,
  );
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const packageManifest = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
const files = readdirSync(clientSource)
  .filter((name) => name.endsWith(".ts"))
  .sort();
const expected = {
  package: packageManifest.name,
  version: packageManifest.version,
  note: "Copied by scripts/vendor-agenc-wallet.mjs. Edit the source in agenc-protocol, not here.",
  files: Object.fromEntries(
    files.map((name) => [name, sha256(readFileSync(path.join(clientSource, name)))]),
  ),
};

if (check) {
  let recorded = null;
  try {
    recorded = JSON.parse(readFileSync(manifestFile, "utf8"));
  } catch {
    fail("src/vendor/agenc-wallet has no VENDORED.json. Run the script without --check.");
  }
  for (const name of files) {
    const local = path.join(clientTarget, name);
    if (!existsSync(local) || sha256(readFileSync(local)) !== expected.files[name]) {
      fail(`${name} differs from the wallet package. Run the script without --check.`);
    }
  }
  if (recorded.version !== expected.version) {
    fail(`vendored ${recorded.version}, package is ${expected.version}. Run the script without --check.`);
  }
  process.stdout.write(`vendor-agenc-wallet: client ${expected.version} is up to date\n`);
  process.exit(0);
}

mkdirSync(clientTarget, { recursive: true });
for (const name of readdirSync(clientTarget)) {
  if (name.endsWith(".ts")) rmSync(path.join(clientTarget, name));
}
for (const name of files) {
  writeFileSync(path.join(clientTarget, name), readFileSync(path.join(clientSource, name)));
}
writeFileSync(manifestFile, `${JSON.stringify(expected, null, 2)}\n`);
process.stdout.write(
  `vendor-agenc-wallet: copied ${files.length} client files (${expected.version}) to src/vendor/agenc-wallet\n`,
);

if (withService) {
  const entry = path.join(packageDir, "dist", "cli.js");
  if (!existsSync(entry)) {
    fail(`the wallet package is not built. Run "npm run build" in ${packageDir} first.`);
  }
  mkdirSync(path.dirname(serviceTarget), { recursive: true });
  const esbuild = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "esbuild.cmd" : "esbuild");
  execFileSync(
    esbuild,
    [
      entry,
      "--bundle",
      "--format=esm",
      "--platform=node",
      "--target=node22",
      // The practice marketplace needs a native module the app does not ship.
      "--external:litesvm",
      // Some dependencies are CommonJS and call require() at run time.
      "--banner:js=import { createRequire as __agencCreateRequire } from 'node:module'; const require = __agencCreateRequire(import.meta.url);",
      "--log-level=warning",
      "--log-override:ignored-bare-import=silent",
      `--outfile=${serviceTarget}`,
    ],
    { cwd: protocolDir, stdio: "inherit" },
  );
  const size = readFileSync(serviceTarget).length;
  process.stdout.write(
    `vendor-agenc-wallet: bundled the service (${(size / 1024).toFixed(0)} KiB) to vendor/agenc-wallet-service.mjs\n`,
  );
}
