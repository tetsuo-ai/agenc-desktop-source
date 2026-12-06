#!/usr/bin/env node
/** Mirror the canonical Core routine types from an explicitly selected checkout. */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = process.argv[2];
if (!source) throw new Error("Usage: node scripts/generate-routines-contract.mjs <core-checkout>");
const typePath = "runtime/src/routines/types.ts";
const content = readFileSync(join(resolve(source), typePath), "utf8");
const digest = createHash("sha256").update(content).digest("hex");
const mirrored = content.replace('"../app-server/protocol/index.js"', '"./protocol.js"');
if (mirrored === content) throw new Error("Canonical routine protocol import changed; inspect before mirroring.");
writeFileSync(join(projectRoot, "src/vendor/agenc-sdk/routines.generated.ts"),
  `/** Generated from Core ${typePath}. Do not edit.\n * Local source snapshot SHA-256: ${digest}\n * Regenerate: node scripts/generate-routines-contract.mjs <core-checkout>\n */\n${mirrored}`);

// Explicitly requested after Core finishes the canonical schema; no remote commit
// is claimed to contain uncommitted source additions.
if (process.argv.includes("--protocol")) {
  const protocolPath = "runtime/src/app-server/protocol/index.ts";
  const schemaPath = "runtime/src/app-server/protocol/schema.json";
  const protocol = readFileSync(join(resolve(source), protocolPath), "utf8");
  const schema = readFileSync(join(resolve(source), schemaPath), "utf8");
  const version = protocol.match(/AGENC_DAEMON_PROTOCOL_VERSION\s*=\s*"([\d.]+)"/u)?.[1];
  if (!version) throw new Error("Core protocol version is missing.");
  const parsed = JSON.parse(schema);
  if (!parsed["x-agenc-methods"]?.includes("routine.capabilities")) throw new Error("Canonical Core schema has no routines contract yet.");
  const sha256 = value => createHash("sha256").update(value).digest("hex");
  const pin = {
    coreSourceCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: resolve(source), encoding: "utf8" }).trim(),
    protocolVersion: version, schemaPath,
    sourceSnapshot: { kind: "local-working-tree", protocolSourceSha256: sha256(protocol), schemaSha256: sha256(schema), routinesSourceSha256: digest },
  };
  writeFileSync(join(projectRoot, "src/vendor/agenc-sdk/protocol.schema.json"), schema);
  writeFileSync(join(projectRoot, "packaging/protocol-pin.json"), `${JSON.stringify(pin, null, 2)}\n`);
}
