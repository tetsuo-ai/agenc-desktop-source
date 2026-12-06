import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const MODEL_DISK = "model.raw";
const BLOCK = 4096,
  SLOT = 1024 * 1024;
const REPLY = BLOCK + SLOT;

// Two fixed raw slots. The guest supplies neither host paths nor disk offsets.
export async function openModelChannel(
  dir: string,
  handle: (value: unknown) => Promise<unknown>,
  stop: AbortController,
) {
  const path = join(dir, MODEL_DISK);
  const file = await open(path, "wx+", 0o600);
  try {
    await file.truncate(2 * REPLY);
  } catch (error) {
    await file.close();
    throw error;
  }
  const poll = async () => {
    const header = Buffer.alloc(8);
    let next = 1;
    while (!stop.signal.aborted) {
      if ((await file.read(header, 0, 8, 0)).bytesRead !== 8) throw new Error("Short room header.");
      if (header.readUInt32LE(0) !== next) {
        await delay(20, undefined, { signal: stop.signal });
        continue;
      }
      const length = header.readUInt32LE(4);
      if (length < 2 || length > SLOT) throw new Error("Invalid room request.");
      const data = Buffer.alloc(length);
      if ((await file.read(data, 0, length, BLOCK)).bytesRead !== length)
        throw new Error("Short room request.");
      const result = Buffer.from(JSON.stringify(await handle(JSON.parse(data.toString("utf8")))));
      if (stop.signal.aborted) return;
      if (result.length > SLOT) throw new Error("Room reply too large.");
      if ((await file.write(result, 0, result.length, REPLY + BLOCK)).bytesWritten !== result.length)
        throw new Error("Short room reply.");
      header.writeUInt32LE(next++, 0);
      header.writeUInt32LE(result.length, 4);
      if ((await file.write(header, 0, 8, REPLY)).bytesWritten !== 8) throw new Error("Short room header.");
    }
  };
  const done = poll().catch(() => stop.abort());
  return async () => {
    stop.abort();
    await done;
    await file.close();
    await rm(path, { force: true });
  };
}
