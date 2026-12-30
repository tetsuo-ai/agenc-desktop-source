// The three files belong to a program version. Nothing here creates a profile or starts ARC.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const TARGET = "linux-x64";
export const ARC = "agenc-messages/arc";
export const RELAY = "agenc-messages/relay.txt";
export const LICENSES = "legal/ARC-LICENSES.txt";
export const FILES = {
  [ARC]: { pin: "buildSha256", mode: 0o700, max: 200 * 1024 * 1024 },
  [RELAY]: { pin: "descriptorSha256", mode: 0o600, max: 4096 },
  [LICENSES]: { pin: "noticesSha256", mode: 0o600, max: 16 * 1024 * 1024 },
};

export function checkBytes(name, bytes, pins) {
  const { pin, max } = FILES[name];
  if (pins?.target !== TARGET || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > max ||
      createHash("sha256").update(bytes).digest("hex") !== pins[pin])
    throw Error(`The Messages file ${name} differs from its SHA-256 pin.`);
}

// SHA256SUMS covers bytes, but cannot distinguish an executable from a data file or detect a hard link.
export function checkFiles(folder, pins) {
  for (const dir of ["agenc-messages", "legal"]) {
    const path = join(folder, dir);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isDirectory() || info.mode & 0o022 || (dir === "agenc-messages" && readdirSync(path).length !== 2))
      throw Error("Check the installed Messages and legal folders.");
  }
  for (const [name, { mode, max }] of Object.entries(FILES)) {
    const path = join(folder, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.nlink !== 1 || (info.mode & 0o7777) !== mode || info.size > max)
      throw Error(`Check the Messages file ${name} and its permissions.`);
    checkBytes(name, readFileSync(path), pins);
  }
}
