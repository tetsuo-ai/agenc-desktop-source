import type { Routine, RoutineCreateParams, RoutinePermissionMode, RoutineSchedule } from "../../../../shared/routines.js";

export const SCHEDULE_PRESETS = ["manual", "hourly", "daily", "weekdays", "weekly", "custom"] as const;
export type SchedulePreset = typeof SCHEDULE_PRESETS[number];
/** Plan is not offered: its only exit is a hand-off nobody can accept on a schedule. */
export type RoutineDraftPermissionMode = Exclude<RoutinePermissionMode, "plan">;
export interface RoutineDraft {
  name: string; description: string; instructions: string; cwd: string;
  preset: SchedulePreset; time: string; day: string; minute: string; cron: string;
  modelChoice: string; permissionMode: RoutineDraftPermissionMode;
  enabled: boolean; notifyOnCompletion: boolean;
}

/**
 * What the user can pick for a routine: the modes they can pick for a session,
 * described the way a scheduled run with nobody attached experiences them.
 */
const ROUTINE_PERMISSION_CHOICES: readonly { value: RoutineDraftPermissionMode; label: string; description: string }[] = [
  { value: "default", label: "Read-only",
    description: "Reads this project and reports. Anything that would change it, reach the network or need your approval is refused." },
  { value: "acceptEdits", label: "Approve edits automatically",
    description: "May edit files in this project without asking. Anything else that would need your approval is refused." },
  { value: "bypassPermissions", label: "Bypass permissions",
    description: "Runs without asking for approval. Its commands run in the sandbox and write only inside this project. MCP tools you have set up can still act outside the project and use the network without approval." },
];

/** The choices the connected Core can run; an older Core runs routines read-only only. */
export function routinePermissionOptions(supported: readonly string[]): readonly { value: RoutineDraftPermissionMode; label: string; description: string }[] {
  return ROUTINE_PERMISSION_CHOICES.filter(choice => supported.includes(choice.value));
}

/** Short lowercase label for a routine's stored mode, as the session chips read. */
export function routinePermissionLabel(mode: RoutinePermissionMode): string {
  return mode === "bypassPermissions" ? "bypass" : mode === "acceptEdits" ? "auto edits" : mode === "plan" ? "plan" : "read-only";
}
export interface RoutineModelOption { readonly provider: string; readonly model: string; readonly label: string }
export const modelKey = (provider: string, model: string): string => JSON.stringify([provider, model]);

export function draftForRoutine(cwd: string, routine?: Routine, defaults?: Pick<RoutineModelOption, "provider" | "model"> | null): RoutineDraft {
  const draft: RoutineDraft = {
    name: routine?.name ?? "", description: routine?.description ?? "", instructions: routine?.instructions ?? "", cwd: routine?.cwd ?? cwd,
    preset: "manual", time: "09:00", day: "1", minute: "0", cron: "0 9 * * 1-5",
    modelChoice: routine?.model || routine?.provider
      ? modelKey(routine.provider ?? "", routine.model ?? "")
      : defaults ? modelKey(defaults.provider, defaults.model) : "",
    /* A routine opens in its own mode. Plan mode ends by handing a plan to a
       person to approve, and a routine has nobody attached, so a run in that
       mode cannot finish: a routine stored in plan opens as read-only, the
       mode that works, and saving migrates it. */
    permissionMode: routine === undefined || routine.permissionMode === "plan" ? "default" : routine.permissionMode,
    enabled: routine?.enabled ?? true,
    notifyOnCompletion: routine?.notifyOnCompletion ?? true,
  };
  if (routine?.schedule.kind !== "cron") return draft;
  draft.cron = routine.schedule.expression;
  draft.preset = "custom";
  const fields = routine.schedule.expression.trim().split(/\s+/);
  const [minute, hour, date, month, day] = fields;
  if (fields.length !== 5 || !/^\d+$/.test(minute!) || date !== "*" || month !== "*") return draft;
  if (hour === "*" && day === "*") { draft.preset = "hourly"; draft.minute = minute!; }
  else if (/^\d+$/.test(hour!)) {
    draft.time = `${hour!.padStart(2, "0")}:${minute!.padStart(2, "0")}`;
    if (day === "*") draft.preset = "daily";
    else if (day === "1-5") draft.preset = "weekdays";
    else if (/^[0-7]$/.test(day!)) { draft.preset = "weekly"; draft.day = day === "7" ? "0" : day!; }
  }
  return draft;
}

/** Syntax preflight only. Core validates next occurrence and owns time/DST handling. */
export function validCronSyntax(expression: string): boolean {
  const fields = expression.trim().split(/\s+/);
  const limits = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]] as const;
  return fields.length === 5 && fields.every((field, index) => field.split(",").every(part => {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!match) return false;
    const [, start, end, step] = match;
    const [min, max] = limits[index]!;
    if (step !== undefined && Number(step) < 1) return false;
    if (start === "*") return end === undefined;
    const value = Number(start);
    return value >= min && value <= max && (end === undefined || (Number(end) >= value && Number(end) <= max)) && (step === undefined || end !== undefined);
  }));
}

export function scheduleFromDraft(draft: RoutineDraft): RoutineSchedule {
  if (draft.preset === "manual") return { kind: "manual" };
  if (draft.preset === "custom") {
    if (!validCronSyntax(draft.cron)) throw Error("Use a valid five-field cron expression: minute hour day month weekday.");
    return { kind: "cron", expression: draft.cron.trim() };
  }
  if (draft.preset === "hourly") {
    if (!/^\d{1,2}$/.test(draft.minute) || Number(draft.minute) > 59) throw Error("Choose a minute from 0 to 59.");
    return { kind: "cron", expression: `${Number(draft.minute)} * * * *` };
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) throw Error("Choose a valid time.");
  if (draft.preset === "weekly" && !/^[0-6]$/.test(draft.day)) throw Error("Choose a weekday.");
  const [hour, minute] = draft.time.split(":").map(Number);
  return { kind: "cron", expression: `${minute} ${hour} * * ${draft.preset === "weekdays" ? "1-5" : draft.preset === "weekly" ? draft.day : "*"}` };
}

export function inputFromDraft(draft: RoutineDraft): RoutineCreateParams {
  if (!draft.name.trim()) throw Error("Give this routine a name.");
  if (!draft.instructions.trim()) throw Error("Add instructions for this routine.");
  if (!draft.cwd.trim()) throw Error("Select a project folder.");
  const model = draft.modelChoice ? JSON.parse(draft.modelChoice) as [string, string] : null;
  return {
    name: draft.name.trim(), description: draft.description.trim(), instructions: draft.instructions.trim(), cwd: draft.cwd.trim(),
    schedule: scheduleFromDraft(draft), permissionMode: draft.permissionMode, enabled: draft.enabled,
    notifyOnCompletion: draft.notifyOnCompletion,
    // Empty values intentionally clear previous overrides when editing.
    provider: model?.[0] ?? "", model: model?.[1] ?? "",
  };
}

/**
 * The same draft, shaped for creation.
 *
 * `inputFromDraft` sends an empty provider and model to mean "clear whatever
 * override was saved", which is what an update needs. A new routine has no
 * saved override to clear, and Core's ingress accepts these fields only when
 * they are absent or non-empty, so sending the empty string refuses every
 * routine created without an explicit model, which is the default and every
 * template. Absent is what "no override" means here.
 */
export function createInputFromDraft(draft: RoutineDraft): RoutineCreateParams {
  const { provider, model, ...rest } = inputFromDraft(draft);
  return {
    ...rest,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
  };
}

export interface RoutineTemplate {
  name: string;
  icon: "briefing" | "health" | "pull-request" | "issues" | "dependencies" | "release-notes" | "flaky-tests" | "documentation";
  description: string;
  instructions: string;
  preset: SchedulePreset;
}
/*
 * Every template here has to be doable by a run with nobody attached: reads of
 * this project, and shell the read-only classifier admits. Three GitHub ones
 * were removed rather than left to fail — gh is not on the sandbox PATH and the
 * sandbox resolves no DNS, so they could not work, and a template that always
 * fails is worse than one that is not offered.
 */
export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  { name: "Code briefing", icon: "briefing", description: "A concise summary of recent changes and what needs attention.", preset: "weekdays", instructions: "Review this repository's commits from the last 24 hours. Summarize what changed, flag risky patterns and missing tests, and list concrete follow-ups. Do not change files." },
  { name: "Repository health", icon: "health", description: "Check the project's checks and config for gaps and mistakes.", preset: "daily", instructions: "Read this project's CI workflows, package scripts and configuration files. Report which checks exist, which are wired into CI and which are not, and any script or config that looks wrong, unused or contradicts the documentation. Cite paths. Do not run the checks, install anything or change files." },
  { name: "Dependency check", icon: "dependencies", description: "Review declared dependencies, pins and lockfile drift.", preset: "weekly", instructions: "Read this project's dependency manifests and lockfiles. Report loose or inconsistent version ranges, dependencies declared but absent from the lockfile or the reverse, duplicate or conflicting versions, and anything pinned unusually far back. Say plainly what you cannot know without network access. Do not install packages, run audits or change files." },
  {
    name: "Release notes draft", icon: "release-notes", description: "Turn recent commits into a readable release summary.", preset: "manual",
    instructions: [
      "Review commits since the most recent release tag available locally. This is an unattended read-only run.",
      "Use exactly one simple read-only git command per tool call, in the project folder. Do not use &&, ||, semicolons, pipes, redirects, shell wrappers, shell variables or command substitutions.",
      "First run `git tag --sort=-creatordate`. Read the returned names to identify the latest release tag. In a separate call, run `git log --oneline 'TAG..HEAD'`, replacing TAG with the actual tag name from that output and quoting the revision range safely. Never guess a tag or run the placeholder literally. State which tag you used.",
      "If no release tag exists, say so and review the last 20 commits with a separate `git log --oneline -20` call, stating that scope. If there are no commits to report, say so.",
      "Use separate simple git log, git show or git diff calls if more detail is needed. Draft concise user-facing release notes grouped by features, fixes and breaking changes. Return the draft in this session. Do not fetch, publish, tag or change files.",
    ].join(" "),
  },
  { name: "Documentation check", icon: "documentation", description: "Spot stale instructions and gaps in project documentation.", preset: "weekly", instructions: "Compare the repository's documentation with its current scripts, configuration and public interfaces. Identify stale examples, broken local references and missing setup steps. Provide a concise report with paths. Do not change files." },
];
