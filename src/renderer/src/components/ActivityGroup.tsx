/**
 * The build process, shown the way Claude Code shows it: consecutive tool
 * calls stack as one bordered pile of bars — one bar per step, no prose
 * above them. Each bar expands to the exact command it ran and what it
 * returned. A finished pile stays printed in the chat as the record of
 * that part; the agent's narration flows around it as normal messages.
 */

import { marketStepLabel, marketToolOf } from "../marketStepWords.js";
import { failedStep } from "../marketExpectedNo.js";
import { useState, type ReactNode } from "react";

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
}: {
  readonly item: ToolItem;
  /** The Changes card identifies the source call by its position and the tool's own name. */
  readonly call?: { readonly label: string; readonly tool: string };
  /** Timeline: how long Core says the call took, already formatted. */
  readonly time?: string;
  readonly windowDiff?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  // The chat look: an edit step that only names its files has no command to show (not "$ notes.txt").
  const command = windowDiff && editNamesOnly(item) ? null : stepCommand(item);
  const output = item.output;
  const patch = patchOf(item, call?.tool);
  const expandable = call !== undefined || command !== null || output !== undefined || patch !== null;
  return (
    <div className={`ag-step ${item.state}${failedStep(item) ? " err" : ""}`}>
      <button
        className="ag-step-head"
        aria-expanded={call !== undefined ? open : undefined}
        onClick={() => expandable && setOpen((value) => !value)}
      >
        <span className="ag-step-label">{call?.label ?? stepLabel(item, windowDiff)}</span>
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
  // Small piles never fold: two bars ARE the compact form.
  if (tools.length <= 2) {
    return (
      <div className="ag-steps">
        {tools.map((item) => (
          <StepRow key={item.id} item={item} />
        ))}
      </div>
    );
  }
  const failed = tools.filter((tool) => failedStep(tool)).length;
  return (
    <div className="ag-steps">
      <button className="ag-fold-head" onClick={() => setOpen((value) => !value)}>
        <Chevron open={open} />
        <span className="ag-fold-label">{groupSummary(tools)}</span>
        {failed > 0 && (
          <span className="ag-fold-fails">
            {failed} failed
          </span>
        )}
      </button>
      {open &&
        entries.map((entry) =>
          entry.kind === "tool" ? (
            <StepRow key={entry.item.id} item={entry.item} />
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
