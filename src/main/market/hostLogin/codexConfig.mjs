import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { parse } from "../../third-party/smol-toml.mjs";

// Return null before allocating or reading when the caller's byte limit is exceeded.
export function readStoreMode(path, maxBytes) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Unsupported config file.");
    if (stat.size > maxBytes) return null;
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used !== stat.size) throw new Error("Config changed during read.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used));
    const mode = parse(text, { integersAsBigInt: "asNeeded" }).cli_auth_credentials_store;
    if (mode === undefined) return "file";
    if (mode === "file" || mode === "auto" || mode === "keyring" || mode === "ephemeral") return mode;
    throw new Error("Unsupported credential store.");
  } finally { closeSync(fd); }
}
