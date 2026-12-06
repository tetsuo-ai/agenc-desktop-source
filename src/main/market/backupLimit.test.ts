import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MAX_BACKUP_FILE_BYTES, MAX_BACKUP_LIMIT_TEXT } from "./marketHost.js";

// Desktop must accept every backup the wallet writes and refuse what it refuses.
it("uses the wallet's own backup size limit", () => {
  expect(MAX_BACKUP_FILE_BYTES).toBe(128 * 1024 * 1024);
  expect(MAX_BACKUP_LIMIT_TEXT).toBe("128 MiB");
  const protocol = process.env.AGENC_PROTOCOL_DIR;
  const source = protocol ? join(protocol, "packages", "agenc-wallet", "src", "backup.ts") : "";
  if (!protocol || !existsSync(source)) return;
  const text = readFileSync(source, "utf8");
  const match = /const MAX_BACKUP_BYTES = (\d+) \* 1024 \* 1024;/.exec(text);
  expect(match, "backup.ts names its limit").not.toBeNull();
  expect(MAX_BACKUP_FILE_BYTES).toBe(Number(match![1]) * 1024 * 1024);
  expect(/const BACKUP_LIMIT_TEXT = "([^"]+)";/.exec(text)?.[1]).toBe(MAX_BACKUP_LIMIT_TEXT);
});

it("names the limit when a backup is too large", () => {
  const ipc = readFileSync(join(__dirname, "marketIpc.ts"), "utf8");
  expect(ipc).toContain("This backup is too large. The limit is ${MAX_BACKUP_LIMIT_TEXT}.");
});
