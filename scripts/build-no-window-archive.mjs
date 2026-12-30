#!/usr/bin/env node
// Run after electron-builder has verified and staged the Linux x64 Core.
// Never tar the whole resources tree. It also holds Electron and the wallet.
import { execFileSync } from "node:child_process";
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertReleaseSource } from "./assert-release-source.mjs";
import { excludeHeadlessMessages } from "./exclude-headless-messages.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));
const json = file => JSON.parse(readFileSync(file, "utf8"));

// This helper loads the system keyring and needs glibc 2.34. Core disables
// keyring access over pipes. Leave the windowed installation unchanged.
const keyring = "node_modules/@tetsuo-ai/runtime/dist/agenc-secret-service-helper";

// Keep Core's relative .bin links intact. Only permit targets that are
// regular files inside this same input. A directory link, chain or cycle
// cannot change the meaning of a later path.
function stageTree(source, destination, omit) {
  if (!lstatSync(source).isDirectory()) throw new Error(`Expected a folder at ${source}`);
  const files = new Set();
  const links = [];
  function visit(folder) {
    mkdirSync(join(destination, folder));
    for (const entry of readdirSync(join(source, folder), { withFileTypes: true })) {
      const name = join(folder, entry.name);
      excludeHeadlessMessages(name);
      if (name === omit) continue;
      const path = join(source, name);
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) {
        copyFileSync(path, join(destination, name), constants.COPYFILE_FICLONE);
        if (!omit || /\.(?:[cm]?js|json|html|txt)$/i.test(name))
          excludeHeadlessMessages(name, readFileSync(join(destination, name)));
        files.add(name);
      } else if (entry.isSymbolicLink()) links.push(name);
      else throw new Error(`Cannot package special file ${path}`);
    }
  }
  visit("");
  if (!files.size) throw new Error(`Empty folder at ${source}`);
  for (const name of links) {
    const target = readlinkSync(join(source, name));
    const local = join(dirname(name), target);
    if (isAbsolute(target) || !files.has(local) || relative(dirname(name), local) !== target) {
      throw new Error(`Unsafe or missing link target at ${name}`);
    }
    symlinkSync(target, join(destination, name));
  }
}

export function buildNoWindowArchive({
  version = json(join(project, "package.json")).version,
  outputDirectory = join(project, "dist/updates/linux-x64"),
  coreDirectory = join(outputDirectory, "linux-unpacked/resources/agenc-core"),
  webDirectory = join(project, "out/agenc-web"),
  legalDirectory = join(project, "build/legal"),
  testBuild = false,
} = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a numeric Desktop version");
  const prefix = `agenc-desktop-${version}`;
  const name = `AgenC-${version}-linux-x64-no-window${testBuild ? "-test" : ""}.tar.gz`;
  const output = resolve(outputDirectory, name);
  mkdirSync(outputDirectory, { recursive: true });
  const work = mkdtempSync(join(outputDirectory, ".no-window-"));
  const root = join(work, prefix);
  const resources = join(root, "resources");
  try {
    mkdirSync(join(root, "bin"), { recursive: true });
    mkdirSync(resources);
    if (testBuild) writeFileSync(join(root, ".test-build"), "Local build only.\n");
    copyFileSync(join(project, "build/linux/agenc-desktop-launcher"), join(root, "bin/agenc-desktop"));
    stageTree(coreDirectory, join(resources, "agenc-core"), keyring);
    stageTree(webDirectory, join(resources, "agenc-web"));
    stageTree(legalDirectory, join(resources, "legal"));
    const core = json(join(resources, "agenc-core/runtime-manifest.json"));
    const web = json(join(resources, "agenc-web/build.json"));
    if (core.platform !== "linux" || core.arch !== "x64" || !core.sourceCommit ||
        web.schemaVersion !== 1 || web.coreCommit !== core.sourceCommit || web.version !== version) {
      throw new Error("Check the Desktop version and Core commit in the staged Linux and web builds");
    }
    const node = lstatSync(join(resources, "agenc-core/node_modules/.agenc-node/bin/node"));
    if (!node.isFile() || !(node.mode & 0o111)) throw new Error("Missing executable private Node");

    // GNU tar normally sorts one folder at a time. Sort the complete names
    // as bytes, including folder slashes, and write exactly that inventory.
    const entries = [prefix + "/", ...readdirSync(root, { recursive: true, withFileTypes: true }).map(entry =>
      relative(work, join(entry.parentPath, entry.name)) + (entry.isDirectory() ? "/" : ""))];
    const sorted = entries.map(path => Buffer.from(path + "\0")).sort(Buffer.compare);
    execFileSync("tar", [
      "--create", "--format=gnu", "--numeric-owner", "--owner=0", "--group=0", "--mtime=@0",
      "--mode=a=rX,u+rw", "--no-recursion", "--hard-dereference", "--use-compress-program=gzip -n",
      "--file", name, "--null", "--files-from=-",
    ], { cwd: work, input: Buffer.concat(sorted), env: { PATH: process.env.PATH, LC_ALL: "C" } });
    renameSync(join(work, name), output);
    return output;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// The release job compares the extracted archive with the staged Core and
// scans the same files in the deb. Electron has a separate glibc floor.
export function checkWebGlibc(report) {
  const root = "/opt/AgenC/resources/agenc-core/";
  let node = false;
  for (const line of report.split("\n")) {
    const [version, ...parts] = line.split(" ");
    const path = parts.join(" ");
    if (!path.startsWith(root) || path === root + keyring) continue;
    const match = /^GLIBC_(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version);
    if (!match || +match[1] > 2 || (+match[1] === 2 &&
        (+match[2] > 28 || (+match[2] === 28 && Number(match[3]) > 0)))) {
      throw new Error(`The no-window archive needs ${version} for ${path}. The limit is GLIBC_2.28.`);
    }
    if (path === root + "node_modules/.agenc-node/bin/node") node = true;
  }
  if (!node) throw new Error("Missing private Node in the glibc report");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { bypassed } = assertReleaseSource({ cwd: project });
  console.log(buildNoWindowArchive({ testBuild: bypassed }));
}
