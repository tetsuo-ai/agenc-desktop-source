/** An unpacked package must be complete and unchanged before anything in it is used. */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isValidVersion } from "../../../updateManifest.js";

export const PACKAGE_FOLDER = "agenc-market";
export const LAUNCHER = "agenc-market";
export const SUMS = "SHA256SUMS";
export const BUILD = "build.json";
/** Written by the installer beside the files of a version. Only a folder that has it is ever deleted. */
export const MARKER = ".agenc-market-install";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const ROW = /^([0-9a-f]{64}) {2}(\S+)$/;

/** The files of a package as SHA256SUMS lists them. */
export function readSums(text: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const row of text.replace(/\n$/, "").split("\n")) {
    const [, digest, name] = ROW.exec(row) ?? [];
    if (digest === undefined || name === undefined || !NAME.test(name) || name === SUMS || files.has(name)) {
      throw new Error("The package's checksum list is damaged.");
    }
    files.set(name, digest);
  }
  return files;
}

function filesIn(folder: string, prefix = ""): string[] {
  return readdirSync(join(folder, prefix), { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return filesIn(folder, name + "/");
    if (!entry.isFile()) throw new Error("The package holds something that is not a plain file.");
    return [name];
  });
}

/** Every listed file with its exact bytes, and nothing else. Returns the version it says it is. */
export function verifyPackage(folder: string): string {
  if (!lstatSync(folder).isDirectory()) throw new Error("The package is missing.");
  const sums = readSums(readFileSync(join(folder, SUMS), "utf8"));
  const present = filesIn(folder).filter(name => name !== SUMS && name !== MARKER);
  const missing = [...sums.keys()].find(name => !present.includes(name));
  const extra = present.find(name => !sums.has(name));
  if (missing !== undefined) throw new Error(`The package is incomplete: ${missing} is missing.`);
  if (extra !== undefined) throw new Error(`The package holds a file that does not belong to it: ${extra}.`);
  for (const [name, digest] of sums) {
    if (createHash("sha256").update(readFileSync(join(folder, name))).digest("hex") !== digest) {
      throw new Error(`A file of the package was changed: ${name}.`);
    }
  }
  if (!sums.has(LAUNCHER) || !(lstatSync(join(folder, LAUNCHER)).mode & 0o100)) {
    throw new Error("The package has no command to start.");
  }
  const build = JSON.parse(readFileSync(join(folder, BUILD), "utf8"));
  if (import.meta.agencMarketOnly && Object.hasOwn(build, "messages"))
    throw new Error("This private preview cannot be used with this edition.");
  const { version } = build;
  if (!isValidVersion(version)) throw new Error("The package does not say which version it is.");
  return version;
}
