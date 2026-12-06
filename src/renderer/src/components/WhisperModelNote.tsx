import type { ReactNode } from "react";

import {
  dismissWhisperModelNotice,
  installWhisperModel,
  isWhisperAvailable,
  isWhisperPreview,
  openWhisperSettings,
  useWhisperMode,
} from "../whisperMode.js";
import {
  formatWhisperDownload,
  formatWhisperSize,
  whisperDownloadFraction,
  whisperDownloadPhrase,
  whisperModelBytes,
  type WhisperDownloadProgress,
} from "../whisperDownload.js";
import { MarketTicker } from "./market/MarketTicker.js";
import "./whisper-model-note.css";

/**
 * A speech model download in flight: the app's ticker words, a bar and the
 * megabytes so far. No spinner; an unknown size leaves the bar empty.
 */
export function WhisperDownloadLine({ download }: { readonly download: WhisperDownloadProgress }): ReactNode {
  const fraction = whisperDownloadFraction(download);
  const bytes = download.receivedBytes === null ? null : formatWhisperDownload(download.receivedBytes, download.totalBytes);
  return (
    <span className="whisper-download">
      <MarketTicker className="whisper-ticker" text={whisperDownloadPhrase(download)} />
      <span className="whisper-download-line">
        <span
          className="whisper-download-bar"
          role="progressbar"
          aria-label="Speech model download"
          aria-valuemin={0}
          aria-valuemax={100}
          {...(fraction === null ? {} : { "aria-valuenow": Math.floor(fraction * 100) })}
          {...(bytes === null ? {} : { "aria-valuetext": bytes })}
        >
          <span style={{ transform: `scaleX(${fraction ?? 0})` }} />
        </span>
        {bytes !== null && <span className="whisper-download-bytes">{bytes}</span>}
      </span>
    </span>
  );
}

/**
 * Where voice input is offered: what to do when the selected speech model is
 * not on this computer. One step downloads it right here; Settings has the
 * model choice. The microphone never starts by itself afterwards.
 */
export function WhisperModelNote({ onStartListening, welcome = false }: {
  /** The same action as the microphone in the message input. */
  readonly onStartListening?: () => void;
  /** On the welcome screen, clear the workspace strip over the composer. */
  readonly welcome?: boolean;
}): ReactNode {
  const { modelNotice, installing, download, downloadError, status, config } = useWhisperMode();
  if (!isWhisperAvailable() || isWhisperPreview() || modelNotice === null || modelNotice === undefined) return null;
  const className = `session-notice whisper-model-note${welcome ? " welcome-notice" : ""}`;
  if (installing === true && download !== null && download !== undefined) {
    return <div className={className} data-state="downloading"><WhisperDownloadLine download={download} /></div>;
  }
  if (modelNotice === "ready") {
    return (
      <div className={className} data-state="ready">
        <span className="session-notice-text" role="status">The speech model is ready.</span>
        {onStartListening !== undefined && <button type="button" className="btn-secondary" onClick={() => {
          dismissWhisperModelNotice();
          onStartListening();
        }}>Start listening</button>}
        <button type="button" className="btn-secondary" onClick={dismissWhisperModelNotice}>Dismiss</button>
      </div>
    );
  }
  const bytes = whisperModelBytes(status, config.model);
  const failed = downloadError !== null && downloadError !== undefined;
  return (
    <div className={`${className}${failed ? " error" : ""}`} data-state={failed ? "failed" : "missing"}>
      <span className="session-notice-text" role={failed ? "alert" : "status"}>
        {failed ? downloadError : `Whisper needs the speech model on this computer${bytes === null ? "" : ` (${formatWhisperSize(bytes)})`}. It downloads once.`}
      </span>
      <button type="button" className="btn-secondary" disabled={installing === true} onClick={installWhisperModel}>
        {failed ? "Try again" : "Download"}
      </button>
      <button type="button" className="btn-secondary" onClick={openWhisperSettings}>Whisper settings</button>
      <button type="button" className="btn-secondary" onClick={dismissWhisperModelNotice}>Dismiss</button>
    </div>
  );
}
