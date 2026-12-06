import { linkSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The claim journal side of the interlock, without keys, a worker or a chain. */
export function fixtureClaims(profile: string, pid = process.pid) {
  const data = join(profile, "wallet", "mainnet");
  const dir = join(data, "update-handover");
  const jobs = join(dir, "jobs");
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const owner = join(dir, "owner");
  const lock = join(data, "service.lock");
  rmSync(owner, { force: true });
  rmSync(lock, { force: true });
  writeFileSync(lock, String(pid));
  linkSync(lock, owner);
  return {
    lock, owner, held: () => readdirSync(dir).some(name => name.startsWith("hold-")),
    job(word: string | null) {
      const file = join(jobs, "worker");
      if (word === null) rmSync(file, { force: true });
      else writeFileSync(file, word);
    },
  };
}
