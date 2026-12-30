#!/usr/bin/env node
/**
 * Builds AgenC Market for Grok Bot, one archive a bot can install by itself:
 *
 *   agenc-market       the command (packaging/bot/agenc-market)
 *   agenc-market.mjs   connector, background part and owner's screen (src/main/headless/bot/main.ts)
 *   setup.mjs          --check, update and remove (src/main/headless/bot/package/main.ts)
 *   service.mjs        the wallet service with the worker inside, the build packaging/wallet-service.json pins
 *   agenc-messages/    only for builds that explicitly ship the Grok chat helper
 *   README.md, legal/, components.cdx.json, build.json, SHA256SUMS
 *
 * It needs AGENC_PROTOCOL_DIR at the pinned agenc-protocol commit with its packages built, and
 * vendor/agenc-wallet-service.mjs (`npm run vendor:wallet:service`) and, only with chat enabled,
 * the pinned files in vendor/messages/linux-x64. A release is only built from
 * origin/main with an approved wallet pin. The same sources give the same bytes.
 *
 *   node scripts/build-bot-market.mjs                 the release archive, its checksum and its channel file
 *   node scripts/build-bot-market.mjs --preview       the same from this checkout, for tests, never to be published
 *     --feed <file>   only with --preview: { releases, signingPublicKey } of a release page on this computer
 *   node scripts/build-bot-market.mjs --private <n>   preview n of the version, for somebody who tries it before the
 *                     release: installed from the file itself, without updates, and a release installs over it
 *     --out <folder>  instead of out/grok
 *
 * scripts/check-bot-market.mjs builds twice, compares and checks the finished archive.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import * as tar from "tar";
import { assertReleaseSource } from "./assert-release-source.mjs";
import { BOT_CHANNEL_FILE, botArchiveName } from "./desktop-update-signing.mjs";
import { readDesktopUpdateSource } from "./desktop-update-source.mjs";
import { planPaidJobsOn } from "./plan-paid-jobs.mjs";
import { readWalletServicePin, sha256, verifyWalletService } from "./stage-wallet-service.mjs";
import { guide } from "./bot-guide.mjs";
import { FILES as MESSAGE_FILES, TARGET } from "../packaging/bot/messages.mjs";
import { grokTexts, grokEnabled, grokFiles, grokInstaller, grokRelease } from "./bot-messages.mjs";
import { checkGrokConnectorInputs, checkGrokFile, checkHeadlessInputs } from "./exclude-headless-messages.mjs";
import { collectPackages, OWN_FILES, renderThirdPartyLicenses } from "./write-legal-notices.mjs";

const PRODUCT = "AgenC Market for Grok Bot";
const FOLDER = "agenc-market";
const NODE = "24.24.0";
const cwd = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const git = (root, ...args) => execFileSync("git", ["--no-optional-locks", "-C", root, ...args], { encoding: "utf8" }).trim();
const json = file => JSON.parse(readFileSync(file, "utf8"));

const { values } = parseArgs({ options: {
  preview: { type: "boolean", default: false }, private: { type: "string" }, feed: { type: "string" }, out: { type: "string", default: "out/grok" },
} });
const { feed: feedFile, private: count, out } = values, preview = values.preview || count !== undefined;
if (feedFile !== undefined && !preview) throw Error("A release always gets the public release page and the release key.");
if (feedFile !== undefined && count !== undefined) throw Error("A private version has no release page.");
if (count !== undefined && !/^[1-9]\d{0,2}$/.test(count)) throw Error("Expected the number of the private version, for example --private 1.");
if (!preview) assertReleaseSource({ cwd, allow: false });
const protocol = realpathSync(process.env.AGENC_PROTOCOL_DIR || join(cwd, "../agenc-protocol"));
const manifest = json(join(cwd, "package.json"));
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw Error("Expected a release version.");
// Older than the release of the same number, so that one installs over it.
const version = count === undefined ? manifest.version : `${manifest.version}-preview.${count}`;
const pin = readWalletServicePin(cwd);
if (!preview && !pin.ship) throw Error("Review and approve the pinned service before releasing.");
const service = verifyWalletService({ projectRoot: cwd, pin });
const messages = grokEnabled(cwd) ? grokRelease(cwd) : null;
const texts = grokTexts(!!messages);
const helper = messages ? grokFiles(messages) : {};
if (git(protocol, "rev-parse", "HEAD") !== pin.source.commit || git(protocol, "status", "--porcelain"))
  throw Error("The wallet's source must be the clean, pinned protocol commit.");
const source = { desktop: git(cwd, "rev-parse", "HEAD"), protocol: pin.source.commit, revision: pin.surfaceRevision };
const dirty = !!git(cwd, "status", "--porcelain");
if (dirty && !preview) throw Error("Expected a clean checkout.");
const update = await readDesktopUpdateSource(cwd);
const feed = count !== undefined ? null : feedFile !== undefined ? json(feedFile) : { releases: update.feeds["linux-x64"].url.replace("/latest/download/", ""), signingPublicKey: update.signingPublicKey };
if (!preview && (update.kind !== "release" || !feed.releases.startsWith("https://"))) throw Error("Expected the public release page.");

/** What must never be compiled in: pilot tools, the other edition, tests and everything made for them. */
const PRIVATE = /(?:^|\/)(?:tools|tests?|tests-e2e|testing|testing-assets|fixtures?|src\/admin)\/|\.(?:test|spec|fixture|mock)\.|(?:^|\/)node_modules\/litesvm/;

/** Code of others inside this repository. Only what packaging/bot/NOTICE.md names may be compiled in. */
const OF_OTHERS = /^src\/(?:vendor\/(?!agenc-wallet\/)|main\/third-party\/)/;

/** One program from its entry, with the files that are really in it. */
async function bundle(options, checkInputs = checkHeadlessInputs) {
  const { outputFiles, metafile } = await build({ bundle: true, format: "esm", platform: "node", metafile: true, write: false, logLevel: "warning",
    logOverride: { "ignored-bare-import": "silent" }, ...options });
  const [output] = Object.values(metafile.outputs);
  checkInputs(metafile.inputs);
  const root = options.absWorkingDir;
  const inputs = Object.keys(output.inputs).filter(name => output.inputs[name].bytesInOutput > 0).map(name => resolve(root, name));
  return { bytes: Buffer.from(outputFiles[0].contents), inputs, imports: [...new Set(output.imports.map(({ path }) => path))].sort() };
}
const program = (entry, file) => bundle({
  plugins: [{ name: "version", setup(b) {
    b.onLoad({ filter: /package\.json$/ }, ({ path }) => path === join(cwd, "package.json") ? { contents: JSON.stringify({ ...manifest, version }), loader: "json" } : undefined);
  } }, ...(!messages ? [] : [file === "setup.mjs" ? grokInstaller(cwd) : { name: "grok-messages", setup(b) {
    b.onLoad({ filter: /messages-helper\.json$/ }, ({ path }) => path === join(cwd, "packaging/messages-helper.json")
      ? { contents: JSON.stringify({ ship: true, unsigned: { [TARGET]: messages.release.expected } }), loader: "json" } : undefined);
  } }])],
  absWorkingDir: cwd, entryPoints: [entry], outfile: join(cwd, "out", file), target: "node24", legalComments: "inline", minify: true,
  alias: { "agenc-catalog": join(protocol, "packages/agenc-wallet/src") },
  banner: { js: 'import { createRequire as agencRequire } from "node:module"; const require = agencRequire(import.meta.url);' },
  define: {
    __AGENC_MARKET_VERSION__: JSON.stringify(version), __AGENC_RELEASE_FEED__: JSON.stringify(feed),
    "import.meta.agencMarketOnly": String(!messages),
    ...messages && file === "setup.mjs" && { __AGENC_GROK_MESSAGES__: JSON.stringify(messages.pins) },
    __AGENC_CODEX_PLAN_PAID_JOBS__: JSON.stringify(planPaidJobsOn()),
    // Use ws built-in JS paths. The two optional native accelerators are absent from Grok.
    "process.env.WS_NO_BUFFER_UTIL": "true", "process.env.WS_NO_UTF_8_VALIDATE": "true",
  },
}, messages && file === "agenc-market.mjs" ? checkGrokConnectorInputs : checkHeadlessInputs);
/** The pinned service again, as scripts/vendor-agenc-wallet.mjs bundles it. Equal bytes prove the list of what is in it. */
const wallet = await bundle({
  absWorkingDir: protocol, entryPoints: [join(protocol, "packages/agenc-wallet/dist/cli.js")], outfile: join(cwd, "vendor/agenc-wallet-service.mjs"),
  target: "node22", external: ["litesvm"],
  banner: { js: "import { createRequire as __agencCreateRequire } from 'node:module'; const require = __agencCreateRequire(import.meta.url);" },
});
if (!wallet.bytes.equals(service)) throw Error("The built protocol packages are not the ones the pinned wallet service was made from. Build them again at the pinned commit.");

const programs = {
  "agenc-market.mjs": await program("src/main/headless/bot/main.ts", "agenc-market.mjs"),
  "setup.mjs": await program("src/main/headless/bot/package/main.ts", "setup.mjs"),
};
for (const [file, { inputs, imports }] of Object.entries(programs)) {
  const outside = imports.find(name => !isBuiltin(name));
  if (outside !== undefined) throw Error(`${file} needs ${outside}, which is not in the archive.`);
  const names = inputs.map(name => relative(name.startsWith(protocol + sep) ? protocol : cwd, name).split(sep).join("/"));
  const hidden = names.find(name => PRIVATE.test(name));
  if (hidden !== undefined) throw Error(`${file} would contain ${hidden}, which never ships.`);
  const others = names.find(name => OF_OTHERS.test(name));
  if (others !== undefined) throw Error(`${file} would contain ${others}. Name it with its license in packaging/bot/NOTICE.md first.`);
}

/** The npm package a compiled file belongs to, or the protocol package it comes from, or null for this repository. */
function packageFolder(file) {
  const marker = sep + "node_modules" + sep;
  const at = file.lastIndexOf(marker);
  if (at !== -1) {
    const parts = file.slice(at + marker.length).split(sep);
    return join(file.slice(0, at), "node_modules", ...parts.slice(0, parts[0].startsWith("@") ? 2 : 1));
  }
  if (file.startsWith(protocol + sep)) return join(protocol, ...relative(protocol, file).split(sep).slice(0, 2));
  if (file.startsWith(cwd + sep)) return null;
  throw Error("Unexpected file in the archive: " + file);
}
const all = [wallet, ...Object.values(programs)];
const folders = [...new Set(all.flatMap(({ inputs }) => inputs.map(packageFolder)))].filter(folder => folder !== null).sort();
for (const folder of folders) if (!existsSync(join(folder, "package.json"))) throw Error("Missing package information for " + basename(folder));
const own = folders.filter(folder => dirname(folder) === join(protocol, "packages"));
const packages = collectPackages(folders.filter(folder => !own.includes(folder)));
if (packages.length === 0 || own.length === 0) throw Error("Missing third-party license inventory.");

/** Where npm got a package from, with the digest its lockfile names. */
const locked = new Map([cwd, protocol].flatMap(root => Object.entries(json(join(root, "package-lock.json")).packages)
  .filter(([path, row]) => path.includes("node_modules/") && row.integrity)
  .map(([path, row]) => [`${row.name ?? path.slice(path.lastIndexOf("node_modules/") + 13)}@${row.version}`, row])));
const component = ({ name, version, license }) => {
  const row = locked.get(`${name}@${version}`);
  if (row === undefined) throw Error(`No lockfile names ${name} ${version}.`);
  const ref = `pkg:npm/${name.replace("@", "%40")}@${version}`;
  return { type: "library", "bom-ref": ref, name, version, purl: ref,
    licenses: license === null ? [] : [/ (?:OR|AND|WITH) |^\(/.test(license) ? { expression: license } : { license: { id: license } }],
    externalReferences: [{ type: "distribution", url: row.resolved, hashes: [{ alg: "SHA-512", content: Buffer.from(row.integrity.replace("sha512-", ""), "base64").toString("hex") }] }] };
};

const dist = resolve(cwd, out);
mkdirSync(dist, { recursive: true });
const temp = mkdtempSync(join(dist, ".assemble-"));
const root = join(temp, FOLDER);
const name = preview && count === undefined ? botArchiveName(version).replace(".tar.gz", "-preview.tar.gz") : botArchiveName(version);
try {
  mkdirSync(join(root, "legal"), { recursive: true });
  if (messages) mkdirSync(join(root, "agenc-messages"), { mode: 0o700 });
  const files = [];
  const put = (file, value, mode = 0o644) => {
    checkGrokFile(file, value, messages?.pins);
    writeFileSync(join(root, file), value, { flag: "wx", mode });
    chmodSync(join(root, file), mode);
    files.push(file);
  };
  put("agenc-market", readFileSync(join(cwd, "packaging/bot/agenc-market")), 0o755);
  for (const [file, { bytes }] of Object.entries(programs)) put(file, bytes);
  put("service.mjs", service);
  for (const [file, bytes] of Object.entries(helper)) put(file, bytes, MESSAGE_FILES[file].mode);
  put("README.md", guide(readFileSync(join(cwd, texts.guide), "utf8"), count !== undefined));
  put("legal/NOTICE.txt", readFileSync(join(cwd, texts.notice)));
  for (const [file, to] of OWN_FILES) if (to !== "NOTICE.txt") put("legal/" + to, readFileSync(join(cwd, file)));
  for (const folder of own) put(`legal/${basename(folder)}-LICENSE.txt`, readFileSync(join(folder, "LICENSE")));
  put("legal/THIRD-PARTY-LICENSES.txt", renderThirdPartyLicenses(packages, { product: PRODUCT, version }));
  // A package that only names its license gets the text of that license.
  for (const id of new Set(packages.filter(({ texts }) => texts.length === 0).map(({ license }) => license))) {
    put(`legal/${id}.txt`, readFileSync(join(cwd, "packaging/licenses", `${id}.txt`)));
  }
  put("components.cdx.json", JSON.stringify({
    bomFormat: "CycloneDX", specVersion: "1.6", version: 1,
    metadata: { component: { type: "application", "bom-ref": FOLDER, name: PRODUCT, version, licenses: [{ license: { id: json(join(cwd, "package.json")).license } }] } },
    components: [
      ...(messages ? [messages.component] : []),
      ...own.map(folder => json(join(folder, "package.json"))).map(({ name, version, license }) =>
        ({ type: "library", "bom-ref": `${name}@${version}`, name, version, licenses: [{ license: { id: license } }],
          externalReferences: [{ type: "vcs", url: `https://github.com/${pin.source.repository}`, comment: pin.source.commit }] })),
      ...packages.map(component),
    ],
  }, null, 2) + "\n");
  put("build.json", JSON.stringify({
    version, preview, dirty, source, node: NODE, feed,
    wallet: { version: pin.version, sha256: pin.bundle.sha256, ship: pin.ship },
    messages: messages?.pins,
    programs: Object.fromEntries(Object.entries(programs).map(([file, { bytes, imports }]) => [file, { sha256: sha256(bytes), imports }])),
  }, null, 2) + "\n");
  put("SHA256SUMS", files.sort().map(file => `${sha256(readFileSync(join(root, file)))}  ${file}\n`).join(""));
  const archive = join(dist, name);
  await tar.create({ cwd: temp, portable: true, noMtime: true, noDirRecurse: true, gzip: { level: 9 }, file: archive },
    files.sort().map(file => FOLDER + "/" + file));
  const bytes = readFileSync(archive);
  writeFileSync(archive + ".sha256", `${sha256(bytes)}  ${name}\n`);
  // The release key signs this file (npm run update:sign). `agenc-market update` reads it from the newest release.
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  if (!preview) {
    rmSync(join(dist, BOT_CHANNEL_FILE + ".sig"), { force: true });
    writeFileSync(join(dist, BOT_CHANNEL_FILE), `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${name}\nsha512: ${sha512}\n`);
  }
  console.log(JSON.stringify({ version, preview, dirty, source, name, size: bytes.length, sha256: sha256(bytes), files: files.length, packages: packages.length }));
} finally { rmSync(temp, { recursive: true, force: true }); }
