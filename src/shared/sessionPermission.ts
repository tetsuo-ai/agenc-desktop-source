import type { PermissionMode, SessionInfo } from "./types.js";

/** The daemon executes interactive default mode as unattended. */
export function permissionModeFromCore(value: unknown): PermissionMode | undefined {
  if (value === "unattended") return "default";
  return value === "default" || value === "plan" || value === "acceptEdits" || value === "bypassPermissions"
    ? value : undefined;
}

/** Defaults belong to new conversations; an existing session needs Core's mode. */
export function activeSessionPermission(
  session: Pick<SessionInfo, "permissionMode"> | null,
  defaultMode: PermissionMode,
): PermissionMode | undefined {
  return session === null ? defaultMode : session.permissionMode;
}
