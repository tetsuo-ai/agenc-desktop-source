import type { SessionInfo } from "../../shared/types.js";
import type { SessionMeta } from "./sessionMeta.js";

type SidebarSessionMeta = SessionMeta & {
  /** Set whenever the user opens a session. */
  readonly lastOpenedAt?: number | string;
};

type SidebarSessionMetaMap = Readonly<
  Record<string, SidebarSessionMeta | undefined>
>;

export interface SidebarProject {
  /** Exact cwd for workspace projects, `group:<name>` for virtual groups. */
  readonly id: string;
  readonly name: string;
  /** Parent path used for stable ordering, never an inline project label. */
  readonly hint: string;
  readonly cwd: string | null;
  readonly sessions: readonly SessionInfo[];
}

export interface SidebarModel {
  readonly pinned: readonly SessionInfo[];
  readonly projects: readonly SidebarProject[];
  readonly recents: readonly SessionInfo[];
}

interface BuildSidebarModelInput {
  readonly sessions: readonly SessionInfo[];
  readonly sessionMeta: SidebarSessionMetaMap;
  readonly knownWorkspaces: readonly string[];
}

interface MutableProject {
  readonly id: string;
  readonly name: string;
  readonly hint: string;
  readonly cwd: string | null;
  readonly sessions: SessionInfo[];
  readonly knownOrder: number | null;
}

function usablePath(value: string | undefined): string | null {
  if (value === undefined || value.trim().length === 0) return null;
  return value.trim();
}

/** Group isolated sessions under their source project without changing where they run. */
export function sidebarSessionProjectCwd(
  session: Pick<SessionInfo, "cwd">,
  meta: Pick<SessionMeta, "sourceProjectCwd"> | undefined,
): string | null {
  // localStorage is not a typed boundary; ignore malformed presentation hints.
  const source = meta?.sourceProjectCwd;
  return (typeof source === "string" ? usablePath(source) : null) ?? usablePath(session.cwd);
}

/**
 * How a chat names where it works when it has no project: the private folder Desktop made for it (SessionInfo's
 * `privateFolder`), in the app's lowercase chip words, never by the folder's own name (the chat's id).
 */
export const PRIVATE_FOLDER_NAME = "private folder";

/** Shared presentation identity for the sidebar, chat header and task counts. */
export function sidebarSessionProject(
  session: Pick<SessionInfo, "cwd" | "privateFolder">,
  meta: Pick<SessionMeta, "sourceProjectCwd" | "group"> | undefined,
): Pick<SidebarProject, "id" | "name" | "cwd"> | null {
  const folder = usablePath(session.cwd);
  if (session.privateFolder === true && folder !== null) return { id: folder, name: PRIVATE_FOLDER_NAME, cwd: folder };
  const cwd = sidebarSessionProjectCwd(session, meta);
  const group = typeof meta?.group === "string" ? meta.group.trim() : "";
  const name = cwd === null ? null : sidebarWorkspaceLabel(cwd).name;
  if (group && group !== name) return { id: `group:${group}`, name: group, cwd: null };
  return cwd === null ? null : { id: cwd, name: name!, cwd };
}

export function sidebarWorkspaceLabel(cwd: string): {
  readonly name: string;
  readonly hint: string;
} {
  const withoutTrailingSeparators = cwd.replace(/[\\/]+$/, "") || cwd;
  const separatorIndex = Math.max(
    withoutTrailingSeparators.lastIndexOf("/"),
    withoutTrailingSeparators.lastIndexOf("\\"),
  );
  const name =
    withoutTrailingSeparators.slice(separatorIndex + 1) ||
    withoutTrailingSeparators;

  let hint = withoutTrailingSeparators.slice(0, separatorIndex);
  if (hint.length === 0 && withoutTrailingSeparators.startsWith("/")) {
    hint = "/";
  } else if (/^[A-Za-z]:$/.test(hint)) {
    hint += "\\";
  }
  return { name, hint };
}

/**
 * Keep the sidebar's project order independent from the currently focused
 * workspace. Existing persisted/session projects retain their position; a
 * selected workspace that is genuinely new is appended once.
 */
export function stableSidebarWorkspaceOrder(
  storedWorkspaces: readonly string[],
  sessionWorkspaces: readonly string[],
  selectedWorkspace: string,
): readonly string[] {
  return [
    ...new Set(
      [...storedWorkspaces, ...sessionWorkspaces, selectedWorkspace].filter(
        (cwd) => cwd.trim().length > 0,
      ),
    ),
  ];
}

function timestamp(value: number | string | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value === undefined || value.trim().length === 0) return null;

  const numeric = Number(value);
  if (/^[+-]?\d+(?:\.\d+)?$/.test(value.trim()) && Number.isFinite(numeric)) {
    return numeric;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function activityOf(
  session: SessionInfo,
  meta: SidebarSessionMeta | undefined,
): number {
  return timestamp(meta?.lastOpenedAt) ?? timestamp(session.createdAt) ?? 0;
}

/** Group only the visible rows. Preserve explicit ordering even when a user
 * has moved one chat across a date boundary. */
export function groupRecentSessions(
  sessions: readonly SessionInfo[],
  sessionMeta: SidebarSessionMetaMap,
  now: Date,
): readonly { label: string; sessions: SessionInfo[] }[] {
  // Local calendar boundaries can be 23 or 25 hours apart.
  const start = (daysAgo: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
  const today = start(0);
  const yesterday = start(1);
  const week = start(7);
  const month = start(30);
  const groups: { label: string; sessions: SessionInfo[] }[] = [];
  for (const session of sessions) {
    const time = activityOf(session, sessionMeta[session.sessionId]);
    const label = time >= today ? "Today"
      : time >= yesterday ? "Yesterday"
      : time >= week ? "Previous 7 days"
      : time >= month ? "Previous 30 days"
      : "Older";
    const last = groups.at(-1);
    if (last?.label === label) last.sessions.push(session);
    else groups.push({ label, sessions: [session] });
  }
  return groups;
}

function createdAtOf(session: SessionInfo): number {
  return timestamp(session.createdAt) ?? 0;
}

function compareIdentity(a: SessionInfo, b: SessionInfo): number {
  return a.sessionId.localeCompare(b.sessionId);
}

function orderedSessionComparator(
  sessionMeta: SidebarSessionMetaMap,
  activity: (
    session: SessionInfo,
    meta: SidebarSessionMeta | undefined,
  ) => number,
): (a: SessionInfo, b: SessionInfo) => number {
  return (a, b) => {
    const aMeta = sessionMeta[a.sessionId];
    const bMeta = sessionMeta[b.sessionId];
    const aOrder =
      typeof aMeta?.order === "number" && Number.isFinite(aMeta.order)
        ? aMeta.order
        : Number.POSITIVE_INFINITY;
    const bOrder =
      typeof bMeta?.order === "number" && Number.isFinite(bMeta.order)
        ? bMeta.order
        : Number.POSITIVE_INFINITY;
    return (
      aOrder - bOrder ||
      activity(b, bMeta) - activity(a, aMeta) ||
      compareIdentity(a, b)
    );
  };
}

/**
 * Derive the sidebar's presentation buckets without reading browser state.
 * A session belongs to exactly one bucket: pinned, a project, or recents.
 */
export function buildSidebarModel({
  sessions,
  sessionMeta,
  knownWorkspaces,
}: BuildSidebarModelInput): SidebarModel {
  const exactProjects = new Map<string, MutableProject>();
  const virtualProjects = new Map<string, MutableProject>();

  for (const [index, candidate] of knownWorkspaces.entries()) {
    const cwd = usablePath(candidate);
    if (cwd === null || exactProjects.has(cwd)) continue;
    const { name, hint } = sidebarWorkspaceLabel(cwd);
    exactProjects.set(cwd, {
      id: cwd,
      name,
      hint,
      cwd,
      sessions: [],
      knownOrder: index,
    });
  }

  const ensureExactProject = (cwd: string): MutableProject => {
    const existing = exactProjects.get(cwd);
    if (existing !== undefined) return existing;
    const { name, hint } = sidebarWorkspaceLabel(cwd);
    const project: MutableProject = {
      id: cwd,
      name,
      hint,
      cwd,
      sessions: [],
      knownOrder: null,
    };
    exactProjects.set(cwd, project);
    return project;
  };

  const ensureVirtualProject = (name: string): MutableProject => {
    const id = `group:${name}`;
    const existing = virtualProjects.get(id);
    if (existing !== undefined) return existing;
    const project: MutableProject = {
      id,
      name,
      hint: "",
      cwd: null,
      sessions: [],
      knownOrder: null,
    };
    virtualProjects.set(id, project);
    return project;
  };

  const pinned: SessionInfo[] = [];
  const recents: SessionInfo[] = [];

  for (const session of sessions) {
    const meta = sessionMeta[session.sessionId];
    if (meta?.pinned === true) {
      pinned.push(session);
      continue;
    }

    // A chat in its private folder has no project: it stays with the chats that have none.
    if (session.privateFolder === true) {
      recents.push(session);
      continue;
    }

    const group = meta?.group?.trim() ?? "";
    if (group.length === 0) {
      // No stored grouping (fresh or recovered profile): fall back to the
      // session's own cwd, but only into projects the user already knows —
      // ungrouped one-off directories stay in Recents instead of minting
      // a sidebar project per scratch path.
      const cwd = sidebarSessionProjectCwd(session, meta);
      if (
        cwd !== null &&
        exactProjects.has(cwd) &&
        meta?.projectless !== true
      ) {
        ensureExactProject(cwd).sessions.push(session);
      } else {
        recents.push(session);
      }
      continue;
    }

    const project = sidebarSessionProject(session, meta)!;
    if (project.cwd !== null) {
      ensureExactProject(project.cwd).sessions.push(session);
    } else {
      ensureVirtualProject(project.name).sessions.push(session);
    }
  }

  // Opening a row updates lastOpenedAt for Recents, but must not reshuffle a
  // project or Pinned while the user is navigating it. Those lists stay in
  // explicit/manual order with creation time as their stable fallback.
  const stableSessions = orderedSessionComparator(sessionMeta, (session) =>
    createdAtOf(session),
  );
  const recentSessions = orderedSessionComparator(sessionMeta, activityOf);
  pinned.sort(stableSessions);
  recents.sort(recentSessions);
  for (const project of [...exactProjects.values(), ...virtualProjects.values()]) {
    project.sessions.sort(stableSessions);
  }

  const compareProjectLabel = (a: MutableProject, b: MutableProject): number =>
    a.name.localeCompare(b.name) ||
    a.hint.localeCompare(b.hint) ||
    a.id.localeCompare(b.id);
  const known = [...exactProjects.values()]
    .filter((project) => project.knownOrder !== null)
    .sort((a, b) => (a.knownOrder ?? 0) - (b.knownOrder ?? 0));
  const discovered = [...exactProjects.values()]
    .filter((project) => project.knownOrder === null)
    .sort(compareProjectLabel);
  const virtual = [...virtualProjects.values()].sort(compareProjectLabel);

  const ordered = [...known, ...discovered, ...virtual];

  return {
    pinned,
    projects: ordered.map(
      ({ id, name, hint, cwd, sessions: projectSessions }) => ({
        id,
        name,
        hint,
        cwd,
        sessions: projectSessions,
      }),
    ),
    recents,
  };
}
