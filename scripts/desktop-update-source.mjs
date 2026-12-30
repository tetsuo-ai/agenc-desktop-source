import { chmod, lstat, readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const DESKTOP_UPDATE_SOURCE_FILE = "desktop-update-source.json";
/**
 * One entry per way an installed copy updates. The Linux AppImage
 * ("linux-x64") and the .deb installed by the package manager
 * ("linux-x64-deb") come out of the same build but read their own channel file.
 */
export const DESKTOP_UPDATE_TARGETS = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-x64-deb",
  "win32-x64",
]);
/** Targets packaged by another target's build: the .deb comes out of the linux-x64 build. */
export const DESKTOP_UPDATE_BUILT_WITH = Object.freeze({ "linux-x64-deb": "linux-x64" });
export const DESKTOP_UPDATE_KINDS = Object.freeze(["release", "test"]);
/** Stands in for the release public key until the owner creates the key; packaging refuses it. */
export const SIGNING_KEY_PLACEHOLDER = "SET-RELEASE-PUBLIC-KEY-BEFORE-PACKAGING";
/**
 * The public release directory. GitHub redirects latest/download/<file> to the
 * newest published (not draft, not prerelease) release's asset, so one flat
 * directory serves every target's channel file, archive and blockmap.
 */
export const RELEASE_FEED_URL = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
const CHANNEL_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const SIGNING_KEY_BYTES = 32;

/**
 * electron-updater appends the platform suffix to the channel name: the deb's
 * "latest-deb" becomes latest-deb-linux.yml, next to the AppImage's latest-linux.yml.
 */
export function channelFileName(target, channel) {
  if (!DESKTOP_UPDATE_TARGETS.includes(target)) throw new Error(`Unsupported Desktop update target: ${target}`);
  if (!CHANNEL_PATTERN.test(channel)) throw new Error("Desktop update channel names are lowercase letters, digits and dashes");
  if (target.startsWith("darwin-")) return `${channel}-mac.yml`;
  if (target.startsWith("linux-")) return `${channel}-linux.yml`;
  return `${channel}.yml`;
}

/**
 * Test channels may point at a plain-HTTP server on this machine or on the
 * local network, so an end-to-end update can be exercised against builds that
 * never leave the lab. Release channels are HTTPS only. Both refuse
 * credentials, queries and fragments.
 */
export function isLocalTestHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1") return true;
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function validateFeedUrl(candidate, kind, target) {
  try {
    if (typeof candidate !== "string" || candidate.trim() !== candidate || /[\s\\?#]/u.test(candidate)) throw new Error();
    const url = new URL(candidate);
    if (!url.hostname || url.username || url.password || url.search || url.hash) throw new Error();
    if (url.protocol === "https:") return url.href.endsWith("/") ? url.href : `${url.href}/`;
    if (url.protocol === "http:" && kind === "test" && isLocalTestHost(url.hostname)) {
      return url.href.endsWith("/") ? url.href : `${url.href}/`;
    }
    throw new Error();
  } catch {
    // Do not echo a malformed value; it could contain a pasted credential.
    throw new Error(kind === "test"
      ? `Desktop update feed for ${target} must be credential-free HTTPS, or plain HTTP to a loopback or private address for a test channel, without a query or fragment`
      : `Desktop update feed for ${target} must be credential-free HTTPS without a query or fragment`);
  }
}

/**
 * A target Squirrel.Mac cannot update (macOS without a Developer ID
 * signature: it only installs over a bundle signed with a stable identity)
 * names a download page. The app still checks the signed feed; from 0.1.7 a
 * Mac copy that can replace its own bundle installs the DMG the channel file
 * lists, and the page is where every other copy, and any failed install, is
 * sent. HTTPS only, or plain HTTP to a loopback or private address on a test
 * channel; no credentials or fragment. A query is allowed (?platform=mac).
 */
function validateDownloadPage(candidate, kind, target, label = "download page") {
  try {
    if (typeof candidate !== "string" || candidate.trim() !== candidate || /[\s\\]/u.test(candidate)) throw new Error();
    const url = new URL(candidate);
    if (!url.hostname || url.username || url.password || url.hash) throw new Error();
    if (url.protocol === "https:") return url.href;
    if (url.protocol === "http:" && kind === "test" && isLocalTestHost(url.hostname)) return url.href;
    throw new Error();
  } catch {
    // Do not echo a malformed value; it could contain a pasted credential.
    throw new Error(`Desktop update ${label} for ${target} must be a credential-free HTTPS page without a fragment`);
  }
}

/** Release configuration is checked in and signed into the complete app. */
export function validateDesktopUpdateSource(value) {
  if (
    value === null || typeof value !== "object" || Array.isArray(value) ||
    value.schemaVersion !== 2 ||
    !DESKTOP_UPDATE_KINDS.includes(value.kind) ||
    value.feeds === null || typeof value.feeds !== "object" || Array.isArray(value.feeds) ||
    Object.keys(value).some((key) => !["schemaVersion", "kind", "signingPublicKey", "feeds"].includes(key)) ||
    Object.keys(value.feeds).some((key) => !DESKTOP_UPDATE_TARGETS.includes(key)) ||
    DESKTOP_UPDATE_TARGETS.some((target) => !(target in value.feeds))
  ) {
    throw new Error("Invalid Desktop update source configuration");
  }
  const feeds = {};
  const channelFiles = new Set();
  for (const target of DESKTOP_UPDATE_TARGETS) {
    const candidate = value.feeds[target];
    if (candidate === null) {
      feeds[target] = null;
      continue;
    }
    if (
      candidate === undefined || typeof candidate !== "object" || Array.isArray(candidate) ||
      Object.keys(candidate).some((key) => !["url", "channel", "downloadPage", "fallbackPage"].includes(key))
    ) {
      throw new Error(`Desktop update feed for ${target} must be null or an object with url, channel and an optional downloadPage or fallbackPage`);
    }
    const url = validateFeedUrl(candidate.url, value.kind, target);
    const channel = candidate.channel === undefined ? "latest" : candidate.channel;
    if (typeof channel !== "string" || !CHANNEL_PATTERN.test(channel)) {
      throw new Error(`Desktop update channel for ${target} must be lowercase letters, digits and dashes`);
    }
    const file = `${url}${channelFileName(target, channel)}`;
    if (channelFiles.has(file)) {
      throw new Error("Desktop update feeds require a distinct channel file per target");
    }
    channelFiles.add(file);
    const feed = { url, channel };
    if (candidate.downloadPage !== undefined) feed.downloadPage = validateDownloadPage(candidate.downloadPage, value.kind, target);
    // Where the update is installed by hand when this computer cannot install it
    // in place (a .deb on a desktop without an administrator prompt).
    if (candidate.fallbackPage !== undefined) {
      feed.fallbackPage = validateDownloadPage(candidate.fallbackPage, value.kind, target, "fallback page");
    }
    feeds[target] = feed;
  }
  let signingPublicKey = null;
  if (value.signingPublicKey === SIGNING_KEY_PLACEHOLDER) {
    throw new Error("packaging/desktop-update-source.json still has the signingPublicKey placeholder. " +
      "Create the release key and put its public half there first (the internal release runbook, section 13); " +
      "nothing is packaged until then");
  }
  if (value.signingPublicKey !== null && value.signingPublicKey !== undefined) {
    if (typeof value.signingPublicKey !== "string") throw new Error("Desktop update signing key must be base64 text");
    const bytes = Buffer.from(value.signingPublicKey, "base64");
    if (bytes.length !== SIGNING_KEY_BYTES || bytes.toString("base64") !== value.signingPublicKey) {
      throw new Error("Desktop update signing key must be the base64 of a raw 32-byte Ed25519 public key");
    }
    signingPublicKey = value.signingPublicKey;
  }
  if (signingPublicKey === null && channelFiles.size > 0) {
    throw new Error("Desktop update feeds require the release signing public key");
  }
  return { schemaVersion: 2, kind: value.kind, signingPublicKey, feeds };
}

export async function readDesktopUpdateSource(projectRoot) {
  return validateDesktopUpdateSource(JSON.parse(await readFile(
    join(projectRoot, "packaging", DESKTOP_UPDATE_SOURCE_FILE), "utf8",
  )));
}

export function desktopUpdatePublishOptions(source, target) {
  if (!DESKTOP_UPDATE_TARGETS.includes(target)) {
    throw new Error(`Unsupported Desktop update target: ${target}`);
  }
  const feed = validateDesktopUpdateSource(source).feeds[target];
  // A download-page target is never installed by electron-updater, so the
  // builder writes no channel file for it; write-macos-update-channel.mjs
  // writes the one its app checks.
  if (feed === null || feed.downloadPage !== undefined) return null;
  // One byte range per request: object stores answer multi-range requests with
  // the whole file and the reassembled download fails its digest check.
  return { provider: "generic", url: feed.url, channel: feed.channel, useMultipleRangeRequest: false };
}

/** One line for the packaging log: what the staged app will do about updates. */
export function stagedUpdateSummary(source, target) {
  const validated = validateDesktopUpdateSource(source);
  const describe = (feed) => {
    if (feed === null || feed === undefined) return "no feed configured; updates disabled";
    return feed.downloadPage === undefined
      ? `${source.kind} channel ${feed.channel}`
      : `${source.kind} channel ${feed.channel}; installs from ${feed.downloadPage}`;
  };
  const summary = describe(validated.feeds[target]);
  // The .deb is packaged from the same staged app as the AppImage.
  const packagedWith = Object.entries(DESKTOP_UPDATE_BUILT_WITH).filter(([, host]) => host === target).map(([packaged]) => packaged);
  return packagedWith.length === 0 ? summary
    : [summary, ...packagedWith.map((packaged) => `${packaged}: ${describe(validated.feeds[packaged])}`)].join("; ");
}

export async function stageDesktopUpdateSource({ projectRoot, resourcesDirectory, target }) {
  // Choose the channel where it is written. electron-builder runs onAfterPack callbacks
  // before the configured hook, so an earlier edit to the output would be overwritten.
  const configured = await readDesktopUpdateSource(projectRoot);
  const helper = join(resourcesDirectory, "app.asar.unpacked", "out/main/messages-assets/arc");
  const pilot = await lstat(helper).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (pilot && (!pilot.isFile() || process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1" ||
      process.env.AGENC_MESSAGES_PILOT !== "1")) {
    throw new Error("Unexpected Messages helper in Desktop package");
  }
  const source = pilot ? validateDesktopUpdateSource({
    schemaVersion: 2, kind: "test", signingPublicKey: null,
    feeds: Object.fromEntries(DESKTOP_UPDATE_TARGETS.map(key => [key, null])),
  }) : configured;
  const publish = desktopUpdatePublishOptions(source, target);
  const summary = stagedUpdateSummary(source, target);
  await mkdir(resourcesDirectory, { recursive: true });
  await writeFile(join(resourcesDirectory, DESKTOP_UPDATE_SOURCE_FILE), `${JSON.stringify(source, null, 2)}\n`);
  // The deb helper reads this package-owned public key and refuses writable trust data.
  if (target === "linux-x64") await chmod(join(resourcesDirectory, DESKTOP_UPDATE_SOURCE_FILE), 0o644);
  // FpmTarget only writes this marker when electron-builder has a publish
  // configuration. Stage it ourselves for the build that also packages the
  // .deb. The AppImage shares these resources but APPIMAGE takes precedence
  // when the app chooses its updater.
  const packageType = join(resourcesDirectory, "package-type");
  if (target === DESKTOP_UPDATE_BUILT_WITH["linux-x64-deb"] && source.feeds["linux-x64-deb"] !== null) {
    await writeFile(packageType, "deb");
  } else {
    await rm(packageType, { force: true });
  }
  if (publish !== null) {
    // JSON is valid YAML. This also supports the existing local --dir builder
    // path, where electron-builder does not create updater configuration.
    await writeFile(join(resourcesDirectory, "app-update.yml"), `${JSON.stringify({
      ...publish,
      updaterCacheDirName: "agenc-desktop-updater",
    }, null, 2)}\n`);
  } else {
    // Do not leave an old generated feed behind if a staging directory is
    // reused after its checked-in feed has deliberately been disabled.
    await rm(join(resourcesDirectory, "app-update.yml"), { force: true });
  }
  return { source, publish, summary };
}
