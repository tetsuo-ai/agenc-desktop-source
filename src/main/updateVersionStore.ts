import { replaceFile } from "./replaceFile.js";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { compareVersions, isValidVersion } from "./updateManifest.js";
import type { UpdaterLog } from "./updateLog.js";

/** Highest version observed in a verified channel file on this installation. */
export class UpdateVersionStore {
  #operation: Promise<unknown> = Promise.resolve();
  #highest: string | null = null;

  constructor(private readonly file: string, private readonly log: Pick<UpdaterLog, "warn"> = console) {}

  accept(version: string, runningVersion: string = version): Promise<boolean> {
    const operation = this.#operation.then(async () => {
      let highest = this.#highest;
      let repair = false;
      try {
        const value: unknown = JSON.parse(await readFile(this.file, "utf8"));
        if (!value || typeof value !== "object" || !isValidVersion((value as { version?: unknown }).version)) {
          throw new Error("The saved update version is invalid");
        }
        const saved = (value as { version: string }).version;
        if (highest === null || compareVersions(saved, highest) > 0) highest = saved;
      } catch (error) {
        repair = true;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          this.log.warn(`Could not read the saved update version: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const previous = highest;
      for (const candidate of [runningVersion, version]) {
        if (isValidVersion(candidate) && (highest === null || compareVersions(candidate, highest) > 0)) highest = candidate;
      }
      if (highest === null) throw new Error("The update version is invalid");
      this.#highest = highest;
      if (repair || previous === null || compareVersions(highest, previous) > 0) {
        const temporary = `${this.file}.${process.pid}.tmp`;
        try {
          await mkdir(dirname(this.file), { recursive: true });
          await writeFile(temporary, `${JSON.stringify({ version: highest })}\n`, { mode: 0o600 });
          await replaceFile(temporary, this.file);
        } catch (error) {
          this.log.warn(`Could not save the update version: ${error instanceof Error ? error.message : String(error)}`);
          await rm(temporary, { force: true }).catch(() => undefined);
        }
      }
      return compareVersions(version, highest) >= 0;
    });
    this.#operation = operation.catch(() => undefined);
    return operation;
  }
}
