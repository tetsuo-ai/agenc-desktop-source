"use strict";

const { readFileSync, statSync } = require("node:fs");
const { isDeepStrictEqual } = require("node:util");
const { basename, join, resolve } = require("node:path");
const { isPublicSource } = require("./public-source.cjs");

const ARCH_NAMES = new Map([
  [0, "ia32"],
  [1, "x64"],
  [2, "armv7l"],
  [3, "arm64"],
  [4, "universal"],
]);

function archName(value) {
  if (typeof value === "string") return value;
  const name = ARCH_NAMES.get(value);
  if (name === undefined) throw new Error(`unsupported electron-builder architecture: ${String(value)}`);
  return name;
}

/** The packed app: the .app bundle on macOS, the folder holding resources/ elsewhere. */
function packedApp(context) {
  if (context.electronPlatformName === "darwin") {
    return join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  }
  return context.appOutDir;
}

function resourcesDirectory(context) {
  if (context.electronPlatformName === "darwin") {
    return join(packedApp(context), "Contents", "Resources");
  }
  return join(packedApp(context), "resources");
}

/** The Admin edition check on the packed app. A public source copy has no Admin edition and skips it. */
async function checkPackedEdition(context) {
  if (isPublicSource(context.packager.projectDir)) {
    console.log("[public-edition] public source copy: it has no Admin edition, so there is no Admin check");
    return;
  }
  const edition = await import("./check-public-edition.mjs");
  edition.assertPublicEdition({ app: [packedApp(context)] });
}

/**
 * electron-builder invokes this after assembling the app but before macOS
 * signing. The nested private Node binary and every native addon therefore
 * exist when @electron/osx-sign walks the bundle.
 */
module.exports = async function stagePrivateCoreAfterPack(context) {
  // No admin edition code may reach the public app. Check what electron-builder packed (Info.plist
  // and app.asar) before anything is staged into it, so a leak stops the build here. Only the
  // public electron-builder.yml runs this hook; the admin edition packs with its own.
  await checkPackedEdition(context);
  // Check the installed catalog and both compiled switch records before staging the room.
  const plan = await import("./plan-paid-jobs.mjs");
  const appPlan = plan.checkPackedPlanSwitch(resourcesDirectory(context));
  const projectRoot = context.packager.projectDir;
  const artifactsDirectory = resolve(
    process.env.AGENC_CORE_RUNTIME_ARTIFACTS_DIR ||
      join(projectRoot, "build", "private-core-artifacts"),
  );
  const platform = context.electronPlatformName;
  const arch = archName(context.arch);
  if (arch === "universal") {
    throw new Error("private AgenC Core must be staged into thin x64/arm64 apps before universal merge");
  }
  require("./build-wallet-process.cjs")(projectRoot, join(resourcesDirectory(context), "wallet-process"), platform, arch);
  if (platform === "darwin") {
    const { execFileSync } = require("node:child_process");
    execFileSync("/usr/bin/clang", ["-std=c11", "-O2", "-Wall", "-Werror", "-arch", arch === "x64" ? "x86_64" : "arm64",
      "-mmacosx-version-min=13.5", join(projectRoot, "packaging/macos/bundle-processes.c"),
      "-o", join(resourcesDirectory(context), "bundle-processes")]);
  }
  const target = `${platform}-${arch}`;
  const updates = await import("./desktop-update-source.mjs");
  if (!updates.DESKTOP_UPDATE_TARGETS.includes(target)) {
    throw new Error(`Desktop update configuration has no entry for ${target}`);
  }
  // Every shipped target carries the reviewed channel configuration and the
  // release signing key; a null feed keeps that target's updates disabled.
  const updateChannel = await updates.stageDesktopUpdateSource({
    projectRoot,
    resourcesDirectory: resourcesDirectory(context),
    target,
  });
  // A download-page target has no updater YAML but still checks its feed.
  console.log(`[desktop-update] ${target}: ${updateChannel.summary}`);
  const runtime = await import("./stage-private-core-runtime.mjs");
  const release = await import("./fetch-private-core-runtime.mjs");
  const releasePinPath = join(projectRoot, "packaging", "private-core-release.json");
  const sourcePinPath = join(projectRoot, "packaging", "private-core-source.json");
  const sourceAttestationPath = resolve(
    process.env.AGENC_CORE_RUNTIME_ATTESTATION ||
      join(projectRoot, "build", "private-core-source-attestation.json"),
  );
  const releasePin = release.validatePin(JSON.parse(readFileSync(releasePinPath, "utf8")));
  const manifestPath = join(artifactsDirectory, "agenc-runtime-manifest-v2.json");
  const manifestStat = statSync(manifestPath);
  if (
    !manifestStat.isFile() ||
    manifestStat.size !== releasePin.manifestBytes ||
    (await runtime.sha256File(manifestPath)) !== releasePin.manifestSha256
  ) {
    throw new Error("official private Core manifest is not the checked-in release pin");
  }
  const officialManifest = release.validateManifest(
    JSON.parse(readFileSync(manifestPath, "utf8")),
    releasePin,
  );
  const official = release.selectArtifact(officialManifest, platform, arch, releasePin);
  const selectionPath = join(artifactsDirectory, `selected-${release.platformSlug(platform)}-${arch}.json`);
  const selection = JSON.parse(readFileSync(selectionPath, "utf8"));
  if (
    !isDeepStrictEqual(selection.pin, releasePin) ||
    !isDeepStrictEqual(selection.artifact, official.artifact)
  ) {
    throw new Error(`private Core selection is not bound to ${releasePinPath}`);
  }
  if (
    selection.metadataName !== `${official.name}.meta.json`
  ) {
    throw new Error("private Core selection document is invalid");
  }
  const selected = runtime.selectRuntimeArtifact({
    artifactsDirectory,
    platform,
    arch,
    runtimeVersion: releasePin.runtimeVersion,
  });
  if (
    basename(selected.metadataPath) !== selection.metadataName ||
    basename(selected.artifactPath) !== official.name ||
    selected.metadata.artifact !== official.name ||
    selected.metadata.sha256 !== official.artifact.sha256 ||
    selected.metadata.bytes !== official.artifact.bytes ||
    selected.metadata.sourceCommit !== releasePin.sourceCommit ||
    (await runtime.sha256File(selected.metadataPath)) !== official.artifact.metadataSha256
  ) {
    throw new Error("private Core artifact is not the release-pinned selection");
  }
  const destination = join(resourcesDirectory(context), runtime.PRIVATE_CORE_DIRECTORY);
  const staged = await runtime.stagePrivateCoreRuntime({
    artifactPath: selected.artifactPath,
    metadataPath: selected.metadataPath,
    destination,
    expectedPlatform: platform,
    expectedArch: arch,
    sourceRuntimePath: process.env.AGENC_CORE_RUNTIME_SOURCE_DIR,
    sourcePinPath,
    sourceAttestationPath,
  });
  console.log(
    `[private-core] staged ${staged.manifest?.runtimeVersion ?? staged.metadata.runtimeVersion} ` +
      `${staged.metadata.platform}-${staged.metadata.arch} at ${destination}`,
  );
  // The Market's wallet service, the build packaging/wallet-service.json pins,
  // beside the client compiled into the app. Before signing, like Core. While
  // the pin says it does not ship, nothing is staged and Market says it is not
  // included in this build.
  const wallet = await import("./stage-wallet-service.mjs");
  const walletStaged = wallet.stageWalletService({ projectRoot, resourcesDirectory: resourcesDirectory(context) });
  console.log(
    walletStaged === null
      ? `[wallet-service] not shipped: ${wallet.WALLET_SERVICE_PIN} says ship false`
      : `[wallet-service] staged ${walletStaged.sha256.slice(0, 12)} for marketplace revision ${walletStaged.surfaceRevision}`,
  );
  // The job room's program (and on a Mac vfkit beside it), also before signing
  // (scripts/stage-job-room.mjs). It refuses a program without the pin for this
  // architecture. vfkit keeps its own signature.
  const jobRoom = await import("./stage-job-room.mjs");
  const roomStaged = jobRoom.stageJobRoom({ projectRoot, resourcesDirectory: resourcesDirectory(context), platform, arch, appPlan });
  if (roomStaged !== null) {
    console.log(
      `[job-room] staged the program ${roomStaged.program.slice(0, 12)} with its ${roomStaged.pin} pin` +
        `${roomStaged.vfkit === null ? "" : ` and vfkit ${roomStaged.vfkit}`}`,
    );
  }
  // Native speech engine lives outside ASAR and is present before the app's
  // nested-code signing pass. Runtime never downloads or invokes a build tool.
  const whisper = await import("./stage-whisper-engine.mjs");
  if (!whisper.WHISPER_SOURCE.targets.includes(target)) {
    // No bundled Whisper engine is built for this target (Windows today).
    // Whisper stays optional: the app reports the engine as unavailable and
    // an operator can still point AGENC_WHISPER_CLI at a local whisper.cpp.
    console.log(`[whisper-engine] no bundled engine for ${target}; Whisper stays optional`);
    return;
  }
  await whisper.stageWhisperEngine({
    artifactsDirectory: resolve(process.env.AGENC_WHISPER_ENGINE_ARTIFACTS_DIR ||
      join(projectRoot, "build", "whisper-engine-artifacts")),
    resourcesDirectory: resourcesDirectory(context),
    platform,
    arch,
  });
  console.log(`[whisper-engine] staged bundled engine for ${platform}-${arch}`);
};
module.exports.checkPackedEdition = checkPackedEdition;
