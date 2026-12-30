#!/usr/bin/env node
/**
 * Writes build/legal/, the legal files every AgenC Desktop build ships. electron-builder copies the
 * folder to Resources/legal on macOS and resources/legal elsewhere (extraResources in
 * electron-builder.yml), and Settings > About opens two of them.
 *
 *   LICENSE.txt, EULA.txt, NOTICE.txt   copies of LICENSE, EULA.md and NOTICE.md
 *   THIRD-PARTY-LICENSES.txt            every npm package the app ships, with its license texts
 *   agenc-core-LICENSE.txt              the MIT license of AgenC Core and its client
 *   agenc-wallet-LICENSE.txt            the MIT license of the AgenC wallet service and its client
 *   ARC-LICENSES.txt                    Messages helper notices added to the app only, after packing
 *   <font>-OFL.txt                      the license of each font the renderer bundles
 *   electron-LICENSE.txt                Electron's license, from node_modules/electron/dist
 *   LICENSES.chromium.html              the licenses of Chromium and its parts, from there too
 *
 * The packages are exactly what ships:
 *   - the production dependency tree, as electron-builder computes it to copy node_modules into
 *     the app (the beforePack hook runs the same collector with the active packager);
 *   - the packages electron-vite bundled into out/main, out/preload and out/renderer, as each build
 *     recorded them in bundled-packages.json (electron.vite.config.ts).
 * A record that is missing, or that does not describe the files beside it, stops this. So does a
 * shipped package that has neither a license field nor a license file, a bundled font without a
 * known license, and code bundled from outside any npm package or this repository.
 *
 *   node scripts/write-legal-notices.mjs [--out <dir>]
 *
 * electron-builder runs it for every packed target (scripts/electron-builder-before-pack.cjs), after
 * the vite build and before anything is packed.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MESSAGES_NOTICES, OWN_FILES } from "./legal-files.mjs";

export { MESSAGES_NOTICES, OWN_FILES };

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const LEGAL_DIRECTORY = "build/legal";
export const BUNDLE_TARGETS = ["main", "preload", "renderer"];
export const BUNDLE_RECORD = "bundled-packages.json";

/**
 * The MIT licenses of AgenC's own open source parts the app ships: AgenC Core (its runtime and the
 * client in src/vendor/agenc-sdk) and the AgenC wallet (its service and the client in
 * src/vendor/agenc-wallet). The vendored copies carry the same text as their repositories.
 */
export const AGENC_OPEN_SOURCE_FILES = [
  ["src/vendor/agenc-sdk/LICENSE", "agenc-core-LICENSE.txt"],
  ["src/vendor/agenc-wallet/LICENSE", "agenc-wallet-LICENSE.txt"],
];

/** Electron's files, from the Electron the app is built with. */
export const ELECTRON_FILES = [
  ["LICENSE", "electron-LICENSE.txt"],
  ["LICENSES.chromium.html", "LICENSES.chromium.html"],
];

/** Fonts of this repository the renderer may bundle, each with the license file kept beside it. */
export const FONT_LICENSES = {
  "src/renderer/assets/fonts/InterVariable.woff2": "src/renderer/assets/fonts/Inter-OFL.txt",
  "src/renderer/assets/fonts/CaveatVariable.ttf": "src/renderer/assets/fonts/Caveat-OFL.txt",
};

/**
 * Bundled modules that are no file: helpers a build tool adds, named by the package whose code
 * they are. Vite carries its CommonJS support (@rollup/plugin-commonjs) inside its own files.
 */
export const VIRTUAL_MODULE_PACKAGES = {
  "commonjsHelpers.js": "node_modules/vite",
  "vite/preload-helper.js": "node_modules/vite",
  "vite/modulepreload-polyfill.js": "node_modules/vite",
};

const FONT_FILE = /\.(?:woff2?|ttf|otf|eot)$/i;
const LICENSE_FILE = /^(?:licen[cs]e|copying|notice)(?:[.\-_].*)?$/i;
const RULE = "=".repeat(80);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const slash = (path) => path.split(sep).join("/");

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${what} (${file}) could not be read: ${error.message}`);
  }
}

/** Every file in a folder, as paths relative to it with forward slashes. */
function filesIn(folder, prefix = "") {
  const files = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...filesIn(join(folder, entry.name), path));
    else files.push(path);
  }
  return files;
}

/**
 * The packages one electron-vite target bundled, from its record, after checking that the record
 * describes exactly the files of that output folder.
 */
export function readBundleRecord(root, target) {
  const folder = join(root, "out", target);
  const file = join(folder, BUNDLE_RECORD);
  const rebuild = "Build it again with electron-vite build (electron.vite.config.ts) before packaging.";
  if (!existsSync(file)) throw new Error(`out/${target}/${BUNDLE_RECORD} is missing, so the packages bundled into out/${target} are unknown. ${rebuild}`);
  const record = readJson(file, `The bundle record of out/${target}`);
  const lists = ["packages", "virtual", "outside"];
  if (record?.schemaVersion !== 1 || lists.some((key) => !Array.isArray(record[key]) || record[key].some((item) => typeof item !== "string"))
    || record.files === null || typeof record.files !== "object" || (record.assets !== undefined && (record.assets === null || typeof record.assets !== "object"))) {
    throw new Error(`out/${target}/${BUNDLE_RECORD} is not a bundle record this script reads. ${rebuild}`);
  }
  const listed = Object.keys(record.files).sort();
  const present = filesIn(folder).filter((name) => name !== BUNDLE_RECORD).sort();
  const extra = present.filter((name) => !Object.hasOwn(record.files, name));
  const missing = listed.filter((name) => !present.includes(name));
  const changed = listed.filter((name) => present.includes(name) && sha256(readFileSync(join(folder, name))) !== record.files[name]);
  if (extra.length + missing.length + changed.length > 0) {
    const say = (what, names) => (names.length === 0 ? [] : [`${what}: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`]);
    throw new Error(`out/${target} is not the build its ${BUNDLE_RECORD} describes (${[...say("not in the record", extra), ...say("missing", missing), ...say("changed", changed)].join("; ")}). ${rebuild}`);
  }
  if (record.outside.length > 0) {
    throw new Error(`out/${target} bundles files that are neither in this repository nor in an npm package, so their licenses are unknown: ${record.outside.join(", ")}`);
  }
  const unknown = record.virtual.filter((id) => !Object.hasOwn(VIRTUAL_MODULE_PACKAGES, id));
  if (unknown.length > 0) {
    throw new Error(`out/${target} bundles generated modules this script cannot attribute to a package: ${unknown.join(", ")}. Name the package each comes from in VIRTUAL_MODULE_PACKAGES.`);
  }
  return {
    packages: [...record.packages, ...record.virtual.map((id) => VIRTUAL_MODULE_PACKAGES[id])],
    assets: record.assets ?? {},
  };
}

/** The bundled fonts of this repository, each with its license file. A font without one stops the build. */
export function bundledFontLicenses(root, records) {
  const licenses = new Map();
  for (const [target, record] of records) {
    for (const [asset, originals] of Object.entries(record.assets)) {
      for (const original of originals) {
        if (!FONT_FILE.test(original) || original.startsWith("node_modules/") || original.includes("/node_modules/")) continue;
        const license = FONT_LICENSES[original];
        if (license === undefined) {
          throw new Error(`out/${target}/${asset} is the font ${original}, and no license is known for it. Keep its license file beside it and name both in FONT_LICENSES.`);
        }
        if (!existsSync(join(root, license))) throw new Error(`The license of ${original}, ${license}, is missing.`);
        licenses.set(original, license);
      }
    }
  }
  return [...licenses.values()].sort();
}

/** Use the same collector as appFileCopier.computeNodeModuleFileSets in electron-builder 26. */
export async function collectProductionTree(root, info) {
  const require = createRequire(import.meta.url);
  const { collectNodeModulesWithLogging } = require("app-builder-lib/out/util/appFileCopier");
  // For the standalone notices command, mirror the single-package Desktop packager.
  const standalone = info === undefined;
  const tempDirManager = standalone ? new (require("builder-util").TmpDir)("legal") : info.tempDirManager;
  try {
    if (standalone) {
      const { determinePackageManagerEnv } = require("app-builder-lib/out/node-module-collector");
      const manager = await determinePackageManagerEnv({ projectDir: root, appDir: root, workspaceRoot: undefined }).value;
      const originalMetadata = readJson(join(root, "package.json"), "package.json");
      info = {
        projectDir: root, appDir: root, tempDirManager, originalMetadata, nodePackageName: originalMetadata.name,
        getPackageManager: () => manager.pm,
        getWorkspaceRoot: async () => (await manager.workspaceRoot) || root,
      };
    }
    // Builder 26 warns on missing modules by default. Require a complete inventory without
    // changing the packager's config or taking ownership of its temporary directory.
    const strict = Object.create(info, { config: { value: { ...info.config, allowMissingDependencies: false } } });
    return await collectNodeModulesWithLogging({ info: strict });
  } finally {
    if (standalone) await tempDirManager.cleanup();
  }
}

/** Walk the destination tree, including packages nested under a conflicting version. */
export async function productionDependencies(root, dependencies) {
  const tree = dependencies === undefined ? await collectProductionTree(root) : dependencies;
  const folders = [];
  const walk = (dir, list, ancestors) => {
    if (!Array.isArray(list)) throw new Error("Invalid electron-builder dependency list for " + dir);
    const visible = new Set(ancestors);
    for (const entry of list) {
      if (!entry?.name || typeof entry.dir !== "string" || !isAbsolute(entry.dir) || entry.conflictDependency !== undefined) {
        throw new Error("Invalid electron-builder 26 dependency entry in " + dir);
      }
      visible.add(entry.name);
    }
    // The collector can return an empty array before checking its missing-module summary.
    // Also reject partial collections. A required dependency may be hoisted to any ancestor.
    const pkg = readJson(join(dir, "package.json"), "A shipped package's package.json");
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      if (!visible.has(name) && !Object.hasOwn(pkg.optionalDependencies ?? {}, name)) {
        throw new Error('Missing production dependency ' + name + ' required by ' + pkg.name);
      }
    }
    for (const entry of list) {
      folders.push(entry.dir);
      walk(entry.dir, entry.dependencies === undefined ? [] : entry.dependencies, visible);
    }
  };
  walk(root, tree, []);
  return folders;
}

function licenseField(manifest) {
  const one = (value) => (typeof value === "string" ? value : typeof value?.type === "string" ? value.type : null);
  if (manifest.license !== undefined) return one(manifest.license);
  if (Array.isArray(manifest.licenses)) {
    const all = manifest.licenses.map(one).filter((value) => value !== null);
    return all.length === 0 ? null : all.length === 1 ? all[0] : `(${all.join(" OR ")})`;
  }
  return null;
}

/** License, licence, copying and notice files anywhere in a package but its own node_modules. */
function licenseFiles(folder, prefix = "") {
  const found = [];
  for (const entry of readdirSync(join(folder, prefix), { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") found.push(...licenseFiles(folder, path));
    } else if (LICENSE_FILE.test(entry.name) && statSync(join(folder, path)).isFile()) {
      found.push(path);
    }
  }
  return found;
}

const normalizeText = (text) => text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/\s+$/, "");

/** One package: its name, version, license field and license texts. */
export function describePackage(folder) {
  const manifest = readJson(join(folder, "package.json"), "A shipped package's package.json");
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string") throw new Error(`${folder}/package.json names no package and version`);
  const license = licenseField(manifest);
  const paths = licenseFiles(folder).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  const named = /^SEE LICEN[CS]E IN (.+)$/i.exec(license ?? "")?.[1]?.trim();
  if (named !== undefined && existsSync(join(folder, named)) && !paths.includes(slash(named))) paths.push(slash(named));
  const texts = paths.map((path) => ({ path, text: normalizeText(readFileSync(join(folder, path), "utf8")) })).filter((file) => file.text !== "");
  return { name: manifest.name, version: manifest.version, license, texts };
}

/**
 * The packages that ship, one entry per name and version, with every license text of every copy.
 * Fails when one has neither a license field nor a license file, or says it is UNLICENSED.
 */
export function collectPackages(folders) {
  const byId = new Map();
  for (const folder of folders) {
    const described = describePackage(folder);
    const id = `${described.name}@${described.version}`;
    const entry = byId.get(id) ?? { name: described.name, version: described.version, license: described.license, texts: [] };
    if (entry.license === null) entry.license = described.license;
    for (const file of described.texts) {
      if (!entry.texts.some((known) => known.text === file.text)) entry.texts.push(file);
    }
    byId.set(id, entry);
  }
  const packages = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }));
  const unlicensed = packages.filter((entry) => (entry.license === null && entry.texts.length === 0) || /^UNLICENSED$/i.test(entry.license ?? ""));
  if (unlicensed.length > 0) {
    throw new Error(`These shipped packages have no license the app may ship them under (no license field and no license file, or UNLICENSED): ${unlicensed.map((entry) => `${entry.name}@${entry.version}`).join(", ")}`);
  }
  return packages;
}

/** THIRD-PARTY-LICENSES.txt: the list of packages, then each license text once. */
export function renderThirdPartyLicenses(packages, { product = "AgenC Desktop", version } = {}) {
  const texts = new Map();
  for (const entry of packages) {
    for (const file of entry.texts) {
      const users = texts.get(file.text) ?? [];
      users.push(`${entry.name} ${entry.version} (${file.path})`);
      texts.set(file.text, users);
    }
  }
  const lines = [
    `${product}${version ? ` ${version}` : ""}: third-party software`,
    "",
    `${product} includes the npm packages listed below. Each keeps its own license. The list gives`,
    "each package's version and the license its package.json states. After the list comes the full",
    "text of every license and notice file the packages carry, each text once, with the packages",
    "that carry it.",
    "",
    `Packages (${packages.length}):`,
    "",
    ...packages.map((entry) => `  ${entry.name} ${entry.version}: ${entry.license ?? "no license field"}${entry.texts.length === 0 ? " (no license file in the package)" : ""}`),
  ];
  for (const [text, users] of texts) {
    lines.push("", RULE, ...users.map((user) => `${user}:`), RULE, "", text);
  }
  return `${lines.join("\n")}\n`;
}

/** Writes the legal folder. Returns what it wrote. */
export async function writeLegalNotices({
  root = REPO_ROOT,
  outDir = join(root, LEGAL_DIRECTORY),
  dependencies,
  requireElectronNotices = false,
  log = () => {},
} = {}) {
  const project = realpathSync(root);
  const records = BUNDLE_TARGETS.map((target) => [target, readBundleRecord(project, target)]);
  const bundled = records.flatMap(([, record]) => record.packages.map((path) => {
    if (isAbsolute(path) || slash(path).split("/").includes("..")) throw new Error(`A bundle record names a package outside this repository: ${path}`);
    return join(project, path);
  }));
  const fonts = bundledFontLicenses(project, records);
  for (const [source] of [...OWN_FILES, ...AGENC_OPEN_SOURCE_FILES]) {
    if (!existsSync(join(project, source))) throw new Error(`${source} is missing; every build ships it.`);
  }
  const shipped = [...await productionDependencies(project, dependencies), ...bundled];
  const missing = shipped.filter((folder) => !existsSync(join(folder, "package.json")));
  if (missing.length > 0) throw new Error(`These shipped packages are not installed: ${missing.map((folder) => slash(relative(project, folder))).join(", ")}`);
  const packages = collectPackages([...new Set(shipped.map((folder) => realpathSync(folder)))]);
  const { version } = readJson(join(project, "package.json"), "package.json");

  const electron = join(project, "node_modules", "electron", "dist");
  const electronMissing = ELECTRON_FILES.filter(([source]) => !existsSync(join(electron, source))).map(([source]) => source);
  if (electronMissing.length > 0 && requireElectronNotices) {
    throw new Error(`node_modules/electron/dist has no ${electronMissing.join(" and no ")}: install Electron (node node_modules/electron/install.js) so the build ships its licenses.`);
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const written = [];
  const copy = (from, name) => {
    copyFileSync(from, join(outDir, name));
    written.push(name);
  };
  for (const [source, name] of OWN_FILES) copy(join(project, source), name);
  const thirdParty = renderThirdPartyLicenses(packages, { version });
  writeFileSync(join(outDir, "THIRD-PARTY-LICENSES.txt"), thirdParty);
  written.push("THIRD-PARTY-LICENSES.txt");
  for (const [source, name] of AGENC_OPEN_SOURCE_FILES) copy(join(project, source), name);
  for (const license of fonts) copy(join(project, license), license.split("/").at(-1));
  for (const [source, name] of ELECTRON_FILES) {
    if (existsSync(join(electron, source))) copy(join(electron, source), name);
  }
  if (electronMissing.length > 0) log(`node_modules/electron/dist has no ${electronMissing.join(" and no ")}; the folder goes without`);
  const bytes = Buffer.byteLength(thirdParty);
  const summary = `${slash(relative(project, outDir)) || "."}: ${written.length} files; THIRD-PARTY-LICENSES.txt lists ${packages.length} packages (${bytes} bytes)`;
  log(summary);
  return { outDir, files: written, packages, thirdPartyBytes: bytes, summary };
}

function invokedAsScript() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function main() {
  try {
    const args = process.argv.slice(2);
    const at = args.indexOf("--out");
    if (args.some((arg, index) => arg !== "--out" && index !== at + 1) || (at !== -1 && args[at + 1] === undefined)) {
      throw new Error("Usage: node scripts/write-legal-notices.mjs [--out <dir>]");
    }
    await writeLegalNotices({ ...(at === -1 ? {} : { outDir: resolve(args[at + 1]) }), log: (line) => console.log(`[legal] ${line}`) });
  } catch (error) {
    console.error(`write-legal-notices: ${error.message}`);
    process.exitCode = 1;
  }
}

if (invokedAsScript()) void main();
