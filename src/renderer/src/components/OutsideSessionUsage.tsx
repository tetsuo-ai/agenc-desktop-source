import { useState, type ReactNode } from "react";
import type { OutsideChatUsage, PlanWindow } from "../../../shared/chatUsage.js";
import { outsideUsageView, type UsageRow } from "../outsideUsageView.js";
import { PlanWindowList } from "./ChatUsage.js";
import { Chevron } from "./ActivityGroup.js";

/**
 * "Usage by model" in the chat look: its chevron in place of the system triangle (product decision, 2026-11-18),
 * on the right like the Estimated sources one.
 */
export function UsageByModel({ summary, children }: { readonly summary: ReactNode; readonly children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false);
  return <details className="tcore-model-usage tcore-look-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="tcore-look-disclosure-label">Usage by model</span><span>{summary}</span><Chevron open={open} /></summary>
    {children}
  </details>;
}

function Rows({ rows }: { readonly rows: readonly UsageRow[] }): ReactNode {
  return <dl>{rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd {...(row.title !== undefined ? { title: row.title } : {})}>{row.value}</dd></div>)}</dl>;
}

/**
 * Session context below the context window, for an outside agent's chat:
 * what its CLI reported, from the chat host's record of every turn.
 */
export function OutsideSessionUsage({ usage, windows, running, showCost }: {
  readonly usage: OutsideChatUsage | null;
  /** The account windows on show (the picker's Usage row). */
  readonly windows: readonly PlanWindow[];
  readonly running: boolean;
  readonly showCost: boolean;
}): ReactNode {
  const view = outsideUsageView(usage, { running, showCost, windows });
  return <>
    {view.live !== null && <p className="tcore-live">{view.live}</p>}
    {view.empty ? <p className="tcore-note tcore-outside-empty">No turn has ended yet.</p> : <>
      <section className="tcore-metrics" data-outside-usage="">
        {view.last !== null && <article><h3>Last completed turn</h3>
          <p className="tcore-metric-caption" title={view.last.title}>{view.last.caption}</p><Rows rows={view.last.rows} /></article>}
        {view.session !== null && <article><h3>Session total</h3>
          <p className="tcore-metric-caption">{view.session.caption}</p><Rows rows={view.session.rows} /></article>}
      </section>
      {view.models.length > 0 && <UsageByModel summary={view.modelSummary}>
        {view.models.map(row => <div className="tcore-model-usage-row" key={row.key}>
          <span title={row.title}><strong>{row.label}</strong>{row.detail.length > 0 && <small>{row.detail}</small>}</span><span>{row.value}</span>
        </div>)}
      </UsageByModel>}
      {view.facts.map(row => <div className="tcore-cache" key={row.label}><span>{row.label}</span>
        <strong {...(row.title !== undefined ? { title: row.title } : {})}>{row.value}</strong></div>)}
    </>}
    {windows.length > 0 && <section className="tcore-plan" aria-label="Account usage">
      <h3>Account usage</h3><PlanWindowList windows={windows} />
    </section>}
  </>;
}
