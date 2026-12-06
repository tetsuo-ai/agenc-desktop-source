import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import type { MarketServiceEntry } from "./marketHost.js";
import walletPin from "../../../packaging/wallet-service.json";

export function packagedWallet(file: string): MarketServiceEntry | null {
  const { bytes, sha256 } = walletPin.bundle;
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== bytes) return null;
    if (createHash("sha256").update(readFileSync(fd)).digest("hex") !== sha256) return null;
    return { file, kind: "bundle", sha256 };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Node imports the same bytes it verified. The real URL preserves the bundle's import.meta.url.
const loader = `
let entry, bytes;
export function initialize(data) { entry = data.url; bytes = data.bytes; }
export function resolve(specifier, context, next) {
  return specifier === entry ? {url:entry, shortCircuit:true} : next(specifier, context);
}
export function load(url, context, next) {
  return url === entry ? {format:"module", source:bytes, shortCircuit:true} : next(url, context);
}`;
export function walletArguments(entry: MarketServiceEntry): string[] {
  if (!entry.sha256) return [entry.file];
  const loaderUrl = "data:text/javascript;base64," + Buffer.from(loader).toString("base64");
  const bootstrap = `
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { register } from "node:module";
const file = process.argv[1];
const url = pathToFileURL(file).href;
const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
let bytes;
try {
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.size !== ${walletPin.bundle.bytes}) throw Error("Wallet bundle verification failed.");
  bytes = readFileSync(fd);
} finally { closeSync(fd); }
if (createHash("sha256").update(bytes).digest("hex") !== ${JSON.stringify(entry.sha256)}) throw Error("Wallet bundle verification failed.");
register(${JSON.stringify(loaderUrl)}, {data:{url,bytes}});
await import(url);`;
  return ["--input-type=module", "--eval", bootstrap, "--", entry.file];
}
