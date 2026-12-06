#!/usr/bin/env node
/**
 * Signing for Desktop update channel files (latest*.yml).
 *
 * The release key lives in the release Mac's login Keychain as a generic
 * password (service agenc-desktop-update-signing, account release), never in
 * a file and never in the repository. It is read at signing time, used in
 * memory and never printed. Throwaway test keys may live in a file.
 *
 *   node scripts/desktop-update-signing.mjs keygen --keychain
 *     Creates the release key in the login Keychain (refuses if one exists)
 *     and prints only the signingPublicKey for packaging/desktop-update-source.json.
 *   node scripts/desktop-update-signing.mjs public-key --keychain
 *     Prints the signingPublicKey of the key in the login Keychain.
 *   node scripts/desktop-update-signing.mjs sign --keychain <manifest.yml> [...]
 *     Release signing. Refuses unless the key's public half is the release
 *     signingPublicKey in packaging/desktop-update-source.json. Writes
 *     <manifest.yml>.sig (base64, 64-byte Ed25519 signature) next to each file.
 *   node scripts/desktop-update-signing.mjs keygen <directory>
 *   node scripts/desktop-update-signing.mjs sign --key <file> <manifest.yml> [...]
 *     Throwaway test keys only (mode 0600 file). A file holding the release
 *     key is refused.
 *   node scripts/desktop-update-signing.mjs verify --public-key <base64> <manifest.yml> [...]
 *     Exits non-zero when any signature does not verify.
 *
 * Sign the exact bytes electron-builder produced; the app verifies the exact
 * bytes it fetches.
 */
import { spawnSync } from "node:child_process";
import { KeyObject, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as signWithKey, verify as verifyWithKey } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAILSAFE_SCHEMA, load as parseYaml } from "js-yaml";
import { DESKTOP_UPDATE_SOURCE_FILE, SIGNING_KEY_PLACEHOLDER } from "./desktop-update-source.mjs";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
export const SIGNING_KEY_FILE = "desktop-update-signing.key";
export const KEYCHAIN_SERVICE = "agenc-desktop-update-signing";
export const KEYCHAIN_ACCOUNT = "release";
const KEYCHAIN_LABEL = "AgenC Desktop update signing key";
const SECURITY_TOOL = "/usr/bin/security";
const ITEM_NOT_FOUND = 44;
const PROJECT_ROOT = resolve(import.meta.dirname, "..");

/** Accepts a PEM string, a buffer or an existing private KeyObject. */
function asPrivateKey(privateKey) {
  return privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey);
}

export function rawPublicKey(privateKey) {
  const publicKey = createPublicKey(asPrivateKey(privateKey));
  const spki = publicKey.export({ format: "der", type: "spki" });
  if (spki.length !== ED25519_SPKI_PREFIX.length + 32 || !spki.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)) {
    throw new Error("The signing key is not an Ed25519 key");
  }
  return spki.subarray(ED25519_SPKI_PREFIX.length);
}

export function generateSigningKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  return { privateKeyPem: pem, publicKeyBase64: rawPublicKey(pem).toString("base64") };
}

/**
 * The Keychain holds the PKCS#8 DER key as one line of base64: `security -w`
 * prints printable text verbatim, while a multi-line PEM would come back hex.
 */
export function keychainValueFromPrivateKey(privateKey) {
  return asPrivateKey(privateKey).export({ format: "der", type: "pkcs8" }).toString("base64");
}

export function privateKeyFromKeychainValue(value) {
  const text = value.trim();
  const der = Buffer.from(text, "base64");
  if (text.length === 0 || der.toString("base64") !== text) throw new Error("The Keychain item does not hold a signing key");
  const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  rawPublicKey(key);
  return key;
}

export function manifestSigningMessage(channelFile, manifestBytes) {
  if (!/^[a-z0-9][a-z0-9-]*\.yml$/.test(channelFile)) throw new Error("Invalid channel file name");
  return Buffer.concat([Buffer.from(`agenc-desktop-update-v1\n${channelFile}\n`), Buffer.from(manifestBytes)]);
}

export function signManifest(channelFile, manifestBytes, privateKey) {
  return signWithKey(null, manifestSigningMessage(channelFile, manifestBytes), asPrivateKey(privateKey)).toString("base64");
}

export function verifyManifest(channelFile, manifestBytes, signatureBase64, publicKeyBase64) {
  const signature = Buffer.from(signatureBase64.trim(), "base64");
  const raw = Buffer.from(publicKeyBase64, "base64");
  if (signature.length !== 64 || raw.length !== 32) return false;
  const publicKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
  return verifyWithKey(null, manifestSigningMessage(channelFile, manifestBytes), publicKey, signature);
}

/** The only place that runs macOS' Keychain tool. Secrets travel on stdin, never in argv. */
export function runSecurityCommand(args, input) {
  const result = spawnSync(SECURITY_TOOL, args, { encoding: "utf8", input, maxBuffer: 1024 * 1024, timeout: 30_000 });
  return { status: result.error === undefined ? result.status : null, stdout: typeof result.stdout === "string" ? result.stdout : "" };
}

function requireMacKeychain(platform) {
  if (platform !== "darwin") throw new Error("The release signing key lives in the login Keychain, which is only on macOS");
}

function readKeychainKey(runSecurity) {
  const result = runSecurity(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"]);
  if (result.status === ITEM_NOT_FOUND) {
    throw new Error(`No release signing key in the login Keychain (service ${KEYCHAIN_SERVICE}, account ${KEYCHAIN_ACCOUNT})`);
  }
  if (result.status !== 0) throw new Error("The login Keychain did not release the signing key (locked, or access denied)");
  return privateKeyFromKeychainValue(result.stdout);
}

async function releaseSource(projectRoot) {
  const source = JSON.parse(await readFile(join(projectRoot, "packaging", DESKTOP_UPDATE_SOURCE_FILE), "utf8"));
  return { kind: source?.kind, signingPublicKey: source?.signingPublicKey };
}

function option(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1 || index + 1 >= argv.length) throw new Error(`${name} <value> is required`);
  const value = argv[index + 1];
  argv.splice(index, 2);
  return value;
}

function flag(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return false;
  argv.splice(index, 1);
  return true;
}

/**
 * Which target a channel file serves, from the channel naming convention: the
 * Mac channels end in their architecture, the deb's in "-deb" (latest-deb-linux.yml),
 * so a file can only vouch for that target's archives.
 */
export function targetForChannelFile(name) {
  if (/^[a-z0-9][a-z0-9-]*-arm64-mac\.yml$/.test(name)) return "darwin-arm64";
  if (/^[a-z0-9][a-z0-9-]*-x64-mac\.yml$/.test(name)) return "darwin-x64";
  if (/^[a-z0-9][a-z0-9-]*-deb-linux\.yml$/.test(name)) return "linux-x64-deb";
  if (/^[a-z0-9][a-z0-9-]*-linux\.yml$/.test(name)) return "linux-x64";
  if (/^[a-z0-9][a-z0-9-]*\.yml$/.test(name) && !name.endsWith("-mac.yml")) return "win32-x64";
  throw new Error(`Unknown update channel file: ${name}`);
}

export async function validateReleaseManifest(manifest, bytes, version) {
  const name = basename(manifest);
  const target = targetForChannelFile(name);
  let parsed;
  try { parsed = parseYaml(bytes.toString("utf8"), { schema: FAILSAFE_SCHEMA }); }
  catch { throw new Error(`${name}: invalid manifest`); }
  if (bytes.length > 64 * 1024 || !parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== version ||
    !Array.isArray(parsed.files) || parsed.files.length === 0 || parsed.files.length > 16) {
    throw new Error(`${name}: manifest version or files do not match release ${version}`);
  }
  if (new Set(parsed.files.map(entry => entry?.url)).size !== parsed.files.length ||
    (parsed.path !== undefined && !parsed.files.some(entry => entry?.url === parsed.path)) ||
    (parsed.sha512 !== undefined && !parsed.files.some(entry => entry?.sha512 === parsed.sha512))) {
    throw new Error(`${name}: manifest file list is inconsistent`);
  }
  for (const entry of parsed.files) {
    const file = entry?.url;
    const validName = typeof file === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(file);
    const releaseName = `AgenC-${version}`;
    const validTarget = validName && (target === "linux-x64"
      ? ["x64", "x86_64"].some(arch => file === `${releaseName}-linux-${arch}.AppImage`)
      : target === "linux-x64-deb" ? file === `${releaseName}-linux-amd64.deb`
      : target === "win32-x64" ? file === `${releaseName}-win-x64.exe`
        : file === `${releaseName}-mac-${target.slice(7)}.zip` ||
          file === `${releaseName}-mac-${target.slice(7)}.dmg` ||
          file === `${releaseName}-${target.slice(7)}.dmg`);
    if (!validTarget) throw new Error(`${name}: artifact ${String(file)} does not belong to ${target} release version ${version}`);
    const path = join(dirname(manifest), file);
    let details;
    try { details = await lstat(path); } catch { throw new Error(`${name}: missing artifact ${file}`); }
    if (!details.isFile()) throw new Error(`${name}: artifact ${file} must be a regular file in the release directory`);
    // Keep the same file open for the size and digest checks. O_NOFOLLOW also
    // refuses a symlink swapped in after lstat.
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) throw new Error(`${name}: artifact ${file} must be a regular file in the release directory`);
      if (!Number.isSafeInteger(Number(entry.size)) || Number(entry.size) !== opened.size) {
        throw new Error(`${name}: size does not match ${file}`);
      }
      const hash = createHash("sha512");
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
      if (hash.digest("base64") !== entry.sha512) throw new Error(`${name}: SHA-512 does not match ${file}`);
    } finally {
      await handle.close();
    }
  }
}

async function signAll(manifests, privateKey, version) {
  const checked = [];
  for (const manifest of manifests) {
    const bytes = await readFile(manifest);
    await validateReleaseManifest(manifest, bytes, version);
    checked.push({ manifest, bytes });
  }
  for (const { manifest, bytes } of checked) {
    await writeFile(`${manifest}.sig`, `${signManifest(basename(manifest), bytes, privateKey)}\n`);
    console.log(`signed ${manifest} (${bytes.length} bytes) -> ${manifest}.sig`);
  }
}

export async function main(argv, {
  runSecurity = runSecurityCommand,
  platform = process.platform,
  projectRoot = PROJECT_ROOT,
} = {}) {
  const [command, ...rest] = argv;
  if (command === "keygen") {
    if (flag(rest, "--keychain")) {
      requireMacKeychain(platform);
      const existing = runSecurity(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT]);
      if (existing.status === 0) {
        throw new Error(`The login Keychain already holds a release signing key (service ${KEYCHAIN_SERVICE}); it was not replaced`);
      }
      if (existing.status !== ITEM_NOT_FOUND) throw new Error("The login Keychain could not be searched (locked, or access denied)");
      const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
      const value = keychainValueFromPrivateKey(privateKeyPem);
      // `-w` last with no value: security reads the secret from stdin, twice for a new item.
      const added = runSecurity(["add-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-l", KEYCHAIN_LABEL, "-T", "", "-w"],
        `${value}\n${value}\n`);
      if (added.status !== 0) throw new Error("The login Keychain did not store the release signing key");
      if (rawPublicKey(readKeychainKey(runSecurity)).toString("base64") !== publicKeyBase64) {
        throw new Error("The login Keychain returned a different key than the one stored");
      }
      console.log(`release key stored in the login Keychain (service ${KEYCHAIN_SERVICE}, account ${KEYCHAIN_ACCOUNT})`);
      console.log(`signingPublicKey: ${publicKeyBase64}`);
      return 0;
    }
    const directory = rest[0];
    if (!directory) throw new Error("keygen needs --keychain for the release key, or an output directory for a test key");
    const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
    await mkdir(directory, { recursive: true });
    const file = join(directory, SIGNING_KEY_FILE);
    await writeFile(file, privateKeyPem, { mode: 0o600, flag: "wx" });
    console.log(`test key: ${file} (throwaway; the release key lives in the login Keychain)`);
    console.log(`signingPublicKey: ${publicKeyBase64}`);
    return 0;
  }
  if (command === "public-key") {
    if (!flag(rest, "--keychain")) throw new Error("public-key needs --keychain");
    requireMacKeychain(platform);
    console.log(`signingPublicKey: ${rawPublicKey(readKeychainKey(runSecurity)).toString("base64")}`);
    return 0;
  }
  if (command === "sign") {
    const fromKeychain = flag(rest, "--keychain");
    const version = rest.includes("--version") ? option(rest, "--version")
      : JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8")).version;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/.test(version)) {
      throw new Error("A valid release version is required");
    }
    if (fromKeychain) {
      if (rest.length === 0) throw new Error("sign needs at least one manifest");
      requireMacKeychain(platform);
      const source = await releaseSource(projectRoot);
      if (source.kind !== "release") throw new Error("Release signing needs the release configuration in packaging/desktop-update-source.json");
      if (source.signingPublicKey === SIGNING_KEY_PLACEHOLDER) {
        throw new Error("packaging/desktop-update-source.json still has the signingPublicKey placeholder; set the release public key first");
      }
      const privateKey = readKeychainKey(runSecurity);
      if (rawPublicKey(privateKey).toString("base64") !== source.signingPublicKey) {
        throw new Error("The Keychain signing key does not match signingPublicKey in packaging/desktop-update-source.json");
      }
      await signAll(rest, privateKey, version);
      return 0;
    }
    if (!rest.includes("--key")) throw new Error("sign needs --keychain (the release key) or --key <file> (a throwaway test key)");
    const keyFile = option(rest, "--key");
    if (rest.length === 0) throw new Error("sign needs at least one manifest");
    const pem = await readFile(keyFile, "utf8");
    let release = null;
    try {
      const source = await releaseSource(projectRoot);
      release = source.kind === "release" ? source.signingPublicKey : null;
    } catch { release = null; }
    if (typeof release === "string" && rawPublicKey(pem).toString("base64") === release) {
      throw new Error("This file holds the release signing key, which is only used from the login Keychain (sign --keychain). Move it into the Keychain and delete the file.");
    }
    await signAll(rest, pem, version);
    return 0;
  }
  if (command === "verify") {
    const publicKey = option(rest, "--public-key");
    const checkAssets = flag(rest, "--check-assets");
    const version = rest.includes("--version") ? option(rest, "--version")
      : JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8")).version;
    if (rest.length === 0) throw new Error("verify needs at least one manifest");
    let failures = 0;
    for (const manifest of rest) {
      const bytes = await readFile(manifest);
      const ok = verifyManifest(basename(manifest), bytes, await readFile(`${manifest}.sig`, "utf8"), publicKey);
      if (ok && checkAssets) await validateReleaseManifest(manifest, bytes, version);
      console.log(`${ok ? "ok  " : "FAIL"} ${manifest}`);
      if (!ok) failures += 1;
    }
    return failures === 0 ? 0 : 1;
  }
  throw new Error("usage: desktop-update-signing.mjs keygen --keychain | keygen <dir> | public-key --keychain | " +
    "sign --keychain [--version <version>] <yml...> | sign --key <test key file> [--version <version>] <yml...> | verify --public-key <base64> [--check-assets] [--version <version>] <yml...>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
