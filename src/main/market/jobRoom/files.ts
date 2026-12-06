/**
 * Files out of the room, on their way to the customer.
 *
 * When the agent has finished, one last command in the room prints the files
 * it left in /work/outbox (guest/export.py). This side reads that print-out
 * as strictly as if the stranger had written every byte of it, because after
 * a break-in inside the room they could have: a fixed shape, at most eight
 * files, each a plain name of a kind a delivery carries, at most 256 KB, and
 * really that kind of file. Nothing is opened, shown or run here. The bytes
 * are written to the agent's outbox under their sha-256, where the wallet
 * picks them up and publishes them with the delivery.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  deliveryFileProblem,
  deliveryFileType,
  MAX_DELIVERY_FILE_BYTES,
  MAX_DELIVERY_FILES,
  type DeliveryFile,
} from "../../../vendor/agenc-wallet/delivery-files.js";

/** The command that prints the room's finished files. */
export const EXPORT_COMMAND = "exec python3 -I /usr/local/lib/jobroom/export.py";
/** Making a large picture small enough can take a little while. */
export const EXPORT_SECS = 120;

export interface ExportedFile {
  readonly name: string;
  readonly bytes: Buffer;
}

export interface RoomExport {
  readonly files: ExportedFile[];
  /** Why a file was left behind, for the log. */
  readonly skipped: string[];
}

const HEADER = "JOBROOM-EXPORT 1";
const FILE_LINE = /^FILE ([A-Za-z0-9][A-Za-z0-9._-]{0,63}) ([1-9][0-9]{0,6})$/;
const SKIP_LINE = /^SKIP ([A-Za-z0-9._-]{1,64}) ([a-z0-9-]{1,40})$/;
const BASE64_LINE = /^[A-Za-z0-9+/]{1,76}={0,2}$/;

/**
 * Read the room's print-out of its finished files. Null when it is not
 * exactly the expected shape; a single file that is not acceptable is left
 * out and named in `skipped`.
 */
export function readExport(output: string): RoomExport | null {
  const lines = output.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== HEADER || lines.at(-1) !== "DONE") return null;
  const files: ExportedFile[] = [];
  const skipped: string[] = [];
  const names = new Set<string>();
  let index = 1;
  const last = lines.length - 1;
  while (index < last) {
    const line = lines[index]!;
    const skip = SKIP_LINE.exec(line);
    if (skip !== null) {
      skipped.push(`${skip[1]}: ${skip[2]}`);
      index += 1;
      continue;
    }
    const file = FILE_LINE.exec(line);
    if (file === null) return null;
    const name = file[1]!;
    const size = Number(file[2]);
    let encoded = "";
    index += 1;
    while (index < last && lines[index] !== "END") {
      if (!BASE64_LINE.test(lines[index]!) || encoded.length > MAX_DELIVERY_FILE_BYTES * 2) return null;
      encoded += lines[index];
      index += 1;
    }
    if (lines[index] !== "END") return null;
    index += 1;
    const bytes = Buffer.from(encoded, "base64");
    if (size > MAX_DELIVERY_FILE_BYTES || bytes.length !== size || bytes.toString("base64") !== encoded) {
      skipped.push(`${name}: wrong-size`);
    } else if (names.has(name.toLowerCase())) {
      skipped.push(`${name}: same-name-twice`);
    } else if (files.length >= MAX_DELIVERY_FILES) {
      skipped.push(`${name}: too-many-files`);
    } else if (deliveryFileProblem(name, bytes) !== null) {
      skipped.push(`${name}: not-a-file-a-delivery-carries`);
    } else {
      names.add(name.toLowerCase());
      files.push({ name, bytes });
    }
  }
  return { files, skipped };
}

/** Empty the agent's outbox: nothing from an earlier job goes out with this one. */
export async function emptyOutbox(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true });
}

/**
 * Leave the files for the wallet: each in the outbox under its sha-256.
 * Returns how the delivery lists them.
 */
export async function leaveInOutbox(dir: string, files: readonly ExportedFile[]): Promise<DeliveryFile[]> {
  const listed: DeliveryFile[] = [];
  for (const file of files) {
    const type = deliveryFileType(file.name);
    if (type === null) continue;
    const sha256 = createHash("sha256").update(file.bytes).digest("hex");
    await writeFile(join(dir, sha256), file.bytes, { mode: 0o600 });
    listed.push({ name: file.name, type, bytes: file.bytes.length, sha256 });
  }
  return listed;
}

/** The agreement comes from the verified job brief. Only actual exported
 * bytes count. Feed the resulting list back to the same isolated room. */
export function outputRepairs(exported: RoomExport, agreement: { requiredFiles: readonly string[]; allowTextOnly: boolean }): string[] {
  const repairs = [...exported.skipped];
  const received = new Set<string>();
  for (const file of exported.files) {
    const problem = deliveryFileProblem(file.name, file.bytes);
    if (problem) repairs.push(`${file.name}: ${problem}`);
    else received.add(file.name);
  }
  for (const name of agreement.requiredFiles) {
    if (!received.has(name)) repairs.push(`${name}: missing promised file`);
  }
  if (!agreement.allowTextOnly && !received.size && !agreement.requiredFiles.length) repairs.push("Include a supported output file.");
  return repairs;
}
