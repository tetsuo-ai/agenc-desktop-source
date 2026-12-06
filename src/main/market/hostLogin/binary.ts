import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createReadStream, createWriteStream, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import pins from "../../../../packaging/host-login/binaries.json";
import { overridesHonored } from "./home.js";
type HostLoginId = "codex" | "agy";

interface Target { url: string; archiveSha256: string | null; member: string; sha256: string }
const table = pins as unknown as Record<HostLoginId, { version: string; targets: Record<string, Target> }>;
async function sha(file: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

export const hostTarget = (platform = process.platform, arch = process.arch) => platform + "-" + arch;
export const pinnedBinary = (id: HostLoginId, target = hostTarget()) => table[id].targets[target] ?? null;

/**
 * The official executable for this host, pinned by SHA-256. It is downloaded
 * once into AgenC's own folder, never taken from the seller's PATH.
 * AGENC_HOST_LOGIN_<ID>_BINARY names a local executable for development and tests,
 * and is ignored in a packaged build.
 */
export async function ensureHostBinary(id: HostLoginId, folder: string, signal: AbortSignal, target = hostTarget(), get: typeof fetch = fetch): Promise<string> {
  signal.throwIfAborted();
  const override = process.env["AGENC_HOST_LOGIN_" + id.toUpperCase() + "_BINARY"];
  if (override && overridesHonored()) return override;
  const pin = pinnedBinary(id, target);
  if (!pin) throw new Error("This computer has no pinned " + (id === "codex" ? "Codex" : "Antigravity") + " program.");
  const dir = join(folder, id + "-" + table[id].version + "-" + pin.sha256.slice(0, 12));
  const exe = join(dir, id);
  try { if (await sha(exe, signal) === pin.sha256) return exe; } catch { /* Missing or unreadable cache entry. */ }
  signal.throwIfAborted();
  const res = await get(pin.url, { redirect: "follow", credentials: "omit", signal });
  signal.throwIfAborted();
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error("Download failed.");
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(folder, id + "-download-"));
  const archive = join(staging, "release.tgz");
  try {
    await pipeline(Readable.fromWeb(res.body, { signal }), createWriteStream(archive, { mode: 0o600 }), { signal });
    if (pin.archiveSha256 && await sha(archive, signal) !== pin.archiveSha256) throw new Error("The release archive differs from its pin.");
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const tar = spawn("tar", ["-xzf", archive, "-C", staging, pin.member], { stdio: "ignore", signal, killSignal: "SIGKILL" });
      tar.once("error", error => { if (tar.pid === undefined) reject(error); });
      tar.once("close", code => (code === 0 ? resolve() : reject(new Error("Extraction failed."))));
    });
    const extracted = join(staging, pin.member);
    if (await sha(extracted, signal) !== pin.sha256) throw new Error("The program differs from its pin.");
    signal.throwIfAborted();
    chmodSync(extracted, 0o700);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    renameSync(extracted, exe);
    return exe;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
