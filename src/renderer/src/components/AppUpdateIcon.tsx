import type { ReactNode } from "react";
import type { AppUpdateState } from "../../../shared/appUpdates.js";

export function AppUpdateIcon({ status }: {
  readonly status?: AppUpdateState["status"];
}): ReactNode {
  const restart = status === "downloaded" || status === "installing";
  const checking = status === "checking" || status === "installing";
  return (
    <svg
      className={`app-update-icon${checking ? " is-spinning" : ""}`}
      viewBox="0 0 18 18" width="16" height="16" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round"
    >
      {status === "error" ? (
        <><circle cx="9" cy="9" r="6.1" /><path d="M9 5.5v4.2m0 2.8h.01" /></>
      ) : status === "current" ? (
        <><circle cx="9" cy="9" r="6.1" /><path d="m5.8 9 2.1 2.1 4.3-4.4" /></>
      ) : restart || checking ? (
        <><path d="M14.8 8A5.9 5.9 0 1 0 13 13.5M14.8 3.9V8h-4.1" /></>
      ) : (
        <><path d="M9 2.6v8.5m-3-3 3 3 3-3M3.2 11.6v2.7c0 .6.5 1.1 1.1 1.1h9.4c.6 0 1.1-.5 1.1-1.1v-2.7" /></>
      )}
    </svg>
  );
}
