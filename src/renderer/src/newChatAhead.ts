import type { CreateSessionOptions, PermissionMode } from "../../shared/types.js";

/**
 * What the welcome composer asks the main process to make ahead of a new chat's
 * first message (DaemonBridge.prepareNewSession): the createSession options a
 * quick start with these settings sends, without the first message. Null when
 * nothing may be made ahead: a create already running, a no-project chat (its send creates the folder) or a worktree asked for (it is
 * named from the first message).
 */
export function newChatAheadOptions(input: {
  readonly creating: boolean;
  readonly projectMode: "project" | "none";
  /** The configured project folder, or null when there is none. */
  readonly cwd: string | null;
  readonly model: string;
  readonly provider: string;
  readonly permissionMode: PermissionMode;
  readonly lightMode: boolean;
  /** AGENC_DESKTOP_TIMELINE=1: a new chat asks for its project's saved worktree, if any. */
  readonly timeline: boolean;
  /** The welcome switch for a new worktree is on. */
  readonly worktreeNext: boolean;
}): CreateSessionOptions | null {
  if (input.creating || input.projectMode === "none") return null;
  if (input.cwd === null || input.cwd.length === 0) return null;
  if (input.timeline && input.worktreeNext) return null;
  return {
    cwd: input.cwd,
    ...(input.timeline ? { worktree: { hint: "", ifConfigured: true as const } } : {}),
    ...(input.model.length > 0 ? { model: input.model } : {}),
    ...(input.provider.length > 0 ? { provider: input.provider } : {}),
    permissionMode: input.permissionMode,
    lightMode: input.lightMode,
    origin: "settings-default",
  };
}
