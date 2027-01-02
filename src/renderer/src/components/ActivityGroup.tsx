/**
 * The build process, shown the way Claude Code shows it: consecutive tool
 * calls stack as one bordered pile of bars — one bar per step, no prose
 * above them. Each bar expands to the exact command it ran and what it
 * returned. A finished pile stays printed in the chat as the record of
 * that part; the agent's narration flows around it as normal messages.
 */

import { marketStepLabel, marketToolOf } from "../marketStepWords.js";
import { failedStep } from "../marketExpectedNo.js";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { activityVerb, unansweredResult } from "../activityWords.js";
import { delegateAgentLabel, isDelegateAgent } from "../../../shared/delegation.js";
import type { ToolItem } from "../sessionProjection.js";
import { DiffView, extractPatchInput, parseApplyPatch } from "./DiffView.js";
import { editNamesOnly, namedPaths } from "../editTargets.js";

/** A patch call's text, when the tool is a patch tool and it parses. */
function patchOf(item: ToolItem, toolName = item.toolName): string | null {
  if (!/patch/i.test(toolName)) return null;
  const patch = extractPatchInput(item.input);
  return patch !== null && (parseApplyPatch(patch)?.length ?? 0) > 0 ? patch : null;
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function Chevron({ open }: { readonly open: boolean }): ReactNode {
  return (
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      aria-hidden="true"
      className={`ag-chevron ${open ? "open" : ""}`}
    >
      <path d="m6 4.4 3.6 3.6L6 11.6" {...stroke} />
    </svg>
  );
}

function basename(path: string): string {
  return path.replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? path;
}

function firstCommand(command: string): string {
  const head = command.split(/&&|\|\||[;|\n]/)[0]?.trim() ?? command;
  const flat = head.replace(/\s+/g, " ");
  return flat.length > 72 ? `${flat.slice(0, 71)}…` : flat;
}

function inputFields(item: ToolItem): {
  readonly command?: string;
  readonly path?: string;
  readonly pattern?: string;
  readonly url?: string;
} {
  const input = (item.input ?? {}) as Record<string, unknown>;
  const command = [input.cmd, input.command].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const path = [input.file_path, input.path, input.filename].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const pattern = [input.pattern, input.query].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const url = typeof input.url === "string" ? input.url : undefined;
  return {
    ...(command !== undefined ? { command } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(pattern !== undefined ? { pattern } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

/** What one step did, in the words a person would use for it. */
export function stepLabel(item: ToolItem, timeline = false): string {
  // The chat look: a write, edit or read its turn ended without an answer for is not told as done.
  if (timeline && unansweredResult(item)) {
    const doing = stepLabel({ ...item, state: "running" }, true);
    return `Did not finish ${doing.charAt(0).toLowerCase()}${doing.slice(1)}`;
  }
  const { command, path, pattern, url } = inputFields(item);
  const running = item.state === "running";
  if (timeline) {
    const name = item.toolName;
    if (/TodoWrite|TaskUpdate|TaskCreate|update_plan|todo_write/i.test(name)) return running ? "Updating the plan" : "Updated the plan";
    if (/AskUserQuestion|request_user_input/i.test(name)) return running ? "Asking you" : "Asked you";
    if (/ExitPlanMode/i.test(name)) return running ? "Asking about the plan" : "Asked about the plan";
    // A Market step by what it did, not "Completed a step" or "Read files" (marketStepWords.ts).
    const market = marketStepLabel(name, item.input, running);
    if (market !== null) return market;
    if (/market_delegate$/i.test(name)) {
      const agent = (item.input as Record<string, unknown> | null)?.agent;
      const target = isDelegateAgent(agent) ? ` to ${delegateAgentLabel(agent)}` : "";
      return `${running ? "Handing" : "Handed"} a job${target}`;
    }
  }
  if (/exec|bash|shell/i.test(item.toolName) && command !== undefined) {
    return `${running ? "Running" : "Ran"} ${firstCommand(command)}`;
  }
  if (/read/i.test(item.toolName) && path !== undefined) {
    return `${running ? "Reading" : "Read"} ${basename(path)}`;
  }
  if (/write|create/i.test(item.toolName) && path !== undefined) {
    return `${running ? "Writing" : "Wrote"} ${basename(path)}`;
  }
  if (/edit|patch/i.test(item.toolName) && path !== undefined) {
    return `${running ? "Editing" : "Edited"} ${basename(path)}`;
  }
  const patch = patchOf(item);
  if (patch !== null) {
    const files = parseApplyPatch(patch) ?? [];
    const target = files.length === 1 && files[0] !== undefined ? basename(files[0].path) : `${files.length} files`;
    return `${running ? "Editing" : "Edited"} ${target}`;
  }
  // A reopened patch: Core names its files, not its text ("Edited 2 files").
  const named = timeline && editNamesOnly(item) ? namedPaths(item) : [];
  if (named.length > 0) {
    return `${running ? "Editing" : "Edited"} ${named.length === 1 ? basename(named[0]!) : `${named.length} files`}`;
  }
  if (/grep|glob|search/i.test(item.toolName) && pattern !== undefined) {
    return `${running ? "Searching" : "Searched"} for ${pattern.length > 56 ? `${pattern.slice(0, 55)}…` : pattern}`;
  }
  if (/fetch/i.test(item.toolName) && url !== undefined) {
    try {
      return `${running ? "Fetching" : "Fetched"} ${new URL(url).host}`;
    } catch {
      return `${running ? "Fetching" : "Fetched"} ${url.slice(0, 56)}`;
    }
  }
  if (timeline) {
    const verb = activityVerb(item.toolName);
    const done: Record<string, string> = {
      "running commands": "Ran a command", "reading context": "Read files", "editing files": "Edited files",
      "writing files": "Wrote files", searching: "Searched", "fetching sources": "Fetched a source",
      browsing: "Browsed a page", "coordinating agents": "Checked on agents", "creating media": "Created media",
      "waiting for results": "Waited for results", "transcribing audio": "Transcribed audio",
      "waiting for input": "Asked you", planning: "Updated the plan", working: "Completed a step",
    };
    return running ? verb[0]!.toUpperCase() + verb.slice(1) : done[verb] ?? "Completed a step";
  }
  const hint = command ?? path ?? pattern ?? url;
  return hint !== undefined
    ? `${running ? "Running" : "Ran"} ${item.toolName}: ${String(hint).slice(0, 56)}`
    : `${running ? "Running" : "Ran"} ${item.toolName}`;
}

/** The command a bar expands to, when the step has one worth showing. */
export function stepCommand(item: ToolItem): string | null {
  // A Market search's words are not a command ("$ sea", rt11-b).
  if (marketToolOf(item.toolName) !== null) return null;
  const { command, path, pattern, url } = inputFields(item);
  if (command !== undefined) return command;
  if (path !== undefined) return path;
  if (pattern !== undefined) return pattern;
  if (url !== undefined) return url;
  return null;
}

export function StepRow({
  item,
  call,
  time,
  windowDiff = false,
  retriedSuccessfully = false,
}: {
  readonly item: ToolItem;
  /** The Changes card identifies the source call by its position and the tool's own name. */
  readonly call?: { readonly label: string; readonly tool: string };
  /** Timeline: how long Core says the call took, already formatted. */
  readonly time?: string;
  readonly windowDiff?: boolean;
  /**
   * A failed attempt a later success of the same command superseded
   * (retriedSuccessfullyTools). It stays visible and inspectable in
   * place, in neutral text with its status said outright; red is
   * reserved for failures still standing, so the rows that read as
   * failed always match the expanded group's "N failed" count.
   */
  readonly retriedSuccessfully?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  // The chat look: an edit step that only names its files has no command to show (not "$ notes.txt").
  const command = windowDiff && editNamesOnly(item) ? null : stepCommand(item);
  const output = item.output;
  const patch = patchOf(item, call?.tool);
  const expandable = call !== undefined || command !== null || output !== undefined || patch !== null;
  return (
    <div className={`ag-step ${item.state}${failedStep(item) && !retriedSuccessfully ? " err" : ""}${retriedSuccessfully ? " retried" : ""}`}>
      <button
        className="ag-step-head"
        aria-expanded={call !== undefined ? open : undefined}
        onClick={() => expandable && setOpen((value) => !value)}
      >
        <span className="ag-step-label">{call?.label ?? stepLabel(item, windowDiff)}</span>
        {retriedSuccessfully && <span className="ag-step-status">Retried successfully</span>}
        {time !== undefined && <span className="ag-step-time">{time}</span>}
        {expandable && <Chevron open={open} />}
      </button>
      {open && (
        <div className="ag-step-detail">
          {patch !== null && <DiffView patch={patch} windowed={windowDiff} scope={`call ${call ? item.id : item.requestId}`} />}
          {(command !== null || call !== undefined) && patch === null && (
            <div className="ag-cmd">
              <span className="ag-cmd-dollar">{call ? `${call.tool} ` : "$ "}</span>
              {command}
            </div>
          )}
          {output !== undefined && <pre className="ag-out">{output}</pre>}
        </div>
      )}
    </div>
  );
}

/** A group entry: a tool step, or the short narration between two steps. */
export type ActivityEntry =
  | { readonly kind: "tool"; readonly item: ToolItem }
  | { readonly kind: "note"; readonly id: string; readonly text: string };

/** A passing chain also ran its final command. Ignore quotes, comments and directory changes. */
function lastChainedCommand(command: string): string | undefined {
  const masked = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"|\\./g, token => " ".repeat(token.length));
  const boundary = masked.lastIndexOf("&&");
  if (boundary < 0 || /[#|`$();\n'"<>]|(?:^|&&)\s*(?:cd|pushd|popd)\b/.test(masked)) return undefined;
  const last = command.slice(boundary + 2).trim();
  return /^[\w./:-]+(?:\s+[\w./:-]+)*$/.test(last) ? last : undefined;
}

/**
 * The unresolved failures of a group: failedStep rows that no later
 * settled success of the same command (same working directory, chained
 * final command included) superseded. This one set is the meaning of
 * "failed" in the expanded group: the expanded header badge counts
 * it, the toggle is offered only when it is non-empty, and
 * failures-only shows exactly its rows. A superseded failed attempt
 * stays visible under All, in its original place; it is history, not
 * a failure still standing, so it never appears under failures-only.
 * The one exception is ActivityGroup's closed summary, which keeps
 * the original collapsed behavior the buyer asked to preserve: it
 * counts every failedStep row, superseded attempts included.
 */
export function unresolvedFailedTools(
  tools: readonly ToolItem[],
): ReadonlySet<ToolItem> {
  const passed = new Set<string>();
  const unresolved = new Set<ToolItem>();
  for (const tool of [...tools].reverse()) {
    const input = tool.input as Record<string, unknown> | null;
    const command = input?.command ?? input?.cmd;
    const key = activityVerb(tool.toolName) === "running commands" && typeof command === "string"
      ? JSON.stringify([command.trim(), input?.cwd ?? input?.workdir]) : undefined;
    if (failedStep(tool)) {
      if (!key || !passed.has(key)) unresolved.add(tool);
    } else if (key && typeof command === "string" && tool.settled && !tool.approvalDenied) {
      passed.add(key);
      const last = lastChainedCommand(command);
      if (last) passed.add(JSON.stringify([last, input?.cwd ?? input?.workdir]));
    }
  }
  return unresolved;
}

/**
 * The superseded attempts of a group: failedStep rows a later settled
 * success of the same command superseded — the complement of
 * unresolvedFailedTools among failed rows. Under All they stay visible
 * in their original place, in neutral text with an explicit "Retried
 * successfully" status and their command/output still inspectable;
 * red is reserved for the unresolved rows the expanded badge counts,
 * so two red rows never sit beside a "1 failed" badge. They never appear
 * under failures-only and never offer the toggle by themselves.
 */
export function retriedSuccessfullyTools(
  tools: readonly ToolItem[],
): ReadonlySet<ToolItem> {
  const unresolved = unresolvedFailedTools(tools);
  return new Set(
    tools.filter((tool) => failedStep(tool) && !unresolved.has(tool)),
  );
}

/**
 * Whether an expanded group offers the "Failures only" toggle: a folded pile
 * (small piles of two or fewer never fold, and stay unchanged) that
 * contains at least one unresolved failed step. No new size threshold
 * is invented; the existing fold boundary is the short/long line.
 */
export function failuresToggleVisible(toolCount: number, failedCount: number): boolean {
  return toolCount > 2 && failedCount > 0;
}

/**
 * The entries an expanded group shows. Failures-only keeps exactly the
 * unresolved failed rows (unresolvedFailedTools: the failedStep
 * classification, so a Market tool's expected "no" is not a failure,
 * minus attempts a later success superseded) in their original order
 * and identity; All returns every entry untouched, notes and superseded
 * attempts included, in original order. Filtering only hides rows: it
 * never reruns a tool.
 */
export function visibleActivityEntries(
  entries: readonly ActivityEntry[],
  failuresOnly: boolean,
): readonly ActivityEntry[] {
  if (!failuresOnly) return entries;
  const unresolved = unresolvedFailedTools(
    entries.flatMap((entry) => (entry.kind === "tool" ? [entry.item] : [])),
  );
  return entries.filter(
    (entry) => entry.kind === "tool" && unresolved.has(entry.item),
  );
}

/**
 * Failures-only state for one group. If a live update leaves no failed
 * steps, the filter falls back to All at once and the state resets, so a
 * failure that arrives later finds the toggle off, not still filtering.
 * Each group calls this itself, so groups never filter one another.
 */
export function useFailuresOnly(
  failedCount: number,
): readonly [boolean, (value: boolean) => void] {
  const [failuresOnly, setFailuresOnly] = useState(false);
  useEffect(() => {
    if (failedCount === 0 && failuresOnly) setFailuresOnly(false);
  }, [failedCount, failuresOnly]);
  return [failuresOnly && failedCount > 0, setFailuresOnly];
}

/**
 * One labeled "Failures only" toggle, beside the failure count in the
 * expanded group's header and a sibling outside the fold trigger (never
 * nested in it, so pressing it filters and never folds). A native
 * button: Tab reaches it, Enter and Space press it, and aria-pressed
 * plus its filled selected state persist while the filter is in force;
 * pressing it again returns to All. It only flips the filter; no tool
 * is ever rerun.
 */
export function FailuresOnlyToggle({
  failuresOnly,
  onChange,
}: {
  readonly failuresOnly: boolean;
  readonly onChange: (value: boolean) => void;
}): ReactNode {
  const toggle = useRef<HTMLButtonElement>(null);
  // A live update can leave no unresolved failures and take this toggle
  // away while it holds focus. Hand focus to the group's own head
  // instead of dropping it on the page body, so keyboard place is kept
  // where the person was working. Layout timing: the cleanup must run
  // while the toggle is still in the tree and still focused; a passive
  // cleanup runs after removal, when focus is already lost.
  useLayoutEffect(() => {
    const node = toggle.current;
    return () => {
      if (node === null || typeof document === "undefined") return;
      if (document.activeElement !== node) return;
      node
        .closest(".tl-fold, .tl-group, .ag-steps")
        ?.querySelector<HTMLElement>(".tl-work-head, .ag-fold-head")
        ?.focus();
    };
  }, []);
  return (
    <button
      ref={toggle}
      type="button"
      className="ag-failures-toggle"
      aria-pressed={failuresOnly}
      onClick={() => onChange(!failuresOnly)}
    >
      Failures only
    </button>
  );
}

/** "Read · 34 steps" when one verb runs the show, else "34 steps". */
function groupSummary(tools: readonly ToolItem[]): string {
  const steps = `${tools.length} step${tools.length === 1 ? "" : "s"}`;
  const names = new Set(tools.map((tool) => tool.toolName));
  if (names.size === 1 && tools[0] !== undefined) {
    const label = stepLabel(tools[0]);
    const verb = label.split(" ")[0] ?? tools[0].toolName;
    return `${verb} · ${steps}`;
  }
  return steps;
}

export function ActivityGroup({
  entries,
  liveNote,
}: {
  readonly entries: readonly ActivityEntry[];
  /** One-line running status while the pile is still being built. */
  readonly liveNote?: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const tools = entries
    .filter((entry): entry is Extract<ActivityEntry, { kind: "tool" }> =>
      entry.kind === "tool",
    )
    .map((entry) => entry.item);
  const failed = unresolvedFailedTools(tools).size;
  // Closed, the summary is the original one: every failedStep row
  // counts, superseded attempts included. Expanded, the badge counts
  // the unresolved set the red rows, toggle, and filter read.
  const badgeFailed = open
    ? failed
    : tools.filter((tool) => failedStep(tool)).length;
  const retried = retriedSuccessfullyTools(tools);
  const [failuresOnly, setFailuresOnly] = useFailuresOnly(failed);
  // Small piles never fold: two bars ARE the compact form. Short
  // groups stay exactly as they were — original row props, so a
  // failed-then-successful pair still reads as it did before the
  // toggle existed (no neutral muting, no added status text).
  if (tools.length <= 2) {
    return (
      <div className="ag-steps">
        {tools.map((item) => (
          <StepRow key={item.id} item={item} />
        ))}
      </div>
    );
  }
  return (
    <div className="ag-steps">
      {/* Header row: the fold trigger, then — expanded, beside the
          failure count — the Failures only toggle as its sibling,
          outside the trigger. */}
      <div className="ag-fold-header">
        <button
          type="button"
          className="ag-fold-head"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Chevron open={open} />
          <span className="ag-fold-label">{groupSummary(tools)}</span>
          {badgeFailed > 0 && (
            <span className="ag-fold-fails">
              {badgeFailed} failed
            </span>
          )}
        </button>
        {open && failuresToggleVisible(tools.length, failed) && (
          <FailuresOnlyToggle failuresOnly={failuresOnly} onChange={setFailuresOnly} />
        )}
      </div>
      {open &&
        visibleActivityEntries(entries, failuresOnly).map((entry) =>
          entry.kind === "tool" ? (
            <StepRow key={entry.item.id} item={entry.item} retriedSuccessfully={retried.has(entry.item)} />
          ) : (
            <div className="ag-note" key={entry.id}>
              {entry.text}
            </div>
          ),
        )}
      {/* Keyed by its text: each new status line fades in over the old
          one instead of stacking, and it never wraps. */}
      {!open && liveNote !== undefined && (
        <div className="ag-live-note" key={liveNote}>
          {liveNote}
        </div>
      )}
    </div>
  );
}
