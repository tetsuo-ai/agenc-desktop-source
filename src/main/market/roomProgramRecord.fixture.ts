import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Writes the build record that names a vendored room program's digest, as scripts/build-job-room.mjs does. */
export function recordRoomProgram(program: string): void {
  const sha256 = createHash("sha256").update(readFileSync(program)).digest("hex");
  writeFileSync(join(dirname(program), "agenc-job-room.json"), JSON.stringify({ program: { sha256 } }));
}
