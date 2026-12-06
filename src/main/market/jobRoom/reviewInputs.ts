import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { deliveryFileProblem, MAX_DELIVERY_FILE_BYTES } from "../../../vendor/agenc-wallet/delivery-files.js";
import type { RoomFile } from "./room.js";

/** Only the worker's fresh scratch directory supplies inputs to the room. */
export async function readRoomReviewInputs(cwd: string): Promise<RoomFile[]> {
  const dir = join(cwd, "inputs");
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid input directory.");
  const names = await readdir(dir);
  if (names.length > 8) throw new Error("Too many review inputs.");
  let total = 0;
  const files: RoomFile[] = [];
  for (const name of names) {
    const handle = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      total += stat.size;
      if (!stat.isFile() || total > MAX_DELIVERY_FILE_BYTES) throw new Error("Invalid review input.");
      const buffer = Buffer.alloc(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
        if (!bytesRead) break;
        size += bytesRead;
      }
      const bytes = buffer.subarray(0, size);
      if (size !== stat.size || deliveryFileProblem(name, bytes)) throw new Error("Invalid review input.");
      files.push({ name, bytes });
    } finally { await handle.close(); }
  }
  return files;
}
