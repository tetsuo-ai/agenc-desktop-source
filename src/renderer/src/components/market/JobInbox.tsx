import { whenWords } from "./JobTerms.js";
import type {
  JobAction,
  JobLink,
} from "../../../../vendor/agenc-wallet/business.js";
import { businessCall } from "../../market.js";
import { ActionError, useAction } from "./parts.js";

export const labels = {
  review: "Review delivery",
  dispute: "Review dispute window",
  refund: "Check refund",
  unreadable: "Delivery can't be read",
};

function hasDueTime(ms: number | null): ms is number {
  return typeof ms === "number" && Number.isFinite(new Date(ms).getTime());
}

function ExactDueTime({ ms }: { ms: number }) {
  const iso = new Date(ms).toISOString();
  return <time dateTime={iso}>Due (UTC) {iso}</time>;
}

export function JobInbox({
  actions,
  open,
  refresh,
}: {
  actions: readonly JobAction[];
  open: (link: JobLink) => void;
  refresh: () => void;
}) {
  const action = useAction(refresh);
  if (!actions.length) return null;
  return (
    <section className="market-section" aria-label="Job inbox">
      <h3>Job inbox</h3>
      {actions.map((row) => (
        <article className="market-need" key={row.id}>
          <div className="market-need-main">
            <strong>{row.title}</strong>
            <span>
              {labels[row.event]}
              {hasDueTime(row.dueAt) &&
                " · " + new Date(row.dueAt).toLocaleString()}
            </span>
            {row.stage !== "new" && (
              <small>
                {row.stage === "soon"
                  ? "Due within an hour"
                  : "Check the current outcome"}
              </small>
            )}
            {hasDueTime(row.dueAt) && (
              <details className="market-details">
                <summary>Exact due time</summary>
                <ExactDueTime ms={row.dueAt} />
              </details>
            )}
            <div className="market-actions">
              <button className="market-button" onClick={() => open(row)}>
                Open job
              </button>
              <button
                className="market-button"
                disabled={action.busy}
                onClick={() =>
                  void action.run(() =>
                    businessCall("jobs.dismiss", { id: row.id }),
                  )
                }
              >
                Dismiss reminder
              </button>
            </div>
          </div>
        </article>
      ))}
      <ActionError error={action.error} detail={action.detail} />
    </section>
  );
}

/** A reminder's line in "Waiting for you": what to do and by when, in plain words. */
export function inboxLine(row: JobAction): string[] {
  const parts: string[] = [labels[row.event]];
  // rt15-a 3: the same date words as the rest of Market ("Nov 29, 4:40 PM"), the year only for another year.
  if (hasDueTime(row.dueAt)) parts.push(`Due ${whenWords(row.dueAt)}`);
  if (row.stage !== "new") parts.push(row.stage === "soon" ? "Due within an hour" : "Check the current outcome");
  return parts;
}

/** The Waiting row already has its own Details button. */
export function InboxDetails({ row, refresh }: { row: JobAction; refresh: () => void }) {
  const action = useAction(refresh);
  return (
    <div className="market-actions">
      {hasDueTime(row.dueAt) && <ExactDueTime ms={row.dueAt} />}
      <button
        className="market-button"
        disabled={action.busy}
        onClick={() => void action.run(() => businessCall("jobs.dismiss", { id: row.id }))}
      >
        Dismiss reminder
      </button>
      <ActionError error={action.error} detail={action.detail} />
    </div>
  );
}
