import { closeSync, constants, fstatSync, lstatSync, openSync, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";

// Windows has no O_NOFOLLOW. Only read an ordinary file with the same
// identity before opening, on the handle and at the name after opening.
// Use bigint throughout so NTFS file IDs do not lose their low bits.
function check(named: BigIntStats, held = named): void {
  if (!named.isFile() || !held.isFile() || !named.ino || named.dev !== held.dev || named.ino !== held.ino)
    throw new Error("The file changed or is not a regular file.");
}

export async function openNoFollow(path: string, flags = 0) {
  if (constants.O_NOFOLLOW) return open(path, constants.O_RDONLY | constants.O_NOFOLLOW | flags);
  const before = await lstat(path, { bigint: true });
  check(before);
  const handle = await open(path, constants.O_RDONLY | flags);
  try {
    const held = await handle.stat({ bigint: true });
    check(before, held);
    check(await lstat(path, { bigint: true }), held);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function openNoFollowSync(path: string, flags = 0): number {
  if (constants.O_NOFOLLOW) return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | flags);
  const before = lstatSync(path, { bigint: true });
  check(before);
  const fd = openSync(path, constants.O_RDONLY | flags);
  try {
    const held = fstatSync(fd, { bigint: true });
    check(before, held);
    check(lstatSync(path, { bigint: true }), held);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
