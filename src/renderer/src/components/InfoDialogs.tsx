/**
 * Topbar and Help menu dialogs: Help (docs pointer) and Open Source Notices.
 * Daemon and app settings live in the full-window SettingsView.
 */

import { useEffect, useId, useRef, type ReactNode } from "react";

import lightweightChartsLicense from "../notices/lightweight-charts-LICENSE.txt?raw";
import { ModalOverlay } from "./ModalOverlay.js";

export function HelpDialog({
  onClose,
}: {
  readonly onClose: () => void;
}): ReactNode {
  return (
    <ModalOverlay className="overlay" onClick={onClose}>
      <div className="dialog" onClick={(event) => event.stopPropagation()}>
        <h2>Help</h2>
        <p className="dialog-sub">
          AgenC Desktop is a control surface for the AgenC coding-agent
          daemon: sessions, tools and permissions all run in the daemon
          this window drives them.
        </p>
        <p className="dialog-sub">
          Start a session with <strong>Build with AgenC</strong> (or
          Ctrl/Cmd+N), pick a project folder, and talk to your agent. Enter
          sends, Shift+Enter adds a newline.
        </p>
        <p className="dialog-sub">
          The daemon comes with the CLI:
          <br />
          <span style={{ fontFamily: "var(--mono)", fontSize: 11.5 }}>
            npm install -g @tetsuo-ai/agenc
          </span>
        </p>
        <div className="dialog-actions">
          <a
            className="btn-secondary"
            href="https://github.com/tetsuo-ai/agenc-core"
            target="_blank"
            rel="noreferrer noopener"
            style={{ textDecoration: "none" }}
          >
            Documentation
          </a>
          <button className="btn-primary" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

/**
 * Help > Open Source Notices. The chart library's license asks for its
 * attribution notice and a link to TradingView where users can reach them.
 */
export function OpenSourceNoticesDialog({
  onClose,
}: {
  readonly onClose: () => void;
}): ReactNode {
  const titleId = useId();
  const licenseId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <ModalOverlay className="overlay" onClick={onClose}>
      <div
        className="dialog open-source-notices"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id={titleId}>Open Source Notices</h2>
        <p className="dialog-sub">Third-party software used by AgenC Desktop.</p>
        <section className="open-source-notice">
          <p>TradingView Lightweight Charts™<br />Copyright (с) 2025 TradingView, Inc. <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer noopener">TradingView</a></p>
          <details>
            <summary id={licenseId}>Apache 2.0 license</summary>
            <pre role="region" tabIndex={0} aria-labelledby={licenseId}>{lightweightChartsLicense}</pre>
          </details>
        </section>
        <div className="dialog-actions">
          <button ref={closeRef} className="btn-primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
