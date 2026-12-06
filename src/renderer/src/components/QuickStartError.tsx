import { useState, type ReactNode } from "react";
import type { NewChatFailure } from "../coreRefusal.js";
import { timelineEnabled } from "../timeline.js";

const ipcWrapper = /^Error invoking remote method '[^']+': (Error: )?/;

/**
 * Quick-start failure line under the welcome composer: cleaned message plus a
 * daemon-restart rescue when the daemon looks stuck. A refusal of Core's (the
 * chat look) reads as the agent menu's line does, with its Add key.
 */
export function QuickStartError({
  error,
  onDismiss,
}: {
  readonly error: string | NewChatFailure;
  readonly onDismiss: () => void;
}): ReactNode {
  const [restarting, setRestarting] = useState(false);
  const message = typeof error === "string" ? error.replace(ipcWrapper, "") : error.text;
  const daemonStuck = /timed out|in-flight|queued requests/i.test(typeof error === "string" ? message : error.raw.replace(ipcWrapper, ""));
  const action = typeof error === "string" ? undefined : error.action;
  return (
    <div className="quickstart-error">
      <span className="quickstart-error-text" role={timelineEnabled() ? "alert" : undefined}>{message}</span>
      {action !== undefined && (
        <button type="button" className="btn-secondary" onClick={() => { onDismiss(); action.run(); }}>
          {action.label}
        </button>
      )}
      {daemonStuck && (
        <button
          className="btn-secondary"
          disabled={restarting}
          onClick={() => {
            setRestarting(true);
            void window.agenc
              .restartDaemon()
              .then(() => onDismiss())
              .catch(() => {})
              .finally(() => setRestarting(false));
          }}
        >
          {restarting ? "Restarting…" : "Restart daemon"}
        </button>
      )}
      <button className="btn-secondary" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
