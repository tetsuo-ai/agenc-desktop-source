/**
 * The agent's own sub-agents (pw-lineage): the agent's mark, the state word,
 * the usage line, and the row each one is in its parent's work.
 */

import type { ReactNode } from "react";

import { AgencLogo } from "../AgencLogo.js";
import { agentLogo, CustomAgentGlyph, agentLabel } from "../AgentPicker.js";
import { isCustomAgentId, isOutsideAgentId } from "../../../../shared/outsideAgents.js";
import type { TurnUsage } from "../../../../shared/chatTurn.js";
import type { ChildPart } from "../../turnModel.js";
import "./children.css";

/** An agent's own mark: its logo, AgenC's mark, or the drawn agent glyph (never a letter). */
export function AgentMark({ kind, className }: { readonly kind: string; readonly className?: string }): ReactNode {
  const cls = `tl-agent-mark${className !== undefined ? ` ${className}` : ""}`;
  const logo = isOutsideAgentId(kind) && !isCustomAgentId(kind) ? agentLogo(kind) : undefined;
  if (logo !== undefined) return <img className={cls} src={logo} alt="" aria-hidden="true" draggable={false} />;
  if (kind === "agenc" || kind === "market") return <span className={cls}><AgencLogo /></span>;
  return <span className={cls} aria-hidden="true"><CustomAgentGlyph /></span>;
}

export function agentName(kind: string): string {
  if (isOutsideAgentId(kind)) return agentLabel(kind);
  if (kind === "agenc") return "AgenC";
  if (kind === "market") return "Market";
  return kind;
}

/** The state chip's word, lowercase. */
export function childStateLabel(part: Pick<ChildPart, "state" | "stale">): string {
  if (part.stale === true) return "no updates";
  return part.state;
}

const count = (value: number) => value.toLocaleString("en-US");

/** What a child (or a lineage node) used, in one line, and its mark. */
export function usageLine(usage: TurnUsage): { readonly text: string; readonly mark: string } {
  if (usage.mark === "missing") return { text: "Tokens not reported", mark: "not reported" };
  const split = (["input", "output"] as const).filter((key) => usage[key] !== undefined).map((key) => `${count(usage[key]!)} ${key}`);
  const tokens = split.length > 0 ? `${split.join(" · ")} tokens` : usage.total !== undefined ? `${count(usage.total)} tokens` : "Tokens not reported";
  const cost = usage.costUsd !== undefined ? ` · $${usage.costUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : "";
  return { text: `${tokens}${cost}`, mark: split.length > 0 || usage.total !== undefined ? usage.mark : "not reported" };
}

/**
 * One of the agent's own sub-agents, as a row of its parent's work (product decision, 2026-11-18: not a card in the
 * chat): its task once, its state, and Open for its whole timeline, where what it said and used are.
 */
export function ChildRow({ part, onOpen }: { readonly part: ChildPart; readonly onOpen?: ((part: ChildPart) => void) | undefined }): ReactNode {
  const state = part.stale === true ? "stale" : part.state;
  return (
    <div className="tl-child" data-timeline="child" data-child-state={state}>
      <span className="tl-child-task" title={part.task}>{part.task}</span>
      <span className={`tl-child-state ${state}`}>{childStateLabel(part)}</span>
      {onOpen !== undefined && (
        <button type="button" className="tl-child-open" aria-label={`Open ${part.task}`} onClick={() => onOpen(part)}>Open</button>
      )}
    </div>
  );
}
