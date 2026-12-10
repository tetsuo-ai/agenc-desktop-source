import { jobTitle } from "../../../../shared/jobTitle.js";
import { useState } from "react";
import type {
  JobLink,
  RecoveryView,
} from "../../../../vendor/agenc-wallet/business.js";
import { businessCall } from "../../market.js";
import { ActionError, useAction } from "./parts.js";

export function BusinessRestore({
  state,
  open,
  refresh,
}: {
  state: RecoveryView;
  open: (link: JobLink) => void;
  refresh: () => void;
}) {
  const action = useAction(refresh);
  const [consent, setConsent] = useState(false);
  if (!state.requiresConsent) return null;
  return (
    <section className="market-section" aria-label="Restored business">
      <h3>Review restored work</h3>
      <p>
        Earning is paused. Your backup holds {state.drafts} service drafts and{" "}
        {state.services} pinned service versions.
      </p>
      {state.obligations.length > 0 && (
        <ul>
          {state.obligations.map((job) => (
            <li key={job.jobId}>
              {jobTitle(job.title)}
              {!job.unclaimed && (
                <button className="market-button" onClick={() => open(job)}>
                  Open job
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {state.pendingSignatures.length > 0 && (
        <details>
          <summary>Signed operations to reconcile</summary>
          {state.pendingSignatures.map((sig) => (
            <p key={sig}>
              <code>{sig}</code>
            </p>
          ))}
        </details>
      )}
      <p>Pair each external chat again on this device.</p>
      <label>
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.currentTarget.checked)}
        />{" "}
        Allow this device to use the isolated job room.
      </label>
      <button
        className="market-button"
        disabled={!consent || action.busy}
        onClick={() =>
          void action.run(() =>
            businessCall("business.resume", { restoredAt: state.restoredAt }),
          )
        }
      >
        Check room and confirm device
      </button>
      <ActionError error={action.error} detail={action.detail} />
    </section>
  );
}
