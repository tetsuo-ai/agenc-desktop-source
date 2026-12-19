import type { SessionInfo } from "../../shared/types.js";

export type SidebarActivityStatus = "input" | "running" | "done";

export interface SidebarActivityEntry {
  readonly session: SessionInfo;
  readonly status: SidebarActivityStatus | null;
  readonly activityAt: number | null;
}

export interface SidebarActivityGroup {
  readonly id: string;
  readonly label: string;
  readonly priority: boolean;
  readonly entries: readonly SidebarActivityEntry[];
}

interface BuildSidebarActivityGroupsInput {
  readonly sessions: readonly SessionInfo[];
  readonly runningSessions: Readonly<Record<string, boolean>>;
  readonly attentionSessions: Readonly<Record<string, "input" | "done">>;
  /** Injectable clock keeps date grouping deterministic in tests. */
  readonly now?: number;
}

const DAY_MS = 86_400_000;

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

function activityTimestamp(session: SessionInfo): number | null {
  return timestamp(session.lastActiveAt) ?? timestamp(session.createdAt);
}

function statusFor(
  sessionId: string,
  runningSessions: Readonly<Record<string, boolean>>,
  attentionSessions: Readonly<Record<string, "input" | "done">>,
): SidebarActivityStatus | null {
  const attention = attentionSessions[sessionId];
  if (attention === "input") return "input";
  if (runningSessions[sessionId] === true) return "running";
  return attention === "done" ? "done" : null;
}

function compareNewest(
  left: SidebarActivityEntry,
  right: SidebarActivityEntry,
): number {
  return (
    (right.activityAt ?? Number.NEGATIVE_INFINITY) -
      (left.activityAt ?? Number.NEGATIVE_INFINITY) ||
    left.session.sessionId.localeCompare(right.session.sessionId)
  );
}

function localDayNumber(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

function localDayId(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dateGroupLabel(day: Date, now: Date): string {
  const distance = localDayNumber(now) - localDayNumber(day);
  if (distance === 0) return "Today";
  if (distance === 1) return "Yesterday";
  if (distance >= 2 && distance <= 6) {
    return new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(day);
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(day);
}

/**
 * Build the bell timeline without mutating the daemon session order. Work
 * needing attention is lifted into Priority exactly once; every other session
 * appears in a local-calendar group ordered by its latest real activity.
 */
export function buildSidebarActivityGroups({
  sessions,
  runningSessions,
  attentionSessions,
  now = Date.now(),
}: BuildSidebarActivityGroupsInput): readonly SidebarActivityGroup[] {
  const entries = sessions.map<SidebarActivityEntry>((session) => ({
    session,
    status: statusFor(
      session.sessionId,
      runningSessions,
      attentionSessions,
    ),
    activityAt: activityTimestamp(session),
  }));

  const priorityRank: Readonly<Record<SidebarActivityStatus, number>> = {
    input: 0,
    running: 1,
    done: 2,
  };
  const priorityEntries = entries
    .filter(
      (entry): entry is SidebarActivityEntry & {
        readonly status: SidebarActivityStatus;
      } => entry.status !== null,
    )
    .sort(
      (left, right) =>
        priorityRank[left.status] - priorityRank[right.status] ||
        compareNewest(left, right),
    );

  const groups: SidebarActivityGroup[] = [];
  if (priorityEntries.length > 0) {
    groups.push({
      id: "priority",
      label: "Priority",
      priority: true,
      entries: priorityEntries,
    });
  }

  const dateGroups = new Map<
    string,
    { readonly day: Date | null; readonly entries: SidebarActivityEntry[] }
  >();
  for (const entry of entries.filter(({ status }) => status === null).sort(compareNewest)) {
    const day = entry.activityAt === null ? null : new Date(entry.activityAt);
    const id = day === null ? "earlier" : localDayId(day);
    const existing = dateGroups.get(id);
    if (existing !== undefined) {
      existing.entries.push(entry);
    } else {
      dateGroups.set(id, { day, entries: [entry] });
    }
  }

  const currentDate = new Date(now);
  for (const [id, group] of dateGroups) {
    groups.push({
      id,
      label: group.day === null ? "Earlier" : dateGroupLabel(group.day, currentDate),
      priority: false,
      entries: group.entries,
    });
  }
  return groups;
}

export function countAttentionSessions(
  sessions: readonly { readonly sessionId: string }[],
  attention: Readonly<Record<string, "input" | "done">>,
): number {
  return sessions.filter(({ sessionId }) => Object.hasOwn(attention, sessionId)).length;
}
