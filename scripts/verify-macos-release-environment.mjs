#!/usr/bin/env node

/** Fail before packaging if a macOS release could be emitted unsigned. */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { verifyPrivateCoreBuildAttestation } from "./attest-private-core-build.mjs";

function fail(message) {
  throw new Error(message);
}

if (process.platform !== "darwin") fail("macOS release packaging must run on macOS");

const sourceRuntime = process.env.AGENC_CORE_RUNTIME_SOURCE_DIR?.trim();
if (!sourceRuntime || !existsSync(resolve(sourceRuntime, "package.json"))) {
  fail(
    "AGENC_CORE_RUNTIME_SOURCE_DIR must point to the built runtime/ directory " +
      "of the exact commit pinned in packaging/private-core-source.json",
  );
}
const sourceAttestation = resolve(
  process.env.AGENC_CORE_RUNTIME_ATTESTATION?.trim() ||
    "build/private-core-source-attestation.json",
);
if (!existsSync(sourceAttestation)) {
  fail(
    "The pinned private Core build attestation is missing. Run " +
      "npm run private-core:attest immediately after the controlled Core build.",
  );
}
await verifyPrivateCoreBuildAttestation({
  sourceRuntimePath: sourceRuntime,
  sourcePinPath: resolve("packaging/private-core-source.json"),
  attestationPath: sourceAttestation,
});

const identities = spawnSync(
  "/usr/bin/security",
  ["find-identity", "-v", "-p", "codesigning"],
  { encoding: "utf8", timeout: 30_000 },
);
if (identities.status !== 0 || !identities.stdout.includes("Developer ID Application:")) {
  fail("A valid Developer ID Application identity is required for release packaging");
}

const complete = (names) => names.every((name) => (process.env[name]?.trim().length ?? 0) > 0);
const partial = (names) => names.some((name) => (process.env[name]?.trim().length ?? 0) > 0);
const appleId = ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"];
const apiKey = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"];
const hasAppleId = complete(appleId);
const hasApiKey = complete(apiKey);
const hasKeychainProfile = (process.env.APPLE_KEYCHAIN_PROFILE?.trim().length ?? 0) > 0;
if (
  (!hasAppleId && partial(appleId)) ||
  (!hasApiKey && partial(apiKey)) ||
  (!hasAppleId && !hasApiKey && !hasKeychainProfile)
) {
  fail(
    "Provide a complete notarytool credential set: APPLE_ID + " +
      "APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, APPLE_API_KEY + " +
      "APPLE_API_KEY_ID + APPLE_API_ISSUER, or APPLE_KEYCHAIN_PROFILE",
  );
}
if (hasApiKey && !existsSync(resolve(process.env.APPLE_API_KEY))) {
  fail("APPLE_API_KEY must point to an existing App Store Connect .p8 key");
}

const notarytool = spawnSync("/usr/bin/xcrun", ["--find", "notarytool"], {
  encoding: "utf8",
  timeout: 30_000,
});
if (notarytool.status !== 0) fail("Xcode notarytool is unavailable");

console.log(
  "macOS release environment has an attested private Core build, Developer ID and notary credentials",
);
