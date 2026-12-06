import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether the daemon the app connected to through the autostart branch is the
 * app's own. `agenc daemon start` either spawns a daemon or reports the one
 * already running (one still starting, or one another client brought up).
 * Only a spawned instance is the app's to stop when the window closes; a
 * daemon that merely became reachable belongs to whoever started it.
 * Compared by instance identity: the one recorded on disk before the attempt
 * against the one the connection authenticated to afterwards.
 */
export function decideDaemonOwnership(
  instanceBefore: string | null,
  instanceAfter: string | undefined,
): boolean {
  if (instanceBefore === null) return true;
  if (instanceAfter === undefined) return true;
  return instanceBefore !== instanceAfter;
}

/** The instance id of the daemon recorded in `<agencHome>/daemon-runtime.json`, or null. */
export function readDaemonInstanceId(agencHome: string): string | null {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(agencHome, "daemon-runtime.json"), "utf8"),
    );
    if (typeof parsed !== "object" || parsed === null) return null;
    const id = (parsed as { instanceId?: unknown }).instanceId;
    return typeof id === "string" && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

/** The pid and instance id Core records in `<agencHome>/daemon-runtime.json`, or null. */
export function readDaemonRuntime(agencHome: string): { readonly pid: number; readonly instanceId?: string } | null {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(agencHome, "daemon-runtime.json"), "utf8"),
    );
    if (typeof parsed !== "object" || parsed === null) return null;
    const { pid, instanceId } = parsed as { pid?: unknown; instanceId?: unknown };
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1) return null;
    return typeof instanceId === "string" && instanceId.length > 0 ? { pid, instanceId } : { pid };
  } catch {
    return null;
  }
}
