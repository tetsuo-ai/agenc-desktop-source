/**
 * The shared turn model (timeline1/DESIGN.md section 3.1) as it crosses from
 * the main process to the renderer for an outside agent's chat: whole
 * objects, each part with a stable id, replaced whole. Nothing here is a
 * delta. The renderer draws these with the same timeline and cards as Core's
 * turns (turnModel.ts adds the projection's row to each step).
 *
 * Pure data, JSON-safe: it is sent over IPC and kept with the chat.
 */

export type StepKind = "command" | "read" | "edit" | "write" | "search" | "fetch" | "agent" | "market" | "other";

export type TurnEnd =
  | { readonly state: "done" }
  | { readonly state: "stopped"; readonly by: "user" }
  | {
      readonly state: "interrupted";
      readonly cause: "daemon_restart" | "process_exit" | "connection";
      readonly resumable: boolean;
      /** The Core transcript notice this end line represents. */
      readonly noticeId?: string;
    }
  | {
      readonly state: "failed";
      readonly message: string;
      readonly code?: string;
      /** This outside agent offers a login in a terminal. */
      readonly canSignIn?: true;
      /** Core ended the turn because the conversation no longer fits (compact_failed): a Core chat offers Compact. */
      readonly contextFull?: true;
      readonly retry: "now" | "later" | "never";
      readonly chatUsable: boolean;
    };

export interface TurnUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cached?: number;
  readonly reasoning?: number;
  readonly costUsd?: number;
  readonly planCall?: boolean;
  /** Where the token numbers came from. "missing": nobody said; the chat never shows 0. */
  readonly mark: "reported" | "estimated" | "missing";
  /** Where the cost came from, when there is one. */
  readonly costMark?: "reported" | "estimated";
  /** A total the source gave without the split (Claude Code's sub-agent count). */
  readonly total?: number;
}

export interface WireMessagePart {
  readonly type: "message";
  readonly id: string;
  readonly role: "user" | "agent";
  readonly text: string;
  /** False only while the agent is still writing it. */
  readonly final: boolean;
}

export interface WireStepPart {
  readonly type: "step";
  readonly id: string;
  readonly kind: StepKind;
  /** The tool's own name, as the agent called it. */
  readonly tool: string;
  /** The agent's own short title, when it gave one (ACP tool calls do). */
  readonly title?: string;
  readonly target?: string;
  readonly state: "running" | "done" | "failed" | "denied";
  /** The tool's input, bounded (a long field is cut). */
  readonly input?: unknown;
  readonly output?: string;
  readonly outputDropped?: boolean;
  readonly startedAt?: number;
  readonly durationMs?: number;
  readonly media?: readonly string[];
  /** Only when the agent reported one. */
  readonly exitCode?: number;
}

export interface WirePlanPart {
  readonly type: "plan";
  readonly id: string;
  readonly title?: string;
  readonly origin: "todo" | "plan";
  readonly steps: readonly { readonly text: string; readonly state: "pending" | "running" | "done" }[];
}

export interface WireChangedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly op: "add" | "update" | "delete" | "write";
  /** Distinct steps that changed this path, in order. Absent in older turns and workspace snapshots. */
  readonly stepIds?: readonly string[];
  /** A write over a file whose earlier content the agent never gave: no line counts are known. */
  readonly linesUnknown?: true;
}

export interface WireChangesPart {
  readonly type: "changes";
  readonly id: string;
  readonly files: readonly WireChangedFile[];
  /** apply_patch text or a unified diff (ChangesCard reads both). */
  readonly diff?: string;
  /** Outside engines identify the tool step for each apply_patch file section. */
  readonly sectionSteps?: readonly string[];
  readonly from: "tools" | "checkpoint";
}

/** Add one tool change to the file's turn total, keeping each contributing step once. */
export function mergeToolChange(previous: WireChangedFile | undefined, change: WireChangedFile, stepId: string): WireChangedFile {
  const steps = previous?.stepIds ?? [];
  const unknown = previous?.linesUnknown || change.linesUnknown;
  return {
    path: change.path,
    added: unknown ? 0 : (previous?.added ?? 0) + change.added,
    removed: unknown ? 0 : (previous?.removed ?? 0) + change.removed,
    // A file the turn made and then edited is still a new file.
    op: change.op === "delete" ? "delete" : previous?.op ?? change.op,
    stepIds: steps.includes(stepId) ? steps : [...steps, stepId],
    ...(unknown ? { linesUnknown: true } : {}),
  };
}

export interface WireMediaPart {
  readonly type: "media";
  readonly id: string;
  readonly paths: readonly string[];
  readonly origin: "made" | "opened" | "attached";
}

export interface WireReasoningPart {
  readonly type: "reasoning";
  readonly id: string;
  readonly preview: string;
  readonly text?: string;
  readonly redacted?: boolean;
  /** Steps made before it: its place among the steps. */
  readonly afterTools: number;
}

export interface WireNoticePart {
  readonly type: "notice";
  readonly id: string;
  readonly tone: "info" | "error";
  readonly text: string;
}

/** An ask of the agent's: the card is Desktop's permission sheet; this is its record in the turn. */
export interface WireAskPart {
  readonly type: "ask";
  readonly id: string;
  readonly kind: "permission" | "question" | "plan";
  readonly state: "pending" | "answered" | "expired";
  readonly tool?: string;
  /** The person's answer, once given. */
  readonly answer?: "allow" | "deny";
  /** The step it was about. */
  readonly callId?: string;
}

/** How an agent's own sub-agent stands. pw-lineage DESIGN.md 2.1. */
export type ChildState = "running" | "waiting" | "done" | "failed" | "stopped";

/**
 * One of the agent's own sub-agents, at the place of the call that started
 * it. Only a child the agent's stream reported: never guessed from a tool
 * name or from text. Its own timeline travels with it (`turn`) when the
 * stream carries the child's steps.
 */
export interface WireChildPart {
  readonly type: "child";
  /** The child's lineage node id ("claude:<tool_use id>", "codex:<thread id>", "core:<call id>"). */
  readonly id: string;
  /** The parent's tool call that started it. */
  readonly callId: string;
  readonly agent: { readonly kind: string; readonly model?: string; readonly effort?: string; readonly role?: string; readonly name?: string };
  /** Short: the description the parent gave, else the prompt's first line. */
  readonly task: string;
  readonly prompt?: string;
  readonly state: ChildState;
  /** The child's live step line while it runs. */
  readonly step?: string;
  readonly result?: string;
  readonly usage: TurnUsage;
  readonly toolUses?: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
  /** It runs on after the parent's turn (Claude Code's background agents). */
  readonly background?: boolean;
  /** The child's own steps and words, as one turn of the same model. */
  readonly turn?: WireChatTurn;
  /** The child's own thread or session id, when its agent named one (Core's spawned agents). */
  readonly sessionId?: string;
}

export type WirePart =
  | WireChildPart
  | WireMessagePart
  | WireStepPart
  | WirePlanPart
  | WireChangesPart
  | WireMediaPart
  | WireReasoningPart
  | WireNoticePart
  | WireAskPart;

export interface WireChatTurn {
  readonly id: string;
  readonly source: "outside";
  /** Which agent ran it, and on what, as the agent reported. */
  readonly agent: { readonly kind: string; readonly model?: string; readonly effort?: string };
  readonly startedAt: number;
  readonly endedAt?: number;
  /** Work time excluding waits for the person. Older records may have only a duration or wall times. */
  readonly durationMs?: number;
  /** Absent while the turn runs. */
  readonly end?: TurnEnd;
  readonly usage: TurnUsage;
  /**
   * Models the turn's own messages ran on other than the one the agent reported
   * for the turn (`agent.model`), as its stream named them: Claude Code's plan
   * mode runs on Sonnet whatever was picked. Only what the stream said.
   */
  readonly ranOn?: readonly string[];
  readonly parts: readonly WirePart[];
}

export const CHILD_PROMPT_CAP = 4_000;
export const CHILD_RESULT_CAP = 8_000;

/** A child's short task: the description given, else the prompt's first line, one line, bounded. */
export function childTask(description: unknown, prompt: unknown): string {
  const pick = [description, prompt].find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? "";
  const line = pick.trim().split("\n")[0]!.replace(/\s+/g, " ").trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line.length > 0 ? line : "Sub-agent";
}

/** One line of a step list (Codex's plan, ACP's plan, a to-do tool) to the plan's own states. */
export function planStepState(status: unknown): "pending" | "running" | "done" {
  if (typeof status !== "string") return "pending";
  if (/^(completed|done|complete)$/i.test(status)) return "done";
  if (/^(in_?progress|inprogress|running|active)$/i.test(status)) return "running";
  return "pending";
}

/** Which kind of step a tool is, from its role. Never from the agent's name. */
export function stepKindOf(toolName: string): StepKind {
  // To-do and plan tools are the turn's plan, not a file write.
  if (/^(todo_?write|update_plan|task_?create|task_?update)$/i.test(toolName)) return "other";
  if (/^market_|market/i.test(toolName)) return "market";
  if (/spawn|agent|delegate|^task$/i.test(toolName)) return "agent";
  if (/patch|edit|replace/i.test(toolName)) return "edit";
  if (/write|create_file/i.test(toolName)) return "write";
  if (/read|view_image|cat$/i.test(toolName)) return "read";
  if (/grep|glob|search|find|^ls$|list/i.test(toolName)) return "search";
  if (/fetch|web|browse|http/i.test(toolName)) return "fetch";
  if (/exec|bash|shell|command|terminal|run/i.test(toolName)) return "command";
  return "other";
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const split = text.split("\n");
  if (split.at(-1) === "") split.pop();
  return split;
}

/** Line diff of two small texts (LCS), as apply_patch hunk lines. */
export function lineDiff(before: string, after: string): { readonly added: number; readonly removed: number; readonly hunk: readonly string[] } {
  const a = splitLines(before);
  const b = splitLines(after);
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
    } else if (j < b.length && (i >= a.length || table[i]![j + 1]! >= table[i + 1]![j]!)) {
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

/** Counts of a unified diff's added and removed lines (headers left out). */
export function unifiedDiffCounts(diff: string): { readonly added: number; readonly removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

/** Lines of a markdown list as plan steps; the whole text as one step otherwise. */
export function markdownSteps(text: string): { text: string; state: "pending" | "running" | "done" }[] {
  const steps: { text: string; state: "pending" | "running" | "done" }[] = [];
  for (const raw of text.split("\n")) {
    const match = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[( |x|X|~)\]\s+)?(.+)$/.exec(raw);
    if (match === null) continue;
    const mark = match[1];
    steps.push({ text: match[2]!.trim().slice(0, 400), state: mark === "x" || mark === "X" ? "done" : mark === "~" ? "running" : "pending" });
  }
  if (steps.length > 0) return steps.slice(0, 100);
  const first = text.trim().split("\n")[0]?.trim() ?? "";
  return [{ text: first.slice(0, 400), state: "pending" }];
}

