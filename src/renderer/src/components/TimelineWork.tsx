import { Markdown } from "./Markdown.js";
import { AskLine } from "./timeline/AskCard.js";
/**
 * Timeline basics (AGENC_DESKTOP_TIMELINE=1): a finished turn's work folded
 * under one "Worked for 1m 12s" line, and a running turn's tool calls grouped
 * into one line with the current step under it. Expanding either shows each
 * step in order; a step opens to the command or target and what came back.
 */

import { Collapse } from "../motion.js";
import { memo, useEffect, useState, type ReactNode } from "react";

import type { ToolItem } from "../sessionProjection.js";
import {
  stepSummary,
  workedLabel,
  type TimelineFold,
  type TimelineGroup,
  type TimelineStep,
} from "../timeline.js";
import type { ChangesPart, ChatTurn, ChildPart, MediaPart, PlanPart, ReasoningPart, StepPart } from "../turnModel.js";
import { ChildRow } from "./timeline/ChildCard.js";
import {
  Chevron,
  FailuresOnlyToggle,
  StepRow,
  failuresToggleVisible,
  retriedSuccessfullyTools,
  stepLabel,
  unresolvedFailedTools,
  useFailuresOnly,
} from "./ActivityGroup.js";
import { ChangesCard, type LoadFileDiff } from "./timeline/ChangesCard.js";
import { CommandOutput } from "./timeline/CommandOutput.js";
import { DisplayAttachment } from "./DisplayAttachment.js";
import { PictureStrip } from "./timeline/PictureStrip.js";
import { PlanCard } from "./timeline/PlanCard.js";
import { ReasoningPreview } from "./timeline/ReasoningPreview.js";
import { SignedOutLine, TurnEndNotice, type TurnCompactAction, type TurnLoginAction } from "./timeline/TurnEndNotice.js";
import { OUTSIDE_AUTH_REQUIRED } from "../../../shared/outsideAgents.js";
import { TurnUsageRow } from "./timeline/TurnUsageRow.js";
import { JobCard } from "./timeline/JobCard.js";

/** The calls of these steps, a sub-agent's own call included. */
function toolsOf(steps: readonly TimelineStep[]): readonly ToolItem[] {
  return steps.flatMap((step) => (step.kind === "tool" || (step.kind === "child" && step.item !== undefined) ? [step.item!] : []));
}

/** Keep the original error rows for groups of at most two tools. */
function timelineRetries(tools: readonly ToolItem[]): ReadonlySet<ToolItem> {
  return tools.length > 2 ? retriedSuccessfullyTools(tools) : new Set<ToolItem>();
}

/**
 * The steps an expanded fold or group shows. Failures-only keeps exactly
 * the unresolved failed steps (unresolvedFailedTools, a sub-agent's own
 * call included) in their original order and identity — the same set the
 * header badge counts and the toggle's eligibility reads, so the rows
 * shown and the "N failed" beside them always agree. All returns every
 * step untouched, notes and superseded attempts included, in original
 * order. Filtering only hides rows: it never reruns a tool.
 */
export function visibleTimelineSteps(
  steps: readonly TimelineStep[],
  failuresOnly: boolean,
): readonly TimelineStep[] {
  if (!failuresOnly) return steps;
  const unresolved = unresolvedFailedTools(toolsOf(steps));
  return steps.filter((step) => {
    const item =
      step.kind === "tool" || step.kind === "child" ? step.item : undefined;
    return item !== undefined && unresolved.has(item);
  });
}

/** Sub-agents the stream reported without a call of the parent's (Codex's): counted as agents the turn ran. */
function agentsWithoutCall(steps: readonly TimelineStep[]): number {
  return steps.filter((step) => step.kind === "child" && step.item === undefined).length;
}

type OpenChild = (part: ChildPart) => void;

type Format = (ms: number) => string;

/** A step's title for the turn model, in the step rows' own words. */
export const timelineStepTitle = (item: ToolItem): string => stepLabel(item, true);

/** A step's own time: tenths under a second, the chat's format above; none for 0. */
export function stepTime(ms: number | undefined, format?: Format): string | undefined {
  if (ms === undefined || ms <= 0 || format === undefined) return undefined;
  if (ms < 1000) return `${Math.max(0.1, Math.round(ms / 100) / 10).toFixed(1)}s`;
  return format(ms);
}

/**
 * A command step: the command, then its output in the terminal box (live
 * while it runs, capped). A running command opens by itself once its group
 * is opened.
 */
function CommandStepRow({ part, format, retriedSuccessfully = false }: { readonly part: StepPart; readonly format?: Format; readonly retriedSuccessfully?: boolean }): ReactNode {
  const [open, setOpen] = useState(part.state === "running");
  const time = stepTime(part.durationMs, format);
  return (
    <div className={`ag-step ${part.item.state}${part.state === "failed" && !retriedSuccessfully ? " err" : ""}${retriedSuccessfully ? " retried" : ""}`} data-step="command">
      <button className="ag-step-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="ag-step-label">{timelineStepTitle(part.item)}</span>
        {retriedSuccessfully && <span className="ag-step-status">Retried successfully</span>}
        {time !== undefined && <span className="ag-step-time">{time}</span>}
        <Chevron open={open} />
      </button>
      {open && (
        <div className="ag-step-detail">
          <CommandOutput part={part} />
        </div>
      )}
    </div>
  );
}

/**
 * A reopened edit step that only names its files: opened, it shows the
 * turn's change for them (`StepPart.change`): each file with what happened to
 * it, and its diff where this app kept one. Never "$ notes.txt".
 */
function EditChangeStepRow({ part, change, format, cwd, sessionId, retriedSuccessfully = false }: {
  readonly part: StepPart;
  readonly change: ChangesPart;
  readonly format?: Format | undefined;
  readonly cwd?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly retriedSuccessfully?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const time = stepTime(part.durationMs, format);
  const loadDiff = snapshotDiffLoader(sessionId, change);
  return (
    <div className={`ag-step ${part.item.state}${part.state === "failed" && !retriedSuccessfully ? " err" : ""}${retriedSuccessfully ? " retried" : ""}`} data-step="edit">
      <button className="ag-step-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="ag-step-label">{timelineStepTitle(part.item)}</span>
        {retriedSuccessfully && <span className="ag-step-status">Retried successfully</span>}
        {time !== undefined && <span className="ag-step-time">{time}</span>}
        <Chevron open={open} />
      </button>
      {open && (
        <div className="ag-step-detail">
          {/* The changes card's own box, so its file rows lay out and color as they do under the turn. */}
          <div className="tl-part tl-step-change">
            <ChangesCard part={change} embedded cwd={cwd} {...(loadDiff !== undefined ? { loadDiff } : {})} />
          </div>
        </div>
      )}
    </div>
  );
}

export function StepList({ steps, format, cwd, sessionId, onOpenChild, retriedSuccessfully }: {
  readonly cwd?: string | undefined;
  /** The chat whose kept diffs a reopened edit step reads. */
  readonly sessionId?: string | undefined;
  readonly steps: readonly TimelineStep[];
  readonly format?: Format;
  /** Opens a sub-agent's timeline. */
  readonly onOpenChild?: OpenChild | undefined;
  /**
   * Superseded attempts of the whole long group,
   * computed by the fold/group over its unfiltered steps so All and
   * failures-only agree. Without it the list reads its own steps.
   * Those rows render neutral with "Retried successfully"; red stays
   * for unresolved failures only.
   */
  readonly retriedSuccessfully?: ReadonlySet<ToolItem> | undefined;
}): ReactNode {
  const retried = retriedSuccessfully ?? timelineRetries(toolsOf(steps));
  return (
    <div className="tl-work-steps">
      {steps.map((step) => {
        if (step.kind === "ask") return <AskLine key={step.id} ask={step.ask} cwd={cwd} />;
        if (step.kind === "child") return <ChildRow key={step.id} part={step.part} onOpen={onOpenChild} />;
        if (step.kind === "tool") {
          const part = step.part;
          if (part !== undefined && part.kind === "command" && (part.output !== undefined || part.state === "running")) {
            return <CommandStepRow key={step.id} part={part} retriedSuccessfully={retried.has(step.item)} {...(format !== undefined ? { format } : {})} />;
          }
          if (part?.change !== undefined) {
            return <EditChangeStepRow key={step.id} part={part} change={part.change} format={format} cwd={cwd} sessionId={sessionId} retriedSuccessfully={retried.has(step.item)} />;
          }
          const time = stepTime(part?.durationMs, format);
          return <StepRow key={step.id} item={step.item} windowDiff retriedSuccessfully={retried.has(step.item)} {...(time !== undefined ? { time } : {})} />;
        }
        if (step.kind === "reasoning") return <ReasoningPreview key={step.id} part={step.part} />;
        return step.kind === "note" ? (
          <div className="tl-note" key={step.id}>
            <Markdown text={step.text} />
          </div>
        ) : (
          <div className="tl-status" key={step.id}>
            {step.text}
          </div>
        );
      })}
    </div>
  );
}

/** A changed file's diff from the turn's workspace snapshot, read when it is opened. */
export function snapshotDiffLoader(sessionId: string | undefined, part: ChangesPart): LoadFileDiff | undefined {
  if (sessionId === undefined || part.from !== "checkpoint" || part.diffAvailable !== true || part.turnId === undefined) return undefined;
  const api = typeof window === "undefined" ? undefined : (window as { agenc?: { turnFileDiff?: (s: string, t: string, p: string) => Promise<string | null> } }).agenc;
  const read = api?.turnFileDiff;
  if (read === undefined) return undefined;
  const turnId = part.turnId;
  return (path) => read(sessionId, turnId, path);
}

export interface TurnPicturePaths {
  local: string[];
  references: string[];
}

function TurnPictures({ turn, extra, cwd, onPicture, sessionId }: TurnCardsProps) {
  const parts = turn.parts.filter((part): part is MediaPart => part.type === "media" && part.origin !== "attached");
  const referenceKey = JSON.stringify(extra?.references ?? []);
  const [resolved, setResolved] = useState<{ cwd: string; key: string; paths: string[] } | null>(null);
  useEffect(() => {
    if (!cwd || referenceKey === "[]" || !window.agenc?.resolveMessagePaths) return;
    let active = true;
    void window.agenc.resolveMessagePaths(cwd, JSON.parse(referenceKey)).then(files => {
      if (active) setResolved({ cwd, key: referenceKey, paths: Object.values(files).filter(f => f.media).map(f => f.path) });
    }).catch(() => {});
    return () => { active = false; };
  }, [cwd, referenceKey, turn.running]);
  const verified = resolved && resolved.cwd === cwd && resolved.key === referenceKey ? resolved.paths : [];
  const paths = [...parts.flatMap(part => part.paths), ...(extra?.local ?? []), ...verified]
    .filter(path => /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(path));
  const artifacts = turn.span.flatMap(item => item.kind === "tool" && onPicture
    ? (item.displayAttachments ?? []).flatMap((attachment, i) => attachment.kind === "image" ? [
        <DisplayAttachment key={`${item.id}-${attachment.id}-${i}`} attachment={attachment} toolName={item.toolName}
          sessionId={sessionId} onOpenImage={onPicture} />] : []) : []);
  const opened = parts.some(part => part.origin === "opened");
  const made = parts.some(part => part.origin === "made") || verified.length > 0 || artifacts.length > 0;
  return <PictureStrip part={{ id: turn.id, paths, origin: opened ? "opened" : "made" }} mixed={opened && made}
    {...(onPicture ? { onOpen: onPicture } : {})}>{artifacts.length ? artifacts : null}</PictureStrip>;
}

interface TurnCardsProps {
  readonly turn: ChatTurn;
  readonly sessionId?: string | undefined;
  readonly onPicture?: (path: string, source?: HTMLElement) => void;
  readonly extra?: TurnPicturePaths | undefined;
  readonly cwd?: string | undefined;
  /** The child view draws its own usage line; under an answer only "ran on" stays. */
  readonly hideUsage?: boolean;
  readonly retry?: (() => void) | undefined;
  readonly onContinue?: (() => void) | undefined;
  readonly login?: TurnLoginAction | undefined;
  readonly changeModel?: (() => void) | undefined;
  /** Compact, then Retry: a Core turn that failed because the conversation no longer fits. */
  readonly compact?: TurnCompactAction | undefined;
  readonly model?: string | undefined;
  /** The chat's newest turn ended with nothing the person can read: its end line offers Retry. */
  readonly unanswered?: boolean | undefined;
}

export const TurnCards = memo(function TurnCards(props: TurnCardsProps): ReactNode {
  const { turn, sessionId, hideUsage } = props;
  const plans = turn.parts.filter((part): part is PlanPart => part.type === "plan");
  const changes = turn.parts.filter((part): part is ChangesPart => part.type === "changes");
  return (
    <div className="tl-turn-cards" data-timeline="turn-cards">
      {/* The agent's own sub-agents are rows of its work (StepList), not cards here. */}
      {plans.map((part) => (
        <PlanCard key={part.id} part={part} defaultOpen={turn.running && part.origin === "plan"} />
      ))}
      {changes.map((part) => {
        const loadDiff = snapshotDiffLoader(sessionId, part);
        return <ChangesCard key={part.id} part={part} turn={turn} cwd={props.cwd} {...(loadDiff !== undefined ? { loadDiff } : {})} />;
      })}
      <TurnPictures {...props} />
      {/* Work handed to other agents: the top of each job's tree; jobs it handed on are drawn inside it. */}
      {(turn.jobs ?? []).filter((job) => job.parentJobId === null || !turn.jobs!.some((other) => other.id === job.parentJobId)).map((job) => (
        <JobCard key={job.id} job={job} />
      ))}
      {turn.source === "outside" && turn.end?.state === "failed" && turn.end.code === OUTSIDE_AUTH_REQUIRED
        ? <SignedOutLine turnId={turn.id} message={turn.end.message} action={turn.end.canSignIn ? props.login : undefined} retry={props.retry} />
        : turn.end !== undefined && (turn.end.state !== "done" || props.unanswered === true) && <TurnEndNotice end={turn.end} onContinue={props.onContinue} retry={props.retry} changeModel={props.changeModel} compact={props.compact} model={turn.result?.timeline?.recovery?.model ?? turn.providerWait?.model ?? props.model} paused={turn.providerWait?.capped || turn.result?.timeline?.recovery?.kind === "paused"} unanswered={props.unanswered} />}
      {turn.end !== undefined && (hideUsage !== true
        ? <TurnUsageRow usage={turn.usage} ranOn={turn.ranOn} />
        // Under an answer the chat look shows no usage (product decision, 2026-11-18), but a turn that ran on
        // another model than the one picked still says so where it ends.
        : (turn.ranOn?.length ?? 0) > 0 && <TurnUsageRow usage={{ mark: "missing" }} ranOn={turn.ranOn} />)}
    </div>
  );
});

/** Thinking that no fold or group holds (a turn with no tool calls). */
export function ReasoningRows({ parts }: { readonly parts: readonly ReasoningPart[] }): ReactNode {
  return (
    <div className="tl-reasoning-rows" data-timeline="reasoning">
      {parts.map((part) => (
        <ReasoningPreview key={part.id} part={part} />
      ))}
    </div>
  );
}

/** The badge count: unresolved failures only, the set the toggle and filter read too. */
function failedCount(tools: readonly ToolItem[]): number {
  return unresolvedFailedTools(tools).size;
}

export const WorkFold = memo(function WorkFold({
  cwd,
  sessionId,
  fold,
  formatDuration,
  verbOf,
  onOpenChild,
}: {
  readonly cwd?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly fold: TimelineFold;
  readonly formatDuration: (ms: number) => string;
  readonly verbOf: (toolName: string) => string;
  readonly onOpenChild?: OpenChild | undefined;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const tools = toolsOf(fold.steps);
  const failed = failedCount(tools);
  const [failuresOnly, setFailuresOnly] = useFailuresOnly(failed);
  const summary = stepSummary(tools, verbOf, agentsWithoutCall(fold.steps));
  return (
    <div className={`tl-fold${open ? " open" : ""}`} data-timeline="fold">
      {/* Header row: the fold trigger, then — expanded, beside the
          failure count — the Failures only toggle as its sibling,
          outside the trigger. */}
      <div className="tl-work-header">
        <button
          type="button"
          className="tl-work-head"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="tl-work-head-label">{workedLabel(fold.durationMs, formatDuration)}</span>
          {summary.length > 0 && <span className="tl-work-head-summary">{summary}</span>}
          {failed > 0 && <span className="tl-work-head-fails">{failed} failed</span>}
          <Chevron open={open} />
        </button>
        {open && failuresToggleVisible(tools.length, failed) && (
          <FailuresOnlyToggle failuresOnly={failuresOnly} onChange={setFailuresOnly} />
        )}
      </div>
      <Collapse open={open}>
        <StepList cwd={cwd} sessionId={sessionId} steps={visibleTimelineSteps(fold.steps, failuresOnly)} format={formatDuration} onOpenChild={onOpenChild} retriedSuccessfully={timelineRetries(tools)} />
      </Collapse>
    </div>
  );
});

/**
 * A running turn's latest work, said on the ticker's own row (product decision, 2026-11-18, "one row"):
 * "✦ thinking · Searched 1 time › · 21s". It shows once a step has finished; its chevron opens
 * the steps under the row. Null until then, and the group then stays where it is.
 */
export function liveWorkSummary(group: TimelineGroup, verbOf: (toolName: string) => string): { readonly head: string; readonly failed: number } | null {
  const tools = toolsOf(group.steps);
  const running = [...tools].reverse().find((tool) => tool.state === "running");
  const head = stepSummary(tools.filter((tool) => tool !== running), verbOf, agentsWithoutCall(group.steps));
  return head.length > 0 ? { head, failed: failedCount(tools) } : null;
}

export function LiveWorkButton({ summary, open, onToggle }: {
  readonly summary: { readonly head: string; readonly failed: number };
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    <button type="button" className="tl-work-head tl-live-work" aria-expanded={open} onClick={onToggle}>
      <span className="tl-work-head-label">{summary.head}</span>
      {summary.failed > 0 && <span className="tl-work-head-fails">{summary.failed} failed</span>}
      <Chevron open={open} />
    </button>
  );
}

export function WorkGroup({
  cwd,
  sessionId,
  group,
  verbOf,
  formatDuration,
  onOpenChild,
}: {
  readonly cwd?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly group: TimelineGroup;
  readonly verbOf: (toolName: string) => string;
  readonly formatDuration?: Format;
  readonly onOpenChild?: OpenChild | undefined;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const tools = toolsOf(group.steps);
  const running = group.live
    ? [...tools].reverse().find((tool) => tool.state === "running")
    : undefined;
  const finished = tools.filter((tool) => tool !== running);
  const summary = stepSummary(finished, verbOf, agentsWithoutCall(group.steps));
  const failed = failedCount(tools);
  const [failuresOnly, setFailuresOnly] = useFailuresOnly(failed);
  const live = running !== undefined ? timelineStepTitle(running) : undefined;
  // A live line that only says the step's verb ("Working") is what the turn's ticker already says right
  // under it (product decision, 2026-11-18: "2 times working"), so it is left out; a specific one ("Running npm test") stays.
  const liveSays = running !== undefined && live !== undefined && live.toLowerCase() !== verbOf(running.toolName).toLowerCase() ? live : undefined;
  // Before the first step has finished, the live line is the whole group.
  const head = summary.length > 0 ? summary : live ?? "";
  return (
    <div
      className={`tl-group${open ? " open" : ""}${group.live ? " live" : ""}`}
      data-timeline="group"
    >
      {/* Header row: the fold trigger, then — expanded, beside the
          failure count — the Failures only toggle as its sibling,
          outside the trigger. */}
      <div className="tl-work-header">
        <button
          type="button"
          className="tl-work-head"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="tl-work-head-label">{head}</span>
          {failed > 0 && <span className="tl-work-head-fails">{failed} failed</span>}
          <Chevron open={open} />
        </button>
        {open && failuresToggleVisible(tools.length, failed) && (
          <FailuresOnlyToggle failuresOnly={failuresOnly} onChange={setFailuresOnly} />
        )}
      </div>
      <Collapse open={open}>
        <StepList cwd={cwd} sessionId={sessionId} steps={visibleTimelineSteps(group.steps, failuresOnly)} onOpenChild={onOpenChild} retriedSuccessfully={timelineRetries(tools)} {...(formatDuration !== undefined ? { format: formatDuration } : {})} />
      </Collapse>
      {/* Keyed by its text: each new step fades in over the last one. */}
      {!open && running !== undefined && liveSays !== undefined && summary.length > 0 && (
        <div className="tl-live" key={running.id}>
          {liveSays}
        </div>
      )}
    </div>
  );
}
