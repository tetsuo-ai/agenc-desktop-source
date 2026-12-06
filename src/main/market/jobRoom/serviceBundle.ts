// Only the owner-facing host can stage bytes. Customer requests, filenames in
// a task and model output never select a host file or a service version.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { builtPins } from "./pins.js";
import { roomSelfTest } from "./probe.js";
import { EXPORT_COMMAND, readExport, type ExportedFile } from "./files.js";
import { closeRoom, loadRoomAssets, openRoom, readyRoomHost, ROOM_LIMITS, roomArch, runInRoom,
  type Room, type RoomAssets, type RoomFile } from "./room.js";
import type { ServicePin } from "../../../vendor/agenc-wallet/seller-terms.js";

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const INPUT = "client-request.txt";
const MAX_BYTES = 4 * 1024 * 1024;

export interface ServiceDraft {
  files: readonly RoomFile[];
  entry: string;
  outputs: readonly string[];
  seconds: number;
  referenceFiles: boolean;
}

interface Manifest {
  version: 1;
  entry: string;
  outputs: string[];
  seconds: number;
  tools: string[];
  runtimeDigest: string;
  permissionDigest: string;
  capabilities: ServicePin["capabilities"];
  files: { name: string; bytes: number; sha256: string }[];
}

function runtimeDigest(assets: RoomAssets) {
  return hash(JSON.stringify(["guest-python-v1", assets.pin.arch, assets.pin.version, assets.pin.kernel.sha256, assets.pin.rootfs.sha256]));
}

/** Names are single guest path components. No host paths, plugins, network or credentials. */
export function serviceManifest(draft: ServiceDraft, assets: RoomAssets): Manifest {
  if (!Array.isArray(draft.files) || !draft.files.length || draft.files.length > 14 ||
      draft.files.reduce((n, f) => n + f.bytes.length, 0) > MAX_BYTES ||
      draft.files.some(f => !NAME.test(f.name) || f.name === INPUT || !f.bytes.length) ||
      new Set(draft.files.map(f => f.name.toLowerCase())).size !== draft.files.length ||
      !draft.entry.endsWith(".py") || !draft.files.some(f => f.name === draft.entry))
    throw new Error("Choose a Python entry point and up to 14 distinct files totalling 4 MB.");
  if (!Array.isArray(draft.outputs) || !draft.outputs.length || draft.outputs.length > 8 ||
      draft.outputs.some(name => !NAME.test(name)) || new Set(draft.outputs).size !== draft.outputs.length ||
      !Number.isSafeInteger(draft.seconds) || draft.seconds < 1 || draft.seconds > 120)
    throw new Error("Choose one to eight output filenames and a run limit of 1 to 120 seconds.");
  if (typeof draft.referenceFiles !== "boolean" || draft.referenceFiles !== (draft.files.length > 1))
    throw new Error("Enable read-only references for additional service assets.");
  const tools = draft.referenceFiles ? ["guest-python", "read-references"] : ["guest-python"];
  const requestedTools = (draft as ServiceDraft & { tools?: unknown }).tools;
  if (requestedTools !== undefined && JSON.stringify(requestedTools) !== JSON.stringify(tools))
    throw new Error("This tool set is outside the rehearsed guest permissions.");
  const outputs = [...draft.outputs].sort();
  const files = draft.files.map(f => ({ name: f.name, bytes: f.bytes.length, sha256: hash(f.bytes) }))
    .sort((a, b) => a.name < b.name ? -1 : 1);
  return { version: 1, entry: draft.entry, outputs, seconds: draft.seconds, tools,
    runtimeDigest: runtimeDigest(assets), permissionDigest: hash(JSON.stringify([tools, draft.seconds, outputs])),
    capabilities: draft.referenceFiles ? "5" : "1", files };
}

function pinFor(manifest: Manifest): ServicePin {
  return { digest: hash(JSON.stringify(manifest)), runtimeDigest: manifest.runtimeDigest,
    permissionDigest: manifest.permissionDigest, capabilities: manifest.capabilities };
}

export async function loadServiceBundle(dir: string, expected: ServicePin, assets: RoomAssets) {
  const raw = await readFile(join(dir, "manifest.json"));
  if (raw.length > 32768 || hash(raw) !== expected.digest) throw new Error("The rehearsed service manifest changed.");
  const manifest: Manifest = JSON.parse(raw.toString("utf8"));
  const receipt = JSON.parse(await readFile(join(dir, "passed.json"), "utf8"));
  if (receipt.passed !== true || receipt.digest !== expected.digest ||
      !Array.isArray(manifest.files) || manifest.files.length > 14)
    throw new Error("The service needs a successful rehearsal.");
  const files: RoomFile[] = [];
  let total = 0;
  for (const file of manifest.files) {
    if (!/^[0-9a-f]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 ||
        (total += file.bytes) > MAX_BYTES) throw new Error("Invalid service asset.");
    const p = join(dir, file.sha256);
    if ((await stat(p)).size !== file.bytes) throw new Error("A rehearsed file changed.");
    files.push({ name: file.name, bytes: await readFile(p) });
  }
  const check = serviceManifest({ ...manifest, files, referenceFiles: files.length > 1 }, assets);
  if (pinFor(check).digest !== expected.digest || expected.runtimeDigest !== check.runtimeDigest ||
      expected.capabilities !== check.capabilities || expected.permissionDigest !== check.permissionDigest)
    throw new Error("The service files, room image or permissions changed. Rehearse this version again.");
  return { manifest: check, files };
}

export async function runServiceBundle(room: Room, manifest: Manifest, files: readonly RoomFile[], request: string, signal?: AbortSignal) {
  if (!request.length || Buffer.byteLength(request) > 256 * 1024) throw new Error("Invalid service input size.");
  // Execute verified bytes from root-owned /inbox, never the writable working copy.
  // sha256sum reads back the reference set in the guest before the entry runs.
  const sums = manifest.files.map(f => f.sha256 + "  /inbox/" + f.name).join("\n");
  const command = "set -eu\nsha256sum -c --status <<'HASHES'\n" + sums + "\nHASHES\n" +
    "mkdir -p /work/outbox\nexec python3 -I /inbox/" + manifest.entry + " /inbox/" + INPUT;
  const result = await runInRoom(room, command, manifest.seconds, [...files, { name: INPUT, bytes: Buffer.from(request) }], signal);
  if (result.failure || result.exitCode !== 0 || result.truncated || result.timedOut) throw new Error("The service entry point failed in the room.");
  const printed = await runInRoom(room, EXPORT_COMMAND, manifest.seconds, [], signal);
  const output = !printed.failure && !printed.truncated && printed.exitCode === 0 ? readExport(printed.output) : null;
  if (!output || output.skipped.length || JSON.stringify(output.files.map(f => f.name).sort()) !== JSON.stringify(manifest.outputs))
    throw new Error("Repair the service outputs. Expected " + manifest.outputs.join(", ") + ".");
  return { files: output.files, exported: printed.output, answer: result.output.trim() || "Delivered " + manifest.outputs.join(", ") + ".", costUsd: 0 };
}

export interface RehearsalResult {
  pin: ServicePin;
  files: { name: string; sha256: string; bytes: number }[];
  tools: string[];
  costUsd: number;
}

/** Runs on the production host. Persist the immutable version only after export checks. */
export async function rehearseService(options: { stateDir: string; roomsDir: string; assetsDir: string; vfkit?: string },
  draft: ServiceDraft, sample: string, signal?: AbortSignal): Promise<RehearsalResult> {
  draft = { ...draft, outputs: [...draft.outputs], files: draft.files.map(f => ({ name: f.name, bytes: Buffer.from(f.bytes) })) };
  const host = await readyRoomHost(options.vfkit ? { vfkit: options.vfkit } : {});
  const arch = roomArch(host);
  const assets = await loadRoomAssets(options.assetsDir, arch, builtPins()[arch]);
  const manifest = serviceManifest(draft, assets);
  const pin = pinFor(manifest);
  await mkdir(options.roomsDir, { recursive: true, mode: 0o700 });
  if (!(await roomSelfTest(host, assets, options.roomsDir, ROOM_LIMITS, signal)).ok) throw new Error("The job room failed its self-test.");
  const dir = await mkdtemp(join(options.roomsDir, "rehearsal-"));
  let result: { files: ExportedFile[]; costUsd: number };
  try {
    const room = await openRoom(host, assets, join(dir, "room"));
    try { result = await runServiceBundle(room, manifest, draft.files, sample, signal); }
    finally { await closeRoom(room); }
  } finally { await rm(dir, { recursive: true, force: true }); }
  const folder = join(options.stateDir, "service-bundles", pin.digest);
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(dirname(folder), ".staging-"));
  const files = result.files.map(f => ({ name: f.name, bytes: f.bytes.length, sha256: hash(f.bytes) }));
  try {
    for (const file of draft.files) await writeFile(join(temp, hash(file.bytes)), file.bytes, { mode: 0o600, flush: true });
    await writeFile(join(temp, "manifest.json"), JSON.stringify(manifest), { mode: 0o600, flush: true });
    await writeFile(join(temp, "passed.json"), JSON.stringify({ passed: true, digest: pin.digest, files, costUsd: result.costUsd }), { mode: 0o600, flush: true });
    try { await rename(temp, folder); } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await loadServiceBundle(folder, pin, assets);
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
  return { pin, files, tools: manifest.tools, costUsd: result.costUsd };
}
