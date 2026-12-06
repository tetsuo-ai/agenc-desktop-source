import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

// A combined, uncommitted integration has no honest commit ID yet. Pin its
// complete source content instead. Release attestation still requires a clean
// checkout and binds the built output to that checkout's actual commit.
export function coreSourceTreeSha256(repositoryRoot) {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: repositoryRoot, encoding: "utf8" }).split("\0").filter(Boolean);
  const hash = createHash("sha256");
  for (const path of [...new Set(files)].sort()) {
    const digest = createHash("sha256").update(readFileSync(join(repositoryRoot, path))).digest("hex");
    hash.update(`${path}\0${digest}\0`);
  }
  return hash.digest("hex");
}

export function assertPinnedCoreSource(repositoryRoot, sourceCommit, pin) {
  if (pin.sourceTreeSha256 !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(pin.sourceTreeSha256) ||
        coreSourceTreeSha256(repositoryRoot) !== pin.sourceTreeSha256) {
      throw new Error("private Core source tree differs from the pinned integration snapshot");
    }
  } else if (sourceCommit !== pin.sourceCommit) {
    throw new Error(`private Core source is ${sourceCommit}, expected ${pin.sourceCommit}`);
  }
}
