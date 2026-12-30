import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

// Device-wide, independent of the encrypted account. No account identifiers,
// transcripts, session state or contact preferences belong in this file.
export type Alerts = { readonly notifications: boolean; readonly badge: boolean };
export function parseAlerts(raw: unknown): Alerts | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const { notifications, badge } = raw as Partial<Alerts>;
  if (Object.keys(raw).length !== 2 || typeof notifications !== "boolean" || typeof badge !== "boolean") return;
  return { notifications, badge };
}

// Read two booleans before the first background count. A damaged preference
// must never turn a disabled OS notification back on.
export function readAlerts(path: string): Alerts | undefined {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (info.isFile() && info.size <= 256) return parseAlerts(JSON.parse(readFileSync(fd,"utf8")));
    } finally { closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { notifications: true, badge: true };
  }
}

export function saveAlerts(path: string, value: Alerts): boolean {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, path);
    return true;
  } catch {
    try { unlinkSync(temp); } catch { /* No temporary file. */ }
    return false;
  }
}
