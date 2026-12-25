/**
 * The swarm, as agents: core's fan-out is `spawn_agent` (required message
 * and task_name, with optional overrides) plus `wait_agent`, whose output
 * names the agents that finished. Both get their own surfaces instead of
 * generic tool bars — a live card on the input while the swarm works, and
 * a stacked agents tab printed in the transcript as the record. Agents
 * launch in parallel, so they stack.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ToolItem } from "../sessionProjection.js";

const AGENT_SPAWN = /^spawn_agent$/i;
const AGENT_WAIT = /^wait_agent$/i;

export function agentProviderModel(item: Pick<ToolItem, "input" | "agent">): { provider?: string; model?: string } {
  const input = (item.input ?? {}) as Record<string, unknown>;
  const inputModel = typeof input.model === "string" ? input.model : undefined;
  const slash = inputModel?.indexOf("/") ?? -1;
  // An explicit provider makes the model a native ID. Those IDs may contain
  // slashes, notably OpenRouter's publisher/model names.
  const qualified = inputModel !== undefined && slash > 0 && typeof input.provider !== "string"
    ? [inputModel.slice(0, slash), inputModel.slice(slash + 1)] : undefined;
  return {
    ...(item.agent?.provider !== undefined ? { provider: item.agent.provider } :
      typeof input.provider === "string" ? { provider: input.provider } :
      qualified !== undefined ? { provider: qualified[0] } : {}),
    ...(item.agent?.model !== undefined ? { model: item.agent.model } :
      inputModel !== undefined ? { model: qualified?.[1] ?? inputModel } : {}),
  };
}

/** Core's spawn result uses these codes when no child was created. */
export function crossProviderSpawnOutcome(item: Pick<ToolItem, "toolName" | "output" | "agent">): string | null {
  if (!AGENT_SPAWN.test(item.toolName)) return null;
  if (item.agent?.consentOutcome === "consent_denied") return "Sub-agent declined by the user.";
  if (item.agent?.consentOutcome === "consent_unavailable") return "Sub-agent could not be asked for consent.";
  if (item.output === undefined) return null;
  let code: unknown;
  try { code = (JSON.parse(item.output) as { code?: unknown }).code; } catch {
    code = /\bconsent_denied\b/.test(item.output) ? "consent_denied" :
      /\bconsent_unavailable\b/.test(item.output) ? "consent_unavailable" : undefined;
  }
  if (code === "consent_denied") return "Sub-agent declined by the user.";
  if (code === "consent_unavailable") return "Sub-agent could not be asked for consent.";
  return null;
}

/** Both halves of the swarm machinery: they never render as plain bars. */
export function isAgentTool(toolName: string): boolean {
  return AGENT_SPAWN.test(toolName) || AGENT_WAIT.test(toolName);
}

export interface AgentLane {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly task: string;
  readonly state: "running" | "done";
  readonly failed?: boolean;
  readonly terminalReason?: string;
  readonly toolUses?: number;
  readonly tokens?: number;
  readonly output?: string;
  readonly provider?: string;
  readonly model?: string;
  /** Event-sourced clock from the agent's status telemetry. */
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

/**
 * Lanes from one run of agent tool calls: every spawn opens a lane, and
 * a completed wait closes the lanes its output names. A lane no wait has
 * named stays "running" until the turn itself is over.
 */
export function agentLanesFrom(
  items: readonly ToolItem[],
  turnOver: boolean,
): readonly AgentLane[] {
  interface Draft {
    id: string;
    name: string;
    kind: string;
    task: string;
    done: boolean;
    failed?: boolean;
    terminalReason?: string;
    threadId?: string;
    toolUses?: number;
    tokens?: number;
    output?: string;
    provider?: string;
    model?: string;
    startedAt?: number;
    finishedAt?: number;
  }
  const drafts: Draft[] = [];
  for (const item of items) {
    const input = (item.input ?? {}) as Record<string, unknown>;
    if (AGENT_SPAWN.test(item.toolName)) {
      const name =
        [input.task_name, input.name].find(
          (value): value is string =>
            typeof value === "string" && value.length > 0,
        ) ?? `agent ${drafts.length + 1}`;
      const kind =
        typeof input.agent_type === "string" && input.agent_type.length > 0
          ? input.agent_type
          : "agent";
      const task =
        typeof input.message === "string"
          ? input.message.replace(/\s+/g, " ").trim()
          : "";
      const telemetry = item.agent;
      const selection = agentProviderModel(item);
      const consentOutcome = crossProviderSpawnOutcome(item);
      // "idle"/"killed"/"stopped" are how v2 children report the end of
      // their thread; without them a lane whose wait timed out (the wait
      // output names nobody) stayed "running" forever.
      const settled =
        telemetry?.status !== undefined &&
        /^(completed|errored|cancelled|failed|closed|idle|killed|stopped|done)$/i.test(
          telemetry.status,
        );
      const laneName = name.replace(/[-\s]+/g, "_");
      // A spawn the runtime refused is retried under the same name. Keeping
      // both left a ghost row with no tool uses and no tokens beside the
      // real one — the attempt is not a teammate, the agent is.
      const existing = drafts.findIndex((draft) => draft.name === laneName);
      if (existing >= 0) drafts.splice(existing, 1);
      const toolFailed = item.isError === true;
      const telemetryFailed =
        telemetry?.status !== undefined &&
        /^(errored|failed)$/i.test(telemetry.status);
      drafts.push({
        id: item.id,
        name: laneName,
        kind,
        ...selection,
        ...(telemetry?.threadId !== undefined ? { threadId: telemetry.threadId } : {}),
        ...(telemetry?.terminalReason !== undefined ? { terminalReason: telemetry.terminalReason } : {}),
        task,
        // A rejected spawn has no child lifecycle to wait for. Mark it
        // settled from the tool result itself, including before turn end.
        done: toolFailed || settled,
        ...(toolFailed || telemetryFailed ? { failed: true } : {}),
        ...(telemetry?.toolUses !== undefined
          ? { toolUses: telemetry.toolUses }
          : {}),
        ...(telemetry?.tokens !== undefined ? { tokens: telemetry.tokens } : {}),
        ...(telemetry?.startedAt !== undefined
          ? { startedAt: telemetry.startedAt }
          : {}),
        ...(telemetry?.finishedAt !== undefined
          ? { finishedAt: telemetry.finishedAt }
          : {}),
        ...(consentOutcome !== null ? { output: consentOutcome } :
          telemetry?.result !== undefined ? { output: telemetry.result } :
          toolFailed && item.output !== undefined ? { output: item.output } : {}),
      });
      continue;
    }
    if (AGENT_WAIT.test(item.toolName) && item.state === "done") {
      for (const result of waitAgentResults(item.output ?? "")) {
        const draft = drafts.find((entry) => result.threadId !== undefined && entry.threadId !== undefined
          ? entry.threadId === result.threadId : entry.name === result.name);
        if (draft === undefined) continue;
        draft.done = true;
        if (result.failed) draft.failed = true;
        if (result.terminalReason !== undefined) draft.terminalReason = result.terminalReason;
        if (result.provider !== undefined) draft.provider = result.provider;
        if (result.model !== undefined) draft.model = result.model;
        // A terminal status often arrives before wait_agent drains the result.
        if (result.output !== undefined) draft.output = result.output;
      }
    }
  }
  const shared = sharedOpeningSentence(drafts.map((draft) => draft.task));
  return drafts.map((draft) => ({
    id: draft.id,
    name: draft.name,
    kind: draft.kind,
    task: shortTask(draft.task, shared),
    state: draft.done || turnOver ? "done" : "running",
    ...(draft.failed === true ? { failed: true } : {}),
    ...(draft.terminalReason !== undefined ? { terminalReason: draft.terminalReason } : {}),
    ...(draft.toolUses !== undefined ? { toolUses: draft.toolUses } : {}),
    ...(draft.tokens !== undefined ? { tokens: draft.tokens } : {}),
    ...(draft.output !== undefined ? { output: draft.output } : {}),
    ...(draft.provider !== undefined ? { provider: draft.provider } : {}),
    ...(draft.model !== undefined ? { model: draft.model } : {}),
    ...(draft.startedAt !== undefined ? { startedAt: draft.startedAt } : {}),
    ...(draft.finishedAt !== undefined ? { finishedAt: draft.finishedAt } : {}),
  }));
}

/** Core's wait tool drains framed mailbox receipts, including non-final messages. */
function waitAgentResults(output: string): readonly {
  name: string; threadId?: string; failed: boolean; terminalReason?: string; output?: string;
  provider?: string; model?: string;
}[] {
  const object = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  let texts: string[] = [];
  try {
    const value: unknown = JSON.parse(output);
    if (!object(value) || value.timed_out === true || !Array.isArray(value.updates)) return [];
    texts = value.updates.flatMap((update) => object(update) && typeof update.content === "string" ? [update.content] : []);
  } catch { return []; }
  return texts.flatMap((text) => [...text.matchAll(/<subagent_notification>\s*([\s\S]*?)\s*<\/subagent_notification>/g)].flatMap((match) => {
    let value: unknown;
    try { value = JSON.parse(match[1]!); } catch { return []; }
    if (!object(value) || typeof value.agent_path !== "string") return [];
    const receipt = object(value.receipt) ? value.receipt : undefined;
    const status = object(value.status) ? value.status : undefined;
    const terminal = object(receipt?.terminal) ? receipt.terminal : object(status?.terminal) ? status.terminal : undefined;
    const outcome = receipt?.outcome;
    const completed = outcome === "completed" || status !== undefined && "completed" in status;
    const failed = outcome === "errored" || outcome === "interrupted" || outcome === "nack" || status !== undefined && "errored" in status;
    if (!completed && !failed) return [];
    const result = [terminal?.completedWork, receipt?.message, status?.completed, receipt?.reason, status?.errored]
      .find((entry): entry is string => typeof entry === "string" && entry.length > 0);
    const reference = object(value.durable_outcome_ref) ? value.durable_outcome_ref :
      object(value.durable_admission_ref) ? value.durable_admission_ref : undefined;
    return [{
      name: value.agent_path.split("/").at(-1)!, failed,
      ...(typeof reference?.agent_id === "string" ? { threadId: reference.agent_id } : {}),
      ...(typeof terminal?.reason === "string" ? { terminalReason: terminal.reason } : {}),
      ...(typeof terminal?.provider === "string" ? { provider: terminal.provider } : {}),
      ...(typeof terminal?.model === "string" ? { model: terminal.model } : {}),
      ...(result !== undefined ? { output: result.length > 4000 ? `${result.slice(0, 4000)}…` : result } : {}),
    }];
  }));
}

/**
 * The sentence every agent's brief opens with, when they share one.
 *
 * A swarm is briefed from one template, so each lane began with the same
 * "Read-only reconnaissance in plan mode." — repeated down the column and
 * pushing the part that actually differed off the end of the line.
 */
function sharedOpeningSentence(tasks: readonly string[]): string | undefined {
  const openings = tasks
    .map((task) => /^[^.]*\./.exec(task)?.[0])
    .filter((opening): opening is string => opening !== undefined);
  if (openings.length < 2) return undefined;
  const first = openings[0];
  return openings.every((opening) => opening === first) ? first : undefined;
}

/**
 * What this agent is doing, short enough to sit on one line.
 *
 * No ellipsis: a clipped sentence tells the reader there was more and then
 * refuses to show it. Cutting at a word gives a shorter phrase that is
 * whole. Lower case because it is a fragment beside a name, not a
 * sentence of its own.
 */
const TASK_CHARS = 58;

function shortTask(task: string, shared: string | undefined): string {
  let text = task;
  if (shared !== undefined && text.startsWith(shared)) {
    text = text.slice(shared.length).trim();
  }
  const firstSentence = /^[^.]*/.exec(text)?.[0]?.trim() ?? text;
  if (firstSentence.length > 0) text = firstSentence;
  if (text.length > TASK_CHARS) {
    const cut = text.slice(0, TASK_CHARS);
    const lastSpace = cut.lastIndexOf(" ");
    text = (lastSpace > TASK_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
  }
  // Only the first letter, so an acronym or a filename keeps its shape.
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * The same dot throughout: amber while the agent works, green once it is
 * done, red if it failed. Swapping in a tick or a cross changed the glyph
 * under the reader's eye and lost the one thing the column was for —
 * telling six lanes apart at a glance by colour, not by shape.
 */
function LaneDot({
  running,
  failed,
}: {
  readonly running: boolean;
  readonly failed: boolean;
}): ReactNode {
  return (
    <svg
      className={`swarm-dot ${running ? "running" : failed ? "failed" : "done"}`}
      viewBox="0 0 16 16"
      width="11"
      height="11"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="4.4" fill="currentColor" />
    </svg>
  );
}

/**
 * A number that GLIDES to its target instead of jumping: telemetry lands
 * once a second, and a 15.9k → 17.4k hop reads better counted up than
 * teleported. Cubic ease-out over ~700ms.
 */
function useAnimatedNumber(target: number): number {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  useEffect(() => {
    const from = shownRef.current;
    if (from === target) return;
    const start = performance.now();
    const duration = 700;
    let raf = 0;
    const tick = (now: number): void => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const value = from + (target - from) * eased;
      shownRef.current = value;
      setShown(value);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return shown;
}

function formatTokens(value: number): string {
  return value >= 1000
    ? `${(value / 1000).toFixed(1)}k tokens`
    : `${Math.round(value)} tokens`;
}

/** Core's phrasing ("3 tool uses · 12.4k tokens"), with gliding values. */
function LaneStats({ lane }: { readonly lane: AgentLane }): ReactNode {
  const tools = Math.round(useAnimatedNumber(lane.toolUses ?? 0));
  const tokens = useAnimatedNumber(lane.tokens ?? 0);
  const parts: string[] = [];
  if (lane.toolUses !== undefined) {
    parts.push(tools === 1 ? "1 tool use" : `${tools} tool uses`);
  }
  if (lane.tokens !== undefined) parts.push(formatTokens(tokens));
  if (parts.length === 0) return null;
  return <span className="swarm-lane-stats">{parts.join(" · ")}</span>;
}

export type AgentStackFilter = "all" | "running" | "failed";

export interface AgentStackCounts {
  readonly all: number;
  readonly running: number;
  readonly failed: number;
}

export function shouldShowAgentStackFilters(lanes: readonly AgentLane[]): boolean {
  return lanes.length >= 3;
}

export function agentStackCounts(lanes: readonly AgentLane[]): AgentStackCounts {
  let running = 0;
  let failed = 0;
  for (const lane of lanes) {
    if (lane.state === "running") running += 1;
    if (lane.failed === true) failed += 1;
  }
  return { all: lanes.length, running, failed };
}

export function filterAgentLanes(
  lanes: readonly AgentLane[],
  filter: AgentStackFilter,
): readonly AgentLane[] {
  if (filter === "all") return lanes;
  if (filter === "running") return lanes.filter((lane) => lane.state === "running");
  return lanes.filter((lane) => lane.failed === true);
}

function Lane({ lane }: { readonly lane: AgentLane }): ReactNode {
  const [open, setOpen] = useState(false);
  const expandable = lane.output !== undefined && lane.output.length > 0;
  return (
    <div className={`swarm-lane ${lane.state}${lane.failed === true ? " err" : ""}`}>
      <button
        className="swarm-lane-head"
        onClick={() => expandable && setOpen((value) => !value)}
      >
        <LaneDot
          running={lane.state === "running"}
          failed={lane.failed === true}
        />
        <span className="swarm-lane-name">{lane.name}</span>
        <span className="swarm-lane-kind">{lane.kind}</span>
        {lane.provider !== undefined && lane.model !== undefined && <span className="swarm-lane-kind">{lane.provider} · {lane.model.replace(/-/g, " ")}</span>}
        {lane.terminalReason === "step_limit" && <span className="swarm-lane-kind">partial: step limit</span>}
        <span className="swarm-lane-task">{lane.task}</span>
        <LaneStats lane={lane} />
      </button>
      {open && lane.output !== undefined && (
        <pre className="swarm-lane-out">{lane.output}</pre>
      )}
    </div>
  );
}

/** The printed record in the transcript: the same lanes, stacked. */
export function AgentStack({
  items,
  turnOver,
  lanesOverride,
  initialFilter = "all",
}: {
  readonly items: readonly ToolItem[];
  readonly turnOver: boolean;
  readonly lanesOverride?: readonly AgentLane[];
  readonly initialFilter?: AgentStackFilter;
}): ReactNode {
  const [filter, setFilter] = useState<AgentStackFilter>(initialFilter);
  const lanes = lanesOverride ?? agentLanesFrom(items, turnOver);
  if (lanes.length === 0) return null;

  const showFilters = shouldShowAgentStackFilters(lanes);
  const activeFilter: AgentStackFilter = showFilters ? filter : "all";
  const counts = agentStackCounts(lanes);
  const visibleLanes = filterAgentLanes(lanes, activeFilter);

  return (
    <div className="agent-stack">
      {showFilters && (
        <div className="agent-stack-filters" role="group" aria-label="Filter agents">
          {(["all", "running", "failed"] as const).map((option) => {
            const label = option === "all" ? "All" : option === "running" ? "Running" : "Failed";
            const count = counts[option];
            const active = activeFilter === option;
            return (
              <button
                key={option}
                type="button"
                className={`agent-stack-filter${active ? " active" : ""}`}
                aria-pressed={active}
                onClick={() => setFilter(option)}
              >
                {label} ({count})
              </button>
            );
          })}
        </div>
      )}
      {visibleLanes.length > 0 ? (
        visibleLanes.map((lane) => (
          <Lane key={lane.id} lane={lane} />
        ))
      ) : (
        <div className="agent-stack-empty" role="status">
          <span>No {activeFilter === "running" ? "running" : "failed"} agents.</span>
          <button
            type="button"
            className="agent-stack-reset"
            onClick={() => setFilter("all")}
          >
            Show all ({counts.all})
          </button>
        </div>
      )}
    </div>
  );
}
