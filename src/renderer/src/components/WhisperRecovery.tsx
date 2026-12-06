import { useId, useState } from "react";
import { discardWhisperTranscript, dismissWhisperError, isWhisperAvailable, isWhisperPreview,
  retryWhisperTranscript, useWhisperMode } from "../whisperMode.js";
import "./whisper-recovery.css";

/** The saved message stays visible at its point of use, not behind Settings. */
export function WhisperRecovery() {
  const { unsentText, canRetryUnsent, unsentDeliveryUncertain, error } = useWhisperMode();
  const id = useId();
  const [copyStatus, setCopyStatus] = useState<{ text: string; ok: boolean } | null>(null);
  if (!isWhisperAvailable() || isWhisperPreview() || (!unsentText && !error)) return null;
  if (!unsentText) return <div className="session-notice error" role="alert">
    {/* The words without the error's class name ("AgencRpcError: ..."); the whole text on hover. */}
    <span className="session-notice-text" title={error ?? undefined}>{(error ?? "").replace(/^[A-Za-z]*Error:\s*/, "")}</span>
    <button type="button" className="btn-secondary" onClick={dismissWhisperError}>Dismiss</button>
  </div>;
  const copied = copyStatus?.text === unsentText ? copyStatus : null;
  return <section className="whisper-recovery" aria-labelledby={id}>
    <label id={id} htmlFor={`${id}-text`}>{unsentDeliveryUncertain ? "Voice message delivery unconfirmed" : "Unsent voice message"}</label>
    {unsentDeliveryUncertain && <p role="alert">Check the original chat before sending again.</p>}
    <textarea id={`${id}-text`} readOnly value={unsentText} rows={2} />
    <div className="whisper-recovery-actions">
      <button type="button" className="btn-secondary" disabled={!canRetryUnsent}
        title={canRetryUnsent ? "Send to the original chat without restarting the microphone" : "Retry is only available after a confirmed refusal in the original chat connection"}
        onClick={retryWhisperTranscript}>Retry send</button>
      <button type="button" className="btn-secondary" onClick={() => {
        void navigator.clipboard.writeText(unsentText).then(
          () => setCopyStatus({ text: unsentText, ok: true }),
          () => setCopyStatus({ text: unsentText, ok: false }),
        );
      }}>Copy text</button>
      <button type="button" className="btn-secondary" onClick={discardWhisperTranscript}>Discard</button>
      {copied && <span role="status">{copied.ok ? "Copied" : "Select the text to copy it."}</span>}
    </div>
  </section>;
}
