import type { ReactNode } from "react";

import type { GrokOauthProgress } from "../../../shared/types.js";

export function grokOauthProgressText(progress: GrokOauthProgress): string {
  switch (progress.stage) {
    case "authorize":
      return "Finish signing in through xAI.";
    case "callback_received":
      return "Browser sign-in received. Finishing…";
    case "exchanging_code":
      return "Connecting your xAI account…";
    case "device_fallback":
      return "The browser callback was unavailable. Continue with a device code.";
    case "device_authorize":
      return "Open xAI and enter this device code.";
    default:
      return "Signing in with Grok…";
  }
}

export function GrokOauthProgressNotice({
  progress,
  className = "grok-oauth-progress",
}: {
  readonly progress: GrokOauthProgress;
  readonly className?: string;
}): ReactNode {
  return (
    <div className={className} role="status" aria-live="polite">
      <span>{grokOauthProgressText(progress)}</span>
      {progress.userCode !== undefined && (
        <code className="grok-oauth-code">{progress.userCode}</code>
      )}
      {progress.url !== undefined && (
        <button
          type="button"
          className="grok-oauth-link"
          title={progress.url}
          onClick={() => void window.agenc.openExternal(progress.url ?? "")}
        >
          {progress.url}
        </button>
      )}
    </div>
  );
}
