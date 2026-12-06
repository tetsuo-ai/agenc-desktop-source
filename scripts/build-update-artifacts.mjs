#!/usr/bin/env node

import { readFile, rm, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DESKTOP_UPDATE_BUILT_WITH,
  DESKTOP_UPDATE_TARGETS,
  channelFileName,
  desktopUpdatePublishOptions,
  readDesktopUpdateSource,
} from "./desktop-update-source.mjs";
import { validateReleaseManifest } from "./desktop-update-signing.mjs";

const PLATFORMS = Object.freeze({ darwin: "MAC", linux: "LINUX", win32: "WINDOWS" });
const PACKAGE_TARGETS = Object.freeze({ darwin: ["dmg", "zip"], linux: ["AppImage", "deb"], win32: ["nsis"] });

export function parseUpdateBuildArguments(argv) {
  let platform;
  let arch;
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    const value = argv[index + 1];
    if (option === "--platform" && Object.hasOwn(PLATFORMS, value ?? "") && platform === undefined) {
      platform = value;
    } else if (option === "--arch" && (value === "arm64" || value === "x64") && arch === undefined) {
      arch = value;
    } else {
      throw new Error("Expected --platform darwin|linux|win32 and optional --arch arm64|x64");
    }
    index += 1;
  }
  if (platform === undefined) throw new Error("An explicit --platform is required");
  // The .deb's target is packaged by the linux-x64 build, not built on its own.
  const targets = arch === undefined
    ? DESKTOP_UPDATE_TARGETS.filter((target) => target.startsWith(`${platform}-`) && !Object.hasOwn(DESKTOP_UPDATE_BUILT_WITH, target))
    : [`${platform}-${arch}`];
  if (targets.some((target) => !DESKTOP_UPDATE_TARGETS.includes(target))) {
    throw new Error("Unsupported Desktop update target");
  }
  return targets;
}

/**
 * Each target builds on its own operating system, except Windows: its NSIS
 * installer is built under wine on the Linux release host, and there is no
 * native Windows build host (the internal release runbook, step 7).
 */
export function buildHostSupports(hostPlatform, target) {
  if (target.startsWith(`${hostPlatform}-`)) return true;
  return hostPlatform === "linux" && target === "win32-x64";
}

/** The release key is never read from a file; the build no longer signs at all. */
export function signingKeyEnvironmentRefusal(environment) {
  if (!environment.DESKTOP_UPDATE_SIGNING_KEY) return null;
  return "DESKTOP_UPDATE_SIGNING_KEY is no longer read: the release signing key lives in the login Keychain and never in a file. " +
    "Unset it, build, then sign the channel files with: npm run update:sign -- --keychain dist/updates/*/latest*.yml";
}

/** The update targets one build packages: itself, and on Linux the .deb. */
export function packagedTargets(target) {
  return [target, ...Object.entries(DESKTOP_UPDATE_BUILT_WITH).filter(([, host]) => host === target).map(([packaged]) => packaged)];
}

export function updateArtifactBuildConfig(projectRoot, source, target) {
  return {
    extends: resolve(projectRoot, "electron-builder.yml"),
    directories: { output: resolve(projectRoot, "dist", "updates", target) },
    artifactName: "${productName}-${version}-${os}-${arch}.${ext}",
    // Explicit null prevents electron-builder inferring the private git remote.
    publish: desktopUpdatePublishOptions(source, target),
    // electron-builder 25 lists the deb in the channel file of whatever publish
    // configuration applies to it. latest-linux.yml must name only the AppImage
    // (released AppImages refuse anything else), so the deb gets its own feed's
    // configuration: its own channel file, latest-deb-linux.yml, or none when
    // that feed is off.
    ...(target.startsWith("linux-") ? { deb: { publish: desktopUpdatePublishOptions(source, `${target}-deb`) } } : {}),
  };
}

/**
 * Builds each target with publishing disabled into dist/updates/<target>.
 * Every update target it packages that has a feed must come out with its
 * channel file (latest*.yml; on Linux both latest-linux.yml for the AppImage
 * and latest-deb-linux.yml for the .deb), which stays unsigned here: it is
 * signed afterwards with the release key from the login Keychain
 * (npm run update:sign -- --keychain).
 */
export async function buildUpdateArtifacts({ projectRoot, targets, builder, source }) {
  const results = [];
  const { version } = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));
  for (const target of targets) {
    const [platform, arch] = target.split("-");
    const selectedPlatform = builder.Platform[PLATFORMS[platform]];
    // Separate builder invocations and directories keep each target's channel
    // file and archives apart; the channel names keep them apart on the feed.
    const artifacts = await builder.build({
      projectDir: projectRoot,
      targets: selectedPlatform.createTarget(PACKAGE_TARGETS[platform], builder.Arch[arch]),
      publish: "never",
      config: updateArtifactBuildConfig(projectRoot, source, target),
    });
    for (const packaged of packagedTargets(target)) {
      const feed = source.feeds[packaged];
      let manifest = null;
      // A download-page target's channel file comes from write-macos-update-channel.mjs.
      if (feed !== null && feed.downloadPage === undefined) {
        const file = channelFileName(packaged, feed.channel);
        manifest = join(projectRoot, "dist", "updates", target, file);
        try {
          if (!(await stat(manifest)).isFile()) throw new Error();
        } catch {
          throw new Error(`electron-builder did not write ${file} for ${packaged}; the update feed would have nothing to offer`);
        }
        await validateReleaseManifest(manifest, await readFile(manifest), version);
        await rm(`${manifest}.sig`, { force: true });
      }
      results.push({ target: packaged, artifacts, manifest });
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const refusal = signingKeyEnvironmentRefusal(process.env);
  if (refusal !== null) throw new Error(refusal);
  const projectRoot = resolve(import.meta.dirname, "..");
  const targets = parseUpdateBuildArguments(process.argv.slice(2));
  if (targets.some((target) => !buildHostSupports(process.platform, target))) {
    throw new Error("Build Desktop update artifacts on their native operating system (Windows also on the Linux release host)");
  }
  const source = await readDesktopUpdateSource(projectRoot);
  const builder = await import("electron-builder");
  const results = await buildUpdateArtifacts({ projectRoot, targets, builder, source });
  for (const { target, manifest } of results) {
    const feed = source.feeds[target];
    console.log(`[desktop-updates] ${target}: ${feed !== null && feed.downloadPage !== undefined
      ? `installs from ${feed.downloadPage}; write its channel file with scripts/write-macos-update-channel.mjs`
      : feed === null || manifest === null
      ? "feed not configured; installer archives only"
      : `${source.kind} channel ${feed.channel}; ${relative(projectRoot, manifest)} written, not signed, not published. ` +
        `Sign it with: npm run update:sign -- --keychain ${relative(projectRoot, manifest)}`}`);
  }
}
