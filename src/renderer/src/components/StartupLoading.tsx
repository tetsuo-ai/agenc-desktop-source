import { useEffect, useState, type ReactNode } from "react";

import {
  EMPTY_RUNTIME_INVENTORY,
  type RuntimeReadiness,
} from "../../../shared/firstRun.js";
import type { IpcEvent } from "../../../shared/types.js";
import { usesRendererWindowControls } from "../../../shared/windowChromeGeometry.js";
import { AgencLogo } from "./AgencLogo.js";
import { TransientActivityLabel } from "./Transcript.js";
import { WindowControls } from "./WindowControls.js";

/** After this long without readiness the curtain offers to open the app anyway. */
export const STARTUP_LOADING_PATIENCE_MS = 60_000;
const LEAVE_MS = 320;

/**
 * What the curtain says while Core starts and the app reads what it shows
 * first: one short lowercase phrase, the next missing piece first.
 */
export function startupLoadingPhrase(readiness: RuntimeReadiness): string {
  if (readiness.phase === "starting") return "starting agenc";
  const { inventory } = readiness;
  if (!inventory.health) return "checking agenc";
  if (!inventory.sessions) return "loading your sessions";
  if (!inventory.providers) return "loading your providers";
  if (!inventory.plugins) return "loading plugins";
  if (!inventory.skills) return "loading skills";
  return "almost ready";
}

/** A detail while Core is still starting is the reason its last start failed. */
export function startupLoadingProblem(readiness: RuntimeReadiness | null): string | null {
  return readiness?.phase === "starting" ? readiness.detail : null;
}

export function StartupLoadingView({
  phrase,
  problem,
  offerWayOut,
  leaving,
  onRetry,
  onOpenAnyway,
}: {
  readonly phrase: string | null;
  readonly problem: string | null;
  readonly offerWayOut: boolean;
  readonly leaving: boolean;
  readonly onRetry: () => void;
  readonly onOpenAnyway: () => void;
}): ReactNode {
  return (
    <div className="startup-loading" data-leaving={leaving} aria-busy={!leaving}>
      {usesRendererWindowControls(window.agenc.platform) && <WindowControls />}
      <div className="startup-loading-center">
        <AgencLogo className="startup-loading-logo" />
        {phrase !== null && <TransientActivityLabel text={phrase} />}
        {problem !== null && <p className="startup-loading-problem">{problem}</p>}
        {(problem !== null || offerWayOut) && (
          <div className="startup-loading-actions">
            <button type="button" className="btn-primary" onClick={onRetry}>Try again</button>
            <button type="button" className="btn-secondary" onClick={onOpenAnyway}>Open anyway</button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Covers the app while Core starts and the sessions, providers, plugins and
 * skills are read for the first time, so a returning user sees one calm
 * loading state instead of an app that says "Connecting…" with empty lists.
 * It leaves once, when main's startup barrier reports ready, and does not
 * come back for later reconnects: by then the app has content to show.
 */
export function StartupLoading(): ReactNode {
  // undefined: no answer yet. The first frame is the plain curtain, so
  // neither an unready app nor the curtain's text flashes by.
  const [readiness, setReadiness] = useState<RuntimeReadiness | undefined>(undefined);
  const [leaving, setLeaving] = useState(false);
  const [gone, setGone] = useState(false);
  const [patient, setPatient] = useState(true);

  useEffect(() => {
    let alive = true;
    const unsubscribe = window.agenc.onEvent((event: IpcEvent) => {
      if (alive && event.kind === "runtime-readiness") setReadiness(event.readiness);
    });
    void window.agenc
      .runtimeReadiness()
      .then((current) => {
        if (!alive) return;
        // Already ready (a reloaded window): leave without a fade.
        if (current.phase === "ready") setGone(true);
        setReadiness(previous => previous ?? current);
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        setReadiness({
          phase: "starting",
          detail: failure instanceof Error ? failure.message : String(failure),
          inventory: EMPTY_RUNTIME_INVENTORY,
        });
      });
    const patience = setTimeout(() => { if (alive) setPatient(false); }, STARTUP_LOADING_PATIENCE_MS);
    return () => {
      alive = false;
      unsubscribe();
      clearTimeout(patience);
    };
  }, []);

  const ready = readiness?.phase === "ready";
  // The app itself is blurred behind the curtain, so nothing in it reads as
  // ready; the blur lifts with the curtain's fade.
  useEffect(() => {
    document.documentElement.classList.toggle("startup-loading-active", !gone && !leaving);
    return () => document.documentElement.classList.remove("startup-loading-active");
  }, [gone, leaving]);
  useEffect(() => {
    if (!ready || gone) return;
    setLeaving(true);
    const timer = setTimeout(() => setGone(true), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [ready, gone]);

  if (gone) return null;
  return (
    <StartupLoadingView
      phrase={readiness === undefined ? null : startupLoadingPhrase(readiness)}
      problem={startupLoadingProblem(readiness ?? null)}
      offerWayOut={!patient}
      leaving={leaving}
      onRetry={() => { void window.agenc.reconnect(); }}
      onOpenAnyway={() => setGone(true)}
    />
  );
}
