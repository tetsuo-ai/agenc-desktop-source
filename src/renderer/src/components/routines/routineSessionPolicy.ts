import type { SessionInfo } from "../../../../shared/types.js";
import type { SessionMeta } from "../../sessionMeta.js";

/** A default for future chats is never authority to approve an existing run. */
export function mayAutoTrustSession(meta: SessionMeta | undefined, session: SessionInfo | undefined): boolean {
  if (meta?.routineId) return false;
  return (session?.permissionMode ?? meta?.permissionMode) === "bypassPermissions";
}
