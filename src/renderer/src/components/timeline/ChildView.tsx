/**
 * A sub-agent's whole timeline, beside its parent's chat (pw-lineage): the
 * prompt it was given, then its own words and steps in order (its own
 * sub-agents among the steps), then its cards (plan, changes, pictures) and
 * what it used. The same
 * turn model and the same rows and cards as a chat's turn. A child whose
 * agent does not send its steps (Core's spawned agents) shows what was
 * reported: its prompt, state and result.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { outsideTurnView } from "../../outsideTurns.js";
import type { ToolItem } from "../../sessionProjection.js";
import type { ChatTurn, ChildPart } from "../../turnModel.js";
import { Markdown } from "../Markdown.js";
import { StepList, TurnCards, timelineStepTitle } from "../TimelineWork.js";
import { placeChildren, type TimelineStep } from "../../timeline.js";
import { AgentMark, agentName, childStateLabel, usageLine } from "./ChildCard.js";
import { childSessionAction, closeChild, findChild, openChild, publishChatTurns, useOpenChild } from "../../childView.js";
import "./children.css";

const titleOf = (item: ToolItem): string => timelineStepTitle(item);

/** The child's own turn in the renderer's turn model, or null when its agent sent no steps. */
export function childTurnOf(part: ChildPart): ChatTurn | null {
  if (part.turn === undefined) return null;
  const live = part.state === "running" || part.state === "waiting";
  const view = outsideTurnView([part.turn], live, titleOf);
  return view.turns[0] ?? null;
}

type Block =
  | { readonly kind: "prompt"; readonly id: string; readonly text: string }
  | { readonly kind: "message"; readonly id: string; readonly text: string; readonly live: boolean }
  | { readonly kind: "steps"; readonly id: string; readonly steps: readonly TimelineStep[] };

/**
 * The child's timeline in order: runs of steps between its messages. Its own
 * sub-agents are rows in place of the calls that started them.
 */
export function childBlocks(part: ChildPart, turn: ChatTurn | null): readonly Block[] {
  const blocks: Block[] = [];
  let steps: TimelineStep[] = [];
  const close = () => {
    if (steps.length > 0) blocks.push({ kind: "steps", id: `steps-${steps[0]!.id}`, steps });
    steps = [];
  };
  if (turn === null) {
    if (part.prompt !== undefined) blocks.push({ kind: "prompt", id: `${part.id}:prompt`, text: part.prompt });
    return blocks;
  }
  for (const entry of turn.parts) {
    if (entry.type === "message") {
      close();
      if (entry.role === "user") blocks.push({ kind: "prompt", id: entry.id, text: entry.text });
      else blocks.push({ kind: "message", id: entry.id, text: entry.text, live: !entry.final });
    } else if (entry.type === "step") {
      steps.push({ kind: "tool", id: entry.id, item: entry.item, part: entry });
    } else if (entry.type === "reasoning") {
      steps.push({ kind: "reasoning", id: entry.id, part: entry });
    } else if (entry.type === "notice") {
      steps.push({ kind: "status", id: entry.id, text: entry.text });
    }
  }
  close();
  let children: readonly ChildPart[] = turn.parts.filter((entry): entry is ChildPart => entry.type === "child");
  blocks.forEach((block, index) => {
    if (block.kind !== "steps" || children.length === 0) return;
    const placed = placeChildren(block.steps, children);
    blocks[index] = { ...block, steps: placed.steps };
    children = placed.left;
  });
  if (children.length > 0) blocks.push({ kind: "steps", id: `steps-${children[0]!.id}`, steps: children.map((child): TimelineStep => ({ kind: "child", id: child.id, part: child })) });
  if (!blocks.some((block) => block.kind === "prompt") && part.prompt !== undefined) {
    blocks.unshift({ kind: "prompt", id: `${part.id}:prompt`, text: part.prompt });
  }
  return blocks;
}

/** Copies the task string alone. The button stays mounted (and focused) while feedback resets for a new child or task. */
function CopyTask({ childId, task }: { readonly childId: string; readonly task: string }): ReactNode {
  const [state, setState] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  const shown = useRef(0);
  useLayoutEffect(() => {
    setState("idle");
    return () => { shown.current += 1; };
  }, [childId, task]);
  const copy = async () => {
    if (state === "copying") return;
    setState("copying");
    const started = shown.current;
    let result: "copied" | "failed" = "copied";
    try {
      if (window.agenc?.clipboardWrite) await window.agenc.clipboardWrite(task);
      else await navigator.clipboard.writeText(task);
    } catch {
      result = "failed";
    }
    if (shown.current === started) setState(result);
  };
  return (
    <div className="tl-child-copy">
      <span className="tl-muted" role="status">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : ""}</span>
      <button type="button" className="tl-child-open" aria-disabled={state === "copying"} onClick={() => void copy()}>Copy task</button>
    </div>
  );
}

export function ChildView({
  part,
  onClose,
  onOpenChild,
  formatDuration,
}: {
  readonly part: ChildPart;
  readonly onClose: () => void;
  readonly onOpenChild?: (part: ChildPart) => void;
  readonly formatDuration?: (ms: number) => string;
}): ReactNode {
  useEffect(() => {
    const opener = document.activeElement;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], [aria-modal=true]")) return;
      event.preventDefault();
      onClose();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  const turn = useMemo(() => childTurnOf(part), [part]);
  const blocks = useMemo(() => childBlocks(part, turn), [part, turn]);
  const usage = usageLine(part.usage);
  const live = (part.state === "running" || part.state === "waiting") && part.stale !== true;
  const answered = turn?.parts.some((entry) => entry.type === "message" && entry.role === "agent") === true;
  const openSession = childSessionAction(part.sessionId);
  return (
    <aside className="tl-child-view" aria-label={`Sub-agent: ${part.task}`} data-timeline="child-view">
      <header className="tl-child-view-head">
        <button type="button" className="tl-child-view-back" aria-label="Back to the chat" onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="m10 3-5 5 5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <AgentMark kind={part.agent.kind} />
        <div className="tl-child-view-title">
          <strong title={part.task}>{part.task}</strong>
          <span className="tl-muted">
            {[agentName(part.agent.kind), part.agent.name ?? part.agent.role, part.agent.model].filter((value): value is string => value !== undefined).join(" · ")}
          </span>
        </div>
        <CopyTask childId={part.id} task={part.task} />
        <span className={`tl-child-chip tl-child-state ${part.stale === true ? "stale" : part.state}`}>{childStateLabel(part)}</span>
        {openSession !== null && <button type="button" className="tl-child-open" onClick={openSession}>Open chat</button>}
      </header>
      <div className="tl-child-view-body">
        {blocks.map((block) => {
          if (block.kind === "prompt") {
            return <div key={block.id} className="tl-child-prompt">{block.text}</div>;
          }
          if (block.kind === "message") {
            return <div key={block.id} className="tl-child-message"><Markdown text={block.text} live={block.live} /></div>;
          }
          return <StepList key={block.id} steps={block.steps} onOpenChild={onOpenChild} {...(formatDuration !== undefined ? { format: formatDuration } : {})} />;
        })}
        {live && part.step !== undefined && <div className="tl-child-step" aria-live="polite">{part.step}</div>}
        {!live && part.result !== undefined && !answered && (
          <div className="tl-child-message"><Markdown text={part.result} live={false} /></div>
        )}
        {turn !== null && <TurnCards turn={turn} hideUsage />}
        <div className="tl-usage tl-child-view-usage">
          <span>{usage.text}</span>
          {part.toolUses !== undefined && <span>{part.toolUses === 1 ? "1 tool use" : `${part.toolUses.toLocaleString("en-US")} tool uses`}</span>}
          <span className="tl-usage-mark">{usage.mark}</span>
        </div>
      </div>
    </aside>
  );
}

/** The chat's open child view, if one of its turns holds the child the person opened. */
export function OpenChildView({
  turns,
  sessionId,
  formatDuration,
}: {
  readonly turns: readonly ChatTurn[];
  readonly sessionId: string | undefined;
  readonly formatDuration?: (ms: number) => string;
}): ReactNode {
  const open = useOpenChild();
  useEffect(() => { publishChatTurns(sessionId, turns); }, [sessionId, turns]);
  if (open === null || sessionId === undefined || open.sessionId !== sessionId) return null;
  const part = findChild(turns, open.childId);
  if (part === null) return null;
  return (
    <ChildView
      part={part}
      onClose={closeChild}
      onOpenChild={(next) => openChild(sessionId, next.id)}
      {...(formatDuration !== undefined ? { formatDuration } : {})}
    />
  );
}
