/**
 * Timeline phases 2 and 3 (AGENC_DESKTOP_TIMELINE=1): the turn model of
 * timeline1/DESIGN.md section 3. It turns the projection's items and the
 * turn extras (turnExtras.ts) into ChatTurns: ordered parts, how the turn
 * ended and what it used, marked by where the numbers came from.
 *
 * Pure. A closed turn is built once and reused while its items and extras
 * are the same objects (createTurnModelCache).
 */

import { deepSeekTurnEstimate } from "./sessionUsage.js";
import { failedStep } from "./marketExpectedNo.js";
import { isTurnInterruption, type ToolItem, type TranscriptItem } from "./sessionProjection.js";
import { extractPatchInput, parseApplyPatch } from "./components/DiffView.js";
import { latestTodos, todosFrom } from "./components/TodoCard.js";
import { editNamesOnly, namedPaths } from "./editTargets.js";
import type { TurnChangesInfo, TurnUsageReport, UsageInfo } from "../../shared/types.js";
import { childTask, CHILD_PROMPT_CAP, CHILD_RESULT_CAP, mergeToolChange, type ChildState, type WireChangedFile, type WireChildPart } from "../../shared/chatTurn.js";
import {
  EMPTY_EXTRAS,
  toolExtraFor,
  turnExtraFor,
  type SessionExtras,
  type SnapshotTurn,
  type TurnExtra,
} from "./turnExtras.js";

// ---------------------------------------------------------------------------
// Shapes (DESIGN.md 3.1)

export type TurnEnd = import("../../shared/chatTurn.js").TurnEnd;

export type TurnUsage = import("../../shared/chatTurn.js").TurnUsage;

export type StepKind = "command" | "read" | "edit" | "write" | "search" | "fetch" | "agent" | "market" | "other";

export interface MessagePart {
  readonly type: "message";
  readonly id: string;
  readonly role: "user" | "agent";
  readonly text: string;
  readonly final: boolean;
}

export interface StepPart {
  readonly type: "step";
  readonly id: string;
  readonly kind: StepKind;
  readonly tool: string;
  readonly title: string;
  readonly target?: string;
  readonly state: "running" | "done" | "failed" | "denied";
  readonly output?: string;
  readonly outputDropped?: boolean;
  readonly startedAt?: number;
  readonly durationMs?: number;
  readonly media?: readonly string[];
  /** Only when Core's result states it (CommandOutput's addition). */
  readonly exitCode?: number;
  /**
   * A reopened edit step that only names its files: the turn's change for
   * those files (Core's workspace comparison, as this app kept it with its
   * diff or as Core recorded it), which the step's own input cannot show.
   */
  readonly change?: ChangesPart;
  /** The projection's item, for the existing step row. */
  readonly item: ToolItem;
}

export interface PlanPart {
  readonly type: "plan";
  readonly id: string;
  readonly title?: string;
  readonly origin: "todo" | "plan";
  readonly steps: readonly { readonly text: string; readonly state: "pending" | "running" | "done" }[];
}

export interface ChangedFile extends WireChangedFile {
  /** A binary file (snapshot only): zero line counts do not mean unchanged. */
  readonly binary?: boolean;
}

export interface ChangesPart {
  readonly type: "changes";
  readonly id: string;
  readonly files: readonly ChangedFile[];
  /** apply_patch text DiffView reads; built from the edits for edit tools. */
  readonly diff?: string;
  /** Step ID for each retained apply_patch file section, in diff order. */
  readonly sectionSteps?: readonly string[];
  readonly from: "tools" | "checkpoint";
  /** What this list may leave out: Core's note on its comparison, or that Core could not make one. */
  readonly note?: string;
  /** Snapshot only: the main process holds the diff; it is read per file. */
  readonly diffAvailable?: boolean;
  readonly diffTruncated?: boolean;
  /** The turn this list belongs to, for reading a file's diff. */
  readonly turnId?: string;
}

export interface MediaPart {
  readonly type: "media";
  readonly id: string;
  readonly paths: readonly string[];
  readonly origin: "made" | "opened" | "attached";
}

export interface ReasoningPart {
  readonly type: "reasoning";
  readonly id: string;
  readonly preview: string;
  readonly text?: string;
  readonly redacted?: boolean;
  /** Tool calls made before it: its place among the steps. */
  readonly afterTools: number;
}

export interface NoticePart {
  readonly type: "notice";
  readonly id: string;
  readonly tone: "info" | "error";
  readonly text: string;
}

/**
 * One of the agent's own sub-agents (pw-lineage DESIGN.md 2.1): an outside
 * agent's as its host built it, or Core's from its spawn call's reported
 * status. `stale`: the parent turn ended while the child last said it ran,
 * and nothing will report on it again.
 */
export type ChildPart = WireChildPart & { readonly stale?: boolean };

export type Part = MessagePart | StepPart | PlanPart | ChangesPart | MediaPart | ReasoningPart | NoticePart | ChildPart;

export interface ChatTurn {
  readonly id: string;
  /** "outside": built in the main process from an outside agent's stream (outsideTurns.ts). */
  readonly source: "core" | "outside";
  readonly providerWait?: import("../../shared/providerWait.js").ProviderWait;
  readonly agent?: { readonly kind: string; readonly model?: string; readonly effort?: string };
  readonly startedAt?: number;
  readonly endedAt?: number;
  /** Absent while the turn runs (or when an old snapshot lost its end). */
  readonly end?: TurnEnd;
  readonly usage: TurnUsage;
  /** An outside agent's turn whose messages ran on another model than the one picked (WireChatTurn.ranOn). */
  readonly ranOn?: readonly string[];
  readonly parts: readonly Part[];
  /** The projection's items of this turn, between the user message and the end row. */
  readonly span: readonly TranscriptItem[];
  readonly user?: Extract<TranscriptItem, { kind: "user" }>;
  readonly result?: Extract<TranscriptItem, { kind: "turn-result" }>;
  readonly running: boolean;
  /** The turn's last item in the transcript: where its cards go. */
  readonly lastItemId: string;
  /**
   * Work this turn handed to other agents as Market jobs (delegation, timeline
   * switch on): nodes of the chat's job tree, each with its parent job id.
   */
  readonly jobs?: readonly import("../../shared/delegation.js").DelegationJobView[];
}

// ---------------------------------------------------------------------------
// Steps

const PLAN_TOOLS = /^(TodoWrite|TaskUpdate|TaskCreate|update_plan|todo_write)$/i;

export function stepKindOf(toolName: string): StepKind {
  if (/^market_|market/i.test(toolName)) return "market";
  if (/spawn|agent|delegate/i.test(toolName)) return "agent";
  if (/patch|edit|replace/i.test(toolName)) return "edit";
  if (/write|create_file/i.test(toolName)) return "write";
  if (/read|view_image|cat$/i.test(toolName)) return "read";
  if (/grep|glob|search|find|^ls$|list/i.test(toolName)) return "search";
  if (/fetch|web|browse|http/i.test(toolName)) return "fetch";
  if (/exec|bash|shell|command|terminal|run/i.test(toolName)) return "command";
  return "other";
}

function record(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}

function firstString(...values: readonly unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0);
}

function targetOf(item: ToolItem): string | undefined {
  const input = record(item.input);
  return firstString(input.cmd, input.command, input.file_path, input.path, input.filename, input.pattern, input.query, input.url);
}

function stepState(item: ToolItem): StepPart["state"] {
  if (item.approvalDenied === true) return "denied";
  if (item.state === "running") return "running";
  return failedStep(item) ? "failed" : "done";
}

const IMAGE_PATH = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

/** Core's status words for a spawned agent. Null when it said nothing a card can show. */
export function coreChildState(status: string | undefined): ChildState | null {
  if (status === undefined) return null;
  if (/^(pending_?init|pendinginit|running|started|active|in_?progress)$/i.test(status)) return "running";
  if (/^(waiting|awaiting_user|blocked)$/i.test(status)) return "waiting";
  // Core leaves a child that finished its task idle, waiting for a message
  // that may never come: its work is done.
  if (/^(completed|complete|done|succeeded|success|idle)$/i.test(status)) return "done";
  if (/^(errored|error|failed|not_?found|notfound)$/i.test(status)) return "failed";
  if (/^(shutdown|interrupted|cancelled|canceled|stopped|closed|killed)$/i.test(status)) return "stopped";
  return null;
}

/**
 * How a Core child's task ended, from Core's terminal reason (its
 * ChildTerminalReason). Core 0.19 reports a finished child as `idle` with the
 * reason beside it, so the reason, when there is one, is the truth: a child
 * cut short by a limit or by its parent stopped, any other reason failed.
 */
export function coreChildEnd(reason: string | undefined): ChildState | null {
  if (reason === undefined || reason.trim().length === 0) return null;
  if (reason === "completed") return "done";
  if (/^(parent_cancelled|step_limit|cost_cap_reached)$/.test(reason)) return "stopped";
  return "failed";
}

/**
 * A Core spawn call's child, only once Core reported on it (its
 * collab_agent events fill `item.agent`). A spawn Core refused has no child.
 */
export function coreChildOf(item: ToolItem, turnRunning: boolean): ChildPart | null {
  if (!/^spawn_agent$/i.test(item.toolName) || item.agent === undefined) return null;
  const agent = item.agent;
  if (agent.consentOutcome !== undefined) return null;
  const input = (item.input ?? {}) as Record<string, unknown>;
  const prompt = (agent.prompt ?? (typeof input.message === "string" ? input.message : undefined))?.slice(0, CHILD_PROMPT_CAP);
  const reported = coreChildEnd(agent.terminalReason) ?? coreChildState(agent.status) ?? "running";
  const state: ChildState = reported === "running" && item.isError === true ? "failed" : reported;
  const live = state === "running" || state === "waiting";
  const result = typeof agent.result === "string" && agent.result.trim().length > 0 ? agent.result.trim().slice(0, CHILD_RESULT_CAP) : undefined;
  return {
    type: "child",
    id: `core:${item.requestId}`,
    callId: item.requestId,
    agent: { kind: "agenc", ...(agent.model !== undefined ? { model: agent.model } : {}),
      ...(agent.roleName !== undefined ? { role: agent.roleName } : {}), ...(agent.nickname !== undefined ? { name: agent.nickname } : {}) },
    task: childTask(typeof input.task_name === "string" ? input.task_name.replace(/[_-]+/g, " ") : undefined, prompt),
    ...(prompt !== undefined ? { prompt } : {}),
    state,
    ...(result !== undefined ? { result } : {}),
    usage: agent.tokens !== undefined ? { total: agent.tokens, mark: "reported" } : { mark: "missing" },
    ...(agent.toolUses !== undefined ? { toolUses: agent.toolUses } : {}),
    ...(agent.startedAt !== undefined ? { startedAt: agent.startedAt } : {}),
    ...(live && !turnRunning ? { stale: true } : {}),
    ...(agent.threadId !== undefined ? { sessionId: agent.threadId } : {}),
  } as ChildPart;
}

function stepOf(item: ToolItem, extras: SessionExtras, title: (item: ToolItem) => string): StepPart {
  const extra = toolExtraFor(extras, item.requestId);
  const running = item.state === "running";
  const returned = item.output === undefined ? undefined : readableResult(item.output);
  // The live output is what the command printed; what Core returned can be
  // a note about it (a stop, a refusal). A failed call shows both.
  const output = running
    ? extra?.output ?? returned
    : extra?.output !== undefined && returned !== undefined && item.isError === true &&
        !returned.includes(extra.output.trim())
      ? `${extra.output.replace(/\n?$/, "\n")}${returned}`
      : returned ?? extra?.output;
  const target = targetOf(item);
  const kind = stepKindOf(item.toolName);
  const exitCode = kind === "command" ? item.exitCode ?? reportedExitCode(item.output ?? "") : undefined;
  const opened = kind === "read" || /screenshot/i.test(item.toolName);
  const media = opened ? item.pictures ?? (target && IMAGE_PATH.test(target) ? [target] : undefined) : undefined;
  return {
    type: "step",
    id: item.id,
    kind,
    tool: item.toolName,
    title: title(item),
    ...(target !== undefined ? { target } : {}),
    state: stepState(item),
    ...(output !== undefined ? { output } : {}),
    ...(running && extra?.outputDropped === true ? { outputDropped: true } : {}),
    ...(extra?.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(media !== undefined ? { media } : {}),
    item,
  };
}

/** Core wraps some results as {"error": "..."}: show the words, not the JSON. */
function readableResult(output: string): string {
  if (!output.startsWith("{\"error\"")) return output;
  try {
    const parsed = JSON.parse(output) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : output;
  } catch {
    return output;
  }
}

/** An exit status Core wrote into the result. Never guessed from the state. */
export function reportedExitCode(output: string): number | undefined {
  const match = /\bexit (?:status|code)[:= ]+(\d{1,3})\b/i.exec(output) ?? /"exit_?code"\s*:\s*(\d{1,3})/i.exec(output);
  return match === null ? undefined : Number(match[1]);
}

// ---------------------------------------------------------------------------
// Changes from tool calls

function lines(text: string): string[] {
  if (text.length === 0) return [];
  const split = text.split("\n");
  if (split.at(-1) === "") split.pop();
  return split;
}

/** Line diff of two small texts (LCS), as apply_patch hunk lines; removed lines come before the lines that replace them. */
export function lineDiff(before: string, after: string): { readonly added: number; readonly removed: number; readonly hunk: readonly string[] } {
  const a = lines(before);
  const b = lines(after);
  if (a.length * b.length > 4_000_000) {
    // Too big to compare here: everything old out, everything new in.
    return { added: b.length, removed: a.length, hunk: [...a.map((l) => `-${l}`), ...b.map((l) => `+${l}`)] };
  }
  const table: Uint32Array[] = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const hunk: string[] = [];
  let added = 0;
  let removed = 0;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      hunk.push(` ${a[i]}`);
      i += 1;
      j += 1;
    } else if (j < b.length && (i >= a.length || table[i]![j + 1]! > table[i + 1]![j]!)) {
      hunk.push(`+${b[j]}`);
      added += 1;
      j += 1;
    } else {
      hunk.push(`-${a[i]}`);
      removed += 1;
      i += 1;
    }
  }
  return { added, removed, hunk };
}

interface FileChange {
  readonly path: string;
  readonly op: ChangedFile["op"];
  readonly added: number;
  readonly removed: number;
  /** Absent where the change is not known line by line. */
  readonly section?: string;
  readonly linesUnknown?: true;
}

/** Core's word that a write made a file that was not there (Core 0.19.37, like Claude Code's). */
const WRITE_CREATED = /^File created successfully at: /;

function editPairs(input: Record<string, unknown>): readonly { readonly before: string; readonly after: string }[] {
  const single = (entry: Record<string, unknown>): { before: string; after: string } | null => {
    const before = [entry.old_string, entry.oldString, entry.old_str].find((v): v is string => typeof v === "string");
    const after = [entry.new_string, entry.newString, entry.new_str].find((v): v is string => typeof v === "string");
    return before !== undefined && after !== undefined ? { before, after } : null;
  };
  if (Array.isArray(input.edits)) {
    return input.edits.flatMap((entry) => {
      const pair = single(record(entry));
      return pair === null ? [] : [pair];
    });
  }
  const pair = single(input);
  return pair === null ? [] : [pair];
}

/** What one settled tool call changed, read from its input. */
export function changesOfTool(item: ToolItem): readonly FileChange[] {
  if (item.settled !== true || item.isError === true || item.approvalDenied === true) return [];
  const input = record(item.input);
  if (/patch/i.test(item.toolName)) {
    const patch = extractPatchInput(item.input);
    const sections = patch === null ? null : parseApplyPatch(patch);
    if (sections === null || sections.length === 0) return [];
    return sections.map((section) => {
      const body = section.lines.map((line) =>
        line.kind === "add" ? `+${line.text}` : line.kind === "del" ? `-${line.text}` : line.kind === "ctx" ? ` ${line.text}` : line.text,
      );
      const header = section.op === "add" ? "Add" : section.op === "delete" ? "Delete" : "Update";
      return {
        path: section.movedTo ?? section.path,
        op: section.op,
        added: section.lines.filter((line) => line.kind === "add").length,
        removed: section.lines.filter((line) => line.kind === "del").length,
        section: [`*** ${header} File: ${section.path}`, ...(section.movedTo !== undefined ? [`*** Move to: ${section.movedTo}`] : []), ...body].join("\n"),
      };
    });
  }
  const path = firstString(input.file_path, input.path, input.filename, input.target_file);
  if (path === undefined) return [];
  const pairs = editPairs(input);
  if (pairs.length > 0 && /edit|replace/i.test(item.toolName)) {
    let added = 0;
    let removed = 0;
    const body: string[] = [];
    for (const pair of pairs) {
      const diff = lineDiff(pair.before, pair.after);
      added += diff.added;
      removed += diff.removed;
      body.push("@@", ...diff.hunk);
    }
    return [{ path, op: "update", added, removed, section: [`*** Update File: ${path}`, ...body].join("\n") }];
  }
  const content = firstString(input.content, input.contents, input.text) ?? (typeof input.content === "string" ? "" : undefined);
  if (content !== undefined && /write|create/i.test(item.toolName)) {
    // A write replaces the whole file, and only Core's result says whether
    // there was one: a new file's lines are all added. Over a file it already
    // held, or when the result does not say, what changed is not known here.
    if (!WRITE_CREATED.test(item.output ?? "")) return [{ path, op: "write", added: 0, removed: 0, linesUnknown: true }];
    const body = lines(content).map((line) => `+${line}`);
    return [{ path, op: "add", added: body.length, removed: 0, section: [`*** Add File: ${path}`, ...body].join("\n") }];
  }
  return [];
}

export function changesPart(turnId: string, tools: readonly ToolItem[]): ChangesPart | null {
  const byPath = new Map<string, ChangedFile>();
  const sections: { readonly path: string; readonly section: string; readonly stepId: string }[] = [];
  // Between EnterPlanMode and ExitPlanMode Core lets the agent write only its
  // plan file (in Core's home, not the project). The plan card shows that
  // plan; it is not a change to the person's files.
  let planning = false;
  for (const tool of tools) {
    const name = tool.toolName.trim().replace(/^functions\./u, "");
    if (name === "EnterPlanMode") { planning = true; continue; }
    if (name === "ExitPlanMode") { planning = false; continue; }
    if (planning) continue;
    for (const change of changesOfTool(tool)) {
      if (change.section !== undefined) sections.push({ path: change.path, section: change.section, stepId: tool.id });
      byPath.set(change.path, mergeToolChange(byPath.get(change.path), change, tool.id));
    }
  }
  if (byPath.size === 0) return null;
  // A partial diff would read as the whole file's change.
  const known = sections.filter((entry) => byPath.get(entry.path)?.linesUnknown !== true);
  return {
    type: "changes",
    id: `changes-${turnId}`,
    files: [...byPath.values()],
    diff: ["*** Begin Patch", ...known.map(entry => entry.section), "*** End Patch"].join("\n"),
    sectionSteps: known.map(entry => entry.stepId),
    from: "tools",
  };
}

/** A path as the chat's folder names it: no leading "./", and relative when it is inside the folder. */
function inFolder(path: string, cwd: string | undefined): string {
  const plain = path.replace(/^\.\//, "");
  const root = cwd?.replace(/\/+$/, "");
  return root !== undefined && root.length > 0 && plain.startsWith(`${root}/`) ? plain.slice(root.length + 1) : plain;
}

/**
 * The turn's workspace comparison for the files a reopened edit step names,
 * or null when it names none of them. Only Core's comparison of the turn
 * counts: a list built from tool calls holds only calls this app kept whole,
 * and it would hand another call's edit of the same file to this step.
 */
function changesFor(changes: ChangesPart, paths: readonly string[], cwd: string | undefined): ChangesPart | null {
  if (changes.from !== "checkpoint") return null;
  const named = new Set(paths.map((path) => inFolder(path, cwd)));
  const files = changes.files.filter((file) => named.has(inFolder(file.path, cwd)));
  // Core's note is about the whole comparison: the turn's own Changes card says it once.
  const { note: _note, ...turn } = changes;
  return files.length === 0 ? null : { ...turn, id: `${changes.id}:step`, files };
}

const NOT_COMPARED = "Files that commands changed may be missing here.";

const CHECKPOINT_OP: Readonly<Record<TurnChangesInfo["files"][number]["op"], ChangedFile["op"]>> = {
  created: "add",
  modified: "update",
  deleted: "delete",
};

/**
 * Core's workspace snapshot of the turn (turn.changes.v1). It sees shell
 * edits too, so it is preferred over the list built from tool calls. Null
 * when it names no file: nothing changed, or Core could not compare the
 * folder (`skipped`: too many or too large files).
 */
function checkpointChangesPart(turnId: string, changes: TurnChangesInfo): ChangesPart | null {
  if (changes.files.length === 0) return null;
  return {
    type: "changes",
    id: `changes-${turnId}`,
    files: changes.files.map((file) => ({
      path: file.path,
      added: file.added,
      removed: file.removed,
      op: CHECKPOINT_OP[file.op],
      ...(file.binary === true ? { binary: true } : {}),
      // Core names a file too large to compare without its lines: "+0 −0" would read as unchanged.
      ...(file.binary !== true && file.added === 0 && file.removed === 0 ? { linesUnknown: true as const } : {}),
    })),
    from: "checkpoint",
    turnId,
    ...(changes.note !== undefined ? { note: changes.note } : {}),
    ...(changes.hasDiff === true ? { diffAvailable: true } : {}),
    ...(changes.diffTruncated === true ? { diffTruncated: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Plans

function planSteps(text: string): PlanPart["steps"] {
  const steps: { text: string; state: "pending" | "running" | "done" }[] = [];
  for (const raw of text.split("\n")) {
    const match = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[( |x|X|~)\]\s+)?(.+)$/.exec(raw);
    if (match === null) continue;
    const mark = match[1];
    steps.push({
      text: match[2]!.trim(),
      state: mark === "x" || mark === "X" ? "done" : mark === "~" ? "running" : "pending",
    });
  }
  return steps;
}

function planPartsFrom(extra: TurnExtra | undefined): PlanPart[] {
  if (extra === undefined) return [];
  return extra.plans.flatMap((plan) => {
    const steps = planSteps(plan.text);
    const fallback = plan.title ?? plan.text.trim().split("\n")[0]?.trim() ?? "";
    if (steps.length === 0 && fallback.length === 0) return [];
    return [{
      type: "plan" as const,
      id: `plan-${plan.id}`,
      ...(plan.title !== undefined ? { title: plan.title } : {}),
      origin: "plan" as const,
      steps: steps.length > 0 ? steps : [{ text: fallback, state: plan.done ? ("done" as const) : ("running" as const) }],
    }];
  });
}

function todoPart(turnId: string, tools: readonly ToolItem[]): PlanPart | null {
  const planning = tools.filter((tool) => PLAN_TOOLS.test(tool.toolName));
  if (planning.length === 0) return null;
  let todos = latestTodos(planning);
  if (todos.length === 0) {
    const last = planning.at(-1)!;
    todos = todosFrom(last.input);
  }
  if (todos.length === 0) return null;
  return {
    type: "plan",
    id: `todo-${turnId}`,
    origin: "todo",
    steps: todos.map((todo) => ({
      text: todo.content,
      state: todo.status === "completed" ? "done" : todo.status === "in_progress" ? "running" : "pending",
    })),
  };
}

/** A reopened turn's to-do list and plan, from Core's schema 3 transcript. */
function snapshotPlanParts(turnId: string, snapshot: SnapshotTurn | undefined, hasTodo: boolean, hasPlan: boolean): PlanPart[] {
  if (snapshot === undefined) return [];
  const parts: PlanPart[] = [];
  const todos = snapshot.turn.todos;
  if (!hasTodo && todos !== undefined && todos.length > 0) {
    parts.push({ type: "plan", id: `todo-${turnId}`, origin: "todo", steps: todos.map((todo) => ({ text: todo.text, state: todo.state })) });
  }
  const plan = snapshot.turn.plan;
  // Core also records each TodoWrite as a plan item ("TodoWrite-<turn>",
  // text "(no todo items)" in tl-core b0c121f3b). The to-do list above is
  // that same state, structured: it is the one card shown. Plan prose from
  // a real plan item is kept.
  if (!hasPlan && plan !== undefined && !plan.planItemId.startsWith("TodoWrite-")) {
    const steps = planSteps(plan.text);
    const fallback = plan.title.length > 0 ? plan.title : plan.text.trim().split("\n")[0]?.trim() ?? "";
    if (steps.length > 0 || fallback.length > 0) {
      parts.push({
        type: "plan",
        id: `plan-${plan.planItemId}`,
        ...(plan.title.length > 0 ? { title: plan.title } : {}),
        origin: "plan",
        steps: steps.length > 0 ? steps : [{ text: fallback, state: plan.state === "done" ? "done" : "running" }],
      });
    }
  }
  return parts;
}

/** The reopened turn record for any of a turn's identities. */
function snapshotTurnFor(extras: SessionExtras, ids: readonly (string | undefined)[]): SnapshotTurn | undefined {
  if (extras.snapshot === undefined) return undefined;
  for (const id of ids) if (id !== undefined && extras.snapshot[id] !== undefined) return extras.snapshot[id];
  return undefined;
}

/**
 * A reopened chat's turns carry no tool items: the projection keeps only
 * what Core's transcript has. With Core's schema 3 steps at hand, each such
 * turn gets its steps back as settled tool items right after its user
 * message, so it folds as it did live. A turn this app watched puts them
 * back between its messages where they came live (`notesAfter`): a note
 * whose first words came before a call stays before it, though Core
 * committed it after. Any other row, and the turn's end, gets the steps not
 * yet placed first, as before. A turn that has tool items of its own (seen
 * live in this app run) is left alone. Same array when nothing is added.
 */
export function withSnapshotSteps(items: readonly TranscriptItem[], extras: SessionExtras): readonly TranscriptItem[] {
  if (extras.snapshot === undefined || items.length === 0) return items;
  const turnOf = (item: TranscriptItem): string | undefined =>
    "turnId" in item && typeof item.turnId === "string" ? item.turnId : undefined;
  const live = new Set<string>();
  for (const item of items) {
    const turnId = item.kind === "tool" ? turnOf(item) : undefined;
    if (turnId !== undefined) live.add(turnId);
  }
  let out: TranscriptItem[] | null = null;
  // A watched turn's steps not yet placed, and where its messages started among them.
  let waiting: { readonly steps: readonly ToolItem[]; placed: number; readonly notes: ReadonlyMap<string, number> } | null = null;
  const place = (into: TranscriptItem[], upTo: number): void => {
    if (waiting === null) return;
    const end = Math.min(upTo, waiting.steps.length);
    if (end > waiting.placed) {
      into.push(...waiting.steps.slice(waiting.placed, end));
      waiting.placed = end;
    }
  };
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (waiting !== null && out !== null) {
      const at = item.kind === "assistant" && item.messageId !== undefined ? waiting.notes.get(item.messageId) : undefined;
      if (at !== undefined) place(out, at);
      else {
        place(out, Number.POSITIVE_INFINITY);
        waiting = null;
      }
    }
    out?.push(item);
    if (item.kind !== "user") continue;
    // The turn's id: on the user row, or on the first row after it that has one.
    let turnId = turnOf(item);
    for (let next = index + 1; turnId === undefined && next < items.length && items[next]!.kind !== "user"; next += 1) {
      turnId = turnOf(items[next]!);
    }
    if (turnId === undefined || live.has(turnId)) continue;
    const reopened = extras.snapshot[turnId];
    if (reopened === undefined || reopened.steps.length === 0) continue;
    if (out === null) out = items.slice(0, index + 1);
    if (reopened.notesAfter !== undefined) waiting = { steps: reopened.steps, placed: 0, notes: reopened.notesAfter };
    else out.push(...reopened.steps);
  }
  if (out !== null) place(out, Number.POSITIVE_INFINITY);
  return out ?? items;
}

// ---------------------------------------------------------------------------
// Pictures

const ATTACHED_IMAGE = /(?:^|[\s("'`])((?:\/|~\/)[^\s"'`()<>]+\.(?:png|jpe?g|gif|webp|bmp|avif))(?=$|[\s)"'`.,;:!?])/gi;

function attachedPictures(text: string): string[] {
  return [...new Set([...text.matchAll(ATTACHED_IMAGE)].map((match) => match[1]!))];
}

// ---------------------------------------------------------------------------
// Usage

function positive(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/**
 * Marked per DESIGN.md 3.1. "reported": the provider counted this turn's
 * model calls (Core's token_count events, summed). "estimated": the
 * difference of the session's cumulative usage at this turn's end and the
 * previous one. "missing": nobody knows; the chat says so, never 0.
 */
function turnPrice(peakUsd: number, native: boolean, billed: number | undefined, estimated: boolean) {
  const estimate = native ? deepSeekTurnEstimate(billed, 0, peakUsd) : undefined;
  return {
    costUsd: estimate ?? peakUsd,
    costMark: estimated || estimate !== undefined ? "estimated" as const : "reported" as const,
    ...(native ? { deepSeekPrice: { peakUsd, ...(estimate !== undefined ? { billedEstimateUsd: estimate } : {}) } } : {}),
  };
}

export function turnUsageOf(
  extra: TurnExtra | undefined,
  result: Extract<TranscriptItem, { kind: "turn-result" }> | undefined,
  recorded?: TurnUsageReport,
): TurnUsage {
  const kept = result?.usage;
  const savedUsage = result?.timeline?.usage;
  const stale = savedUsage?.deepSeekPrice && kept && (savedUsage.input !== kept.inputTokens ||
    savedUsage.output !== kept.outputTokens || (kept.planCalls ?? 0) > 0 ||
    (kept.costKnown && Math.abs(kept.costUsd - savedUsage.deepSeekPrice.peakUsd) >= 1e-9));
  const saved = stale ? undefined : savedUsage;
  const liveProvider = extra?.calls?.provider;
  const nativeKept = kept?.deepSeekNative === true || kept?.deepSeekBilledEstimateUsd !== undefined;
  const native = liveProvider !== undefined ? liveProvider === "deepseek" : nativeKept;
  function reportUsage(report: TurnUsageReport | undefined): TurnUsage | null {
    if (!report) return null;
    // A saved price belongs to this report only if its counters and peak agree.
    const matches = (input?: number, output?: number, peak?: number) =>
      input !== undefined && output !== undefined && input === report.input && output === report.output &&
      peak !== undefined && report.costUsd !== undefined && Math.abs(peak - report.costUsd) < 1e-9;
    const timeline = saved?.deepSeekPrice && !saved.planCall && matches(saved.input, saved.output, saved.deepSeekPrice.peakUsd)
      ? saved.deepSeekPrice : undefined;
    const local = nativeKept && kept?.costKnown && !kept.planCalls && matches(kept.inputTokens, kept.outputTokens, kept.costUsd)
      ? kept : undefined;
    const useNative = liveProvider !== undefined ? native : timeline !== undefined || local !== undefined;
    return coreUsageOf(report, useNative, timeline?.billedEstimateUsd ?? local?.deepSeekBilledEstimateUsd);
  }
  function withKnownCost(usage: TurnUsage): TurnUsage {
    if (usage.costUsd !== undefined || usage.planCall || !kept?.costKnown || (kept.planCalls ?? 0) > 0 ||
        usage.input !== kept.inputTokens || usage.output !== kept.outputTokens) return usage;
    return { ...usage, ...turnPrice(kept.costUsd, native, kept.deepSeekBilledEstimateUsd, true) };
  }
  // A reopened turn: what Core recorded when it ended (schema 3's turns[].usage).
  const reopened = reportUsage(recorded);
  if (reopened !== null) return withKnownCost(reopened);
  // Core's own count for the turn (turn.usage.v1) comes first. A resumed
  // turn's empty report says nothing, so the older ways still apply to it.
  if (saved && !(saved.deepSeekPrice && liveProvider !== undefined && !native)) return saved;
  const core = reportUsage(extra?.coreUsage);
  if (core !== null) return withKnownCost(core);
  const delta = cumulativeDelta(extra?.cumulative, extra?.previous);
  const planCall = delta?.planCall ?? planHint(extra?.cumulative, extra?.previous);
  const matchingNative = liveProvider !== undefined ? native : native && kept?.inputTokens === delta?.input &&
    kept?.outputTokens === delta?.output && kept?.costKnown && delta?.costUsd !== undefined &&
    Math.abs(kept.costUsd - delta.costUsd) < 1e-9;
  const cost = delta !== null && delta.costUsd !== undefined && planCall !== true
    ? turnPrice(delta.costUsd, matchingNative === true, deepSeekTurnEstimate(
        extra?.cumulative?.deepSeekBilledEstimateUsd, extra?.previous?.deepSeekBilledEstimateUsd, delta.costUsd), true)
    : {};
  const plan = planCall === true ? { planCall: true } : {};
  if (extra?.calls !== undefined && extra.calls.count > 0) {
    return withKnownCost({
      input: extra.calls.input,
      output: extra.calls.output,
      ...(extra.calls.cached > 0 ? { cached: extra.calls.cached } : {}),
      ...(extra.calls.reasoning > 0 ? { reasoning: extra.calls.reasoning } : {}),
      ...cost,
      ...plan,
      mark: "reported",
    });
  }
  if (delta !== null) {
    return { input: delta.input, output: delta.output, ...cost, ...plan, mark: "estimated" };
  }
  // A turn this app did not see live: the row the projection kept, if any.
  // Desktop computed it, so it is an estimate at best.
  if (extra === undefined && kept !== undefined && kept.totalTokens > 0) {
    return {
      input: kept.inputTokens,
      output: kept.outputTokens,
      ...((kept.planCalls ?? 0) > 0 ? { planCall: true } :
        kept.costKnown ? turnPrice(kept.costUsd, native, kept.deepSeekBilledEstimateUsd, true) : {}),
      mark: "estimated",
    };
  }
  return { ...plan, mark: "missing" };
}

function coreUsageOf(usage: TurnUsageReport, native: boolean, savedBill?: number): TurnUsage | null {
  const tokens = (["input", "output", "cached", "reasoning"] as const).filter((key) => usage[key] !== undefined);
  const planCall = usage.planCalls !== undefined && usage.planCalls > 0;
  if (tokens.length === 0 && usage.costUsd === undefined && !planCall) return null;
  return {
    ...(usage.input !== undefined ? { input: usage.input } : {}),
    ...(usage.output !== undefined ? { output: usage.output } : {}),
    ...(usage.cached !== undefined && usage.cached > 0 ? { cached: usage.cached } : {}),
    ...(usage.reasoning !== undefined && usage.reasoning > 0 ? { reasoning: usage.reasoning } : {}),
    // A plan sign-in call bills no dollars; its zero is not a price.
    ...(usage.costUsd !== undefined && !planCall
      ? turnPrice(usage.costUsd, native, usage.billedEstimateUsd ?? savedBill, false) : {}),
    ...(planCall ? { planCall: true } : {}),
    mark: "reported",
  };
}

function planHint(now: UsageInfo | undefined, before: UsageInfo | undefined): boolean | undefined {
  if (now?.planCalls === undefined) return undefined;
  if (before === undefined) return undefined;
  return now.planCalls > (before.planCalls ?? 0);
}

function cumulativeDelta(
  now: UsageInfo | undefined,
  before: UsageInfo | undefined,
): { input: number; output: number; costUsd?: number; planCall?: boolean } | null {
  if (now === undefined || before === undefined) return null;
  const input = now.inputTokens - before.inputTokens;
  const output = now.outputTokens - before.outputTokens;
  // A reset or another counter scope: the difference means nothing.
  if (!positive(input) || !positive(output) || input + output === 0) return null;
  const costKnown = now.costKnown === true && before.costKnown === true && now.costUsd >= before.costUsd;
  const peak = now.costUsd - before.costUsd;
  return {
    input,
    output,
    ...(costKnown ? { costUsd: peak } : {}),
    ...(now.planCalls !== undefined ? { planCall: now.planCalls > (before.planCalls ?? 0) } : {}),
  };
}

// ---------------------------------------------------------------------------
// How a turn ended

const LATER = /rate.?limit|quota|budget|credit|billing|429|overloaded|capacity|insufficient/i;
/** What the projection writes on a turn's end row (sessionProjection.ts). */
const RESULT_MARKER = /^turn (?:errored|interrupted|complete)$/i;

export function turnEndOf(
  span: readonly TranscriptItem[],
  result: Extract<TranscriptItem, { kind: "turn-result" }> | undefined,
  extra: TurnExtra | undefined,
): TurnEnd | undefined {
  const errors = span.filter((item): item is Extract<TranscriptItem, { kind: "error" }> => item.kind === "error");
  const interruption = errors.filter(isTurnInterruption).at(-1);
  const code = extra?.error?.code;
  const completed = result !== undefined && result.ok && (result.stopReason === undefined || result.stopReason === "completed");
  // The disconnect a restart left in the turn's extras (keyed by turn id) also
  // reaches the part of the turn Core took up again after the restart. When
  // that part finished cleanly it is done, not interrupted a second time.
  // So is a reopened turn Core resumed and finished, whose one span holds the
  // interruption: the interruption keeps its own line in the chat.
  if (!completed && (interruption !== undefined || code === "DAEMON_DISCONNECTED")) {
    const cause = interruption?.abortReason === "process_killed"
      ? "process_exit"
      : interruption?.transportInterrupted === true && interruption.abortReason === undefined
        ? "connection"
        : "daemon_restart";
    // Core resumes an interrupted turn from its checkpoint; one it already
    // continued is not waiting any more.
    return { state: "interrupted", cause, resumable: interruption?.continued !== true,
      ...(interruption !== undefined ? { noticeId: interruption.id } : {}) };
  }
  if (result === undefined) {
    if (extra?.error === undefined) return undefined;
  } else if (result.ok && (result.stopReason === undefined || result.stopReason === "completed")) {
    return { state: "done" };
  } else if (result.stopReason === "stopped") {
    return { state: "stopped", by: "user" };
  }
  // The end row's own text is a marker ("turn errored"), never words for the person.
  const said = result !== undefined && !RESULT_MARKER.test(result.text.trim()) ? result.text.trim() : "";
  const message =
    extra?.error?.message ??
    errors.at(-1)?.text ??
    extra?.failure ??
    (result?.timeline?.recovery?.kind === "refused" ? "model unavailable" : undefined) ??
    (said.length > 0 ? said : "The turn failed.");
  const advice = extra?.advice;
  const later = LATER.test(`${advice?.code ?? code ?? ""} ${message}`);
  // Core's advice (turn.failure.v1) decides when it is there: a retryable
  // failure can be tried again now (or later, for a limit), one that is not
  // waits for a limit to clear or will not get better.
  const retry = advice !== undefined
    ? advice.retryable ? (later ? "later" : "now") : later ? "later" : "never"
    : later
      ? "later"
      : extra?.error?.retryable === false
        ? "never"
        : "now";
  // A reopened turn's code is the one Core recorded on its failure (turnFailures[].code).
  const shownCode = code ?? advice?.code ?? errors.at(-1)?.failureCode;
  // Core's own code, live or from a reopened transcript: compact_failed means
  // the conversation no longer fits, and a Core chat then offers Compact.
  const coreCode = code ?? advice?.code ?? extra?.failureCode ?? errors.at(-1)?.failureCode;
  return {
    state: "failed",
    message,
    ...(shownCode !== undefined ? { code: shownCode } : {}),
    retry,
    // Without Core's advice a failed turn leaves the chat usable.
    chatUsable: advice?.sessionUsable ?? true,
    ...(coreCode === "compact_failed" ? { contextFull: true as const } : {}),
  };
}

// ---------------------------------------------------------------------------
// Turns

export interface TurnModelCache {
  readonly closed: Map<string, { readonly deps: readonly unknown[]; readonly turn: ChatTurn }>;
}

export function createTurnModelCache(): TurnModelCache {
  return { closed: new Map() };
}

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export interface BuildOptions {
  /** The step title (ActivityGroup's stepLabel), passed in to keep this file free of React. */
  readonly title: (item: ToolItem) => string;
  readonly cache?: TurnModelCache;
  /** The chat's project folder: a relative path a tool opened is read from it. */
  readonly cwd?: string;
}

function absolute(path: string, cwd: string | undefined): string {
  if (/^(?:\\\\\?\\)?[a-z]:[\\/]/i.test(path) || path.startsWith("/") || path.startsWith("~/") || cwd === undefined || cwd.length === 0) return path;
  return `${cwd.replace(/\/+$/, "")}/${path.replace(/^\.\//, "")}`;
}

function turnIdentities(span: readonly TranscriptItem[], user: TranscriptItem | undefined): (string | undefined)[] {
  const ids: (string | undefined)[] = [];
  for (const item of [user, ...span]) {
    if (item === undefined) continue;
    if ("operationId" in item) ids.push(item.operationId);
    if ("turnId" in item) ids.push(item.turnId);
  }
  return ids;
}

function buildTurn(
  span: readonly TranscriptItem[],
  user: Extract<TranscriptItem, { kind: "user" }> | undefined,
  result: Extract<TranscriptItem, { kind: "turn-result" }> | undefined,
  running: boolean,
  extra: TurnExtra | undefined,
  extras: SessionExtras,
  options: BuildOptions,
): ChatTurn {
  const id = result?.turnId ?? extra?.turnId ?? result?.id ?? user?.id ?? span[0]?.id ?? "turn";
  const parts: Part[] = [];
  if (user !== undefined) parts.push({ type: "message", id: user.id, role: "user", text: user.text, final: true });
  const reasoning = (extra?.reasoning ?? []).map((block, index): ReasoningPart => {
    const text = block.text.trim();
    const first = text.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "";
    return {
      type: "reasoning",
      id: `reasoning-${id}-${index}`,
      preview: block.redacted ? "Thinking is hidden by the provider" : first.length > 140 ? `${first.slice(0, 139)}…` : first,
      ...(block.redacted ? { redacted: true } : { text }),
      afterTools: block.afterTools,
    };
  });
  let reasoningAt = 0;
  let toolsSeen = 0;
  const pushReasoning = (): void => {
    while (reasoningAt < reasoning.length && reasoning[reasoningAt]!.afterTools <= toolsSeen) {
      parts.push(reasoning[reasoningAt]!);
      reasoningAt += 1;
    }
  };
  const tools: ToolItem[] = [];
  const made: string[] = [];
  const restoredOpened: string[] = [];
  const lastIndex = span.length - 1;
  span.forEach((item, index) => {
    pushReasoning();
    switch (item.kind) {
      case "assistant":
        if (item.text.trim().length > 0) {
          parts.push({ type: "message", id: item.id, role: "agent", text: item.text, final: !running || index < lastIndex });
        }
        break;
      case "tool": {
        if (item.pictures && stepKindOf(item.toolName) !== "read" && !/screenshot/i.test(item.toolName)) made.push(...item.pictures);
        tools.push(item);
        toolsSeen += 1;
        parts.push(stepOf(item, extras, options.title));
        const child = coreChildOf(item, running);
        if (child !== null) parts.push(child);
        break;
      }
      case "media":
        (item.origin === "opened" ? restoredOpened : made).push(...item.paths);
        break;
      case "status":
        parts.push({ type: "notice", id: item.id, tone: "info", text: item.text });
        break;
      case "error":
        parts.push({ type: "notice", id: item.id, tone: "error", text: item.text });
        break;
      default:
        break;
    }
  });
  toolsSeen = Number.POSITIVE_INFINITY;
  pushReasoning();
  const todo = todoPart(id, tools);
  if (todo !== null) parts.push(todo);
  const plans = planPartsFrom(extra);
  parts.push(...plans);
  const reopened = snapshotTurnFor(extras, turnIdentities(span, user));
  parts.push(...snapshotPlanParts(id, reopened, todo !== null, plans.length > 0));
  // Core's workspace comparison: as this app saw it (it may hold the diff), or as Core recorded it.
  const compared = extra?.changes ?? reopened?.turn.changes;
  const checkpoint = compared === undefined ? null
    : checkpointChangesPart(extra?.changes !== undefined ? extra.turnId ?? id : reopened!.turn.turnId, compared);
  const edits = checkpoint === null ? changesPart(id, tools) : null;
  // Without a comparison the edits this app saw stand. What a command changed is not known then.
  const partial = compared?.skipped === true && tools.some((item) => stepKindOf(item.toolName) === "command");
  const changes = checkpoint ?? (edits !== null && partial ? { ...edits, note: NOT_COMPARED } : edits);
  if (changes !== null) {
    // A reopened edit step that only names its files shows the turn's change for them.
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!;
      if (part.type !== "step" || part.kind !== "edit" || !editNamesOnly(part.item)) continue;
      const change = changesFor(changes, namedPaths(part.item), options.cwd);
      if (change !== null) parts[index] = { ...part, change };
    }
    parts.push(changes);
  }
  const opened = [...new Set([...restoredOpened, ...parts.flatMap((part) =>
    part.type === "step" && part.state === "done" ? (part.media ?? []).map((path) => absolute(path, options.cwd)) : [])])];
  const attached = user !== undefined ? attachedPictures(user.text) : [];
  if (made.length > 0) parts.push({ type: "media", id: `media-made-${id}`, paths: [...new Set(made)], origin: "made" });
  if (opened.length > 0) parts.push({ type: "media", id: `media-opened-${id}`, paths: opened, origin: "opened" });
  if (attached.length > 0) parts.push({ type: "media", id: `media-attached-${id}`, paths: attached, origin: "attached" });
  const end = running ? undefined : turnEndOf(span, result, extra);
  const startedAt = extra?.startedAt;
  const endedAt = extra?.endedAt;
  return {
    id,
    source: "core",
    ...(extra?.providerWait ? { providerWait: extra.providerWait } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(end !== undefined ? { end } : {}),
    usage: running ? { mark: "missing" } : turnUsageOf(extra, result, reopened?.turn.usage),
    parts,
    span,
    ...(user !== undefined ? { user } : {}),
    ...(result !== undefined ? { result } : {}),
    running,
    lastItemId: result?.id ?? span.at(-1)?.id ?? user?.id ?? id,
  };
}

/**
 * Splits the transcript into turns the way timeline.ts always has: a turn
 * runs from a user message to its turn-result row; content after a
 * turn-result and before the next user message belongs to no turn. The last
 * turn without a turn-result is running only while the session streams.
 */
export function buildChatTurns(
  items: readonly TranscriptItem[],
  streaming: boolean,
  extras: SessionExtras = EMPTY_EXTRAS,
  options: BuildOptions,
): readonly ChatTurn[] {
  const turns: ChatTurn[] = [];
  let start = 0;
  let user: Extract<TranscriptItem, { kind: "user" }> | undefined;
  const seen = new Set<string>();
  for (let index = 0; index <= items.length; index += 1) {
    const item = items[index];
    const atEnd = index === items.length;
    if (!atEnd && item!.kind === "user") {
      // A user message with no turn-result before it closes nothing: the
      // previous span was orphan content, as in phase 1.
      start = index + 1;
      user = item as Extract<TranscriptItem, { kind: "user" }>;
      continue;
    }
    if (!atEnd && item!.kind !== "turn-result") continue;
    const span = items.slice(start, index);
    const result = atEnd ? undefined : (item as Extract<TranscriptItem, { kind: "turn-result" }>);
    if (atEnd && span.length === 0 && user === undefined) break;
    const running = atEnd && streaming;
    const extra = turnExtraFor(extras, [result?.turnId, ...turnIdentities(span, user)]);
    const toolExtras = span.flatMap((entry) => (entry.kind === "tool" ? [toolExtraFor(extras, entry.requestId)] : []));
    const deps = [user, result, extra, snapshotTurnFor(extras, turnIdentities(span, user)), ...span, ...toolExtras];
    const key = result?.id ?? user?.id ?? `orphan-${index}`;
    const cached = !running && result !== undefined ? options.cache?.closed.get(key) : undefined;
    const turn = cached !== undefined && sameDeps(cached.deps, deps)
      ? cached.turn
      : buildTurn(span, user, result, running, extra, extras, options);
    if (!running && result !== undefined) options.cache?.closed.set(key, { deps, turn });
    seen.add(key);
    turns.push(turn);
    user = undefined;
    start = index + 1;
    if (atEnd) break;
  }
  // Forget turns that left the transcript (a reset, another session).
  if (options.cache !== undefined) {
    for (const key of options.cache.closed.keys()) if (!seen.has(key)) options.cache.closed.delete(key);
  }
  return turns;
}
