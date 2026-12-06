import { isWindowVisible, onWindowVisibility } from "../windowVisibility.js";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import type { RuntimeReadiness } from "../../../shared/firstRun.js";
import { EMPTY_RUNTIME_INVENTORY, runtimeReadinessProblem } from "../../../shared/firstRun.js";
import type { IpcEvent } from "../../../shared/types.js";
import { usesRendererWindowControls } from "../../../shared/windowChromeGeometry.js";
import {
  firstRunPhaseDelay,
  nextFirstRunPhase,
  type FirstRunPhase,
  type FirstRunPhaseState,
} from "../firstRunMachine.js";
import {
  FIRST_RUN_PROGRESS_SETTLE_MS,
  FIRST_RUN_PROGRESS_STEP_MS,
  READY_PROGRESS_STAGE_INDEX,
  firstRunProgressStageIndex,
  firstRunProgressView,
  type FirstRunProgressView,
} from "../firstRunProgress.js";
import { AgencLogo } from "./AgencLogo.js";
import {
  READY_HANDWRITING,
  WELCOME_HANDWRITING,
  type HandwritingAsset,
} from "./handwritingPaths.js";
import { WindowControls } from "./WindowControls.js";

/**
 * How long setup waits for Core before it offers a way out, the same patience
 * as the startup curtain a returning person sees (STARTUP_LOADING_PATIENCE_MS).
 */
export const FIRST_RUN_PATIENCE_MS = 60_000;

/**
 * The one line under the bar when setup cannot go on by itself (owner,
 * 2026-11-22). Short and plain, in the captions' lowercase: never a
 * component's name, a path, a code or Core's own words, which go to the app
 * log instead (`[runtime-readiness]` in the main process).
 */
export const FIRST_RUN_WAY_OUT_LINES = {
  /** Core's last start failed, or a read it needs keeps failing. */
  paused: "setup paused. let's try that again.",
  /** A minute went by and nothing failed: setup is only slow. */
  slow: "this is taking longer than usual.",
} as const;

export interface FirstRunWayOut {
  /** Said in place of the step caption. */
  readonly line: string;
}

/**
 * Setup's way out while Core does not come up: at once when its last start
 * failed, otherwise once the patience ran out. Null while Core is on its way
 * or ready. Why it stopped never reaches this screen.
 *
 * `startFailed`: a start failed and Core has not got further since. The main
 * process tries again every few seconds, and each attempt clears the reason
 * while it runs; setup stays paused through those, instead of flickering
 * back to a step caption and losing its buttons.
 */
export function firstRunWayOut(
  readiness: RuntimeReadiness,
  patient: boolean,
  startFailed = false,
): FirstRunWayOut | null {
  if (readiness.phase === "ready") return null;
  const failed = runtimeReadinessProblem(readiness) !== null;
  if (readiness.phase === "starting" && (failed || startFailed)) {
    return { line: FIRST_RUN_WAY_OUT_LINES.paused };
  }
  if (patient) return null;
  return { line: failed ? FIRST_RUN_WAY_OUT_LINES.paused : FIRST_RUN_WAY_OUT_LINES.slow };
}

interface HandwritingStyle extends CSSProperties {
  "--handwriting-delay": string;
  "--handwriting-duration": string;
}

function HandwrittenText({
  asset,
  className,
  drawDurationMs,
  maskId,
  startDelayMs,
}: {
  readonly asset: HandwritingAsset;
  readonly className: string;
  readonly drawDurationMs: number;
  readonly maskId: string;
  readonly startDelayMs: number;
}): ReactNode {
  const totalLength = asset.strokes.reduce((sum, stroke) => sum + stroke.length, 0);
  let elapsed = 0;

  return (
    <svg
      className={`first-run-handwriting ${className}`}
      viewBox={asset.viewBox}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="520" height="92">
          {asset.strokes.map((stroke, index) => {
            const duration = drawDurationMs * (stroke.length / totalLength);
            const style: HandwritingStyle = {
              "--handwriting-delay": `${startDelayMs + elapsed}ms`,
              "--handwriting-duration": `${duration}ms`,
            };
            elapsed += duration;
            return (
              <path
                key={`${maskId}-${index}`}
                className="first-run-handwriting-stroke"
                d={stroke.d}
                pathLength={1}
                style={style}
              />
            );
          })}
        </mask>
      </defs>
      <path
        className="first-run-handwriting-fill"
        d={asset.outline}
        fillRule="evenodd"
        mask={`url(#${maskId})`}
      />
    </svg>
  );
}

function AmbientFrame({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="first-run-stage">
      <div className="first-run-ambient first-run-ambient-top" />
      <div className="first-run-ambient first-run-ambient-bottom" />
      <div className="first-run-ambient first-run-ambient-white" />
      <div className="first-run-glass" aria-hidden="true" />
      {children}
    </div>
  );
}

function WelcomePhase(): ReactNode {
  return (
    <AmbientFrame>
      <section className="first-run-welcome" aria-label="Welcome to AgenC">
        <div className="first-run-welcome-glow" />
        <div className="first-run-welcome-logo-entry">
          <div className="first-run-welcome-logo-spring">
            <AgencLogo className="first-run-welcome-logo" />
          </div>
        </div>
        <HandwrittenText
          asset={WELCOME_HANDWRITING}
          className="first-run-welcome-handwriting"
          drawDurationMs={2_700}
          maskId="first-run-welcome-ink"
          startDelayMs={1_100}
        />
      </section>
    </AmbientFrame>
  );
}

/**
 * How fast the bar is allowed to travel, in percent per second.
 *
 * Readiness arrives as six discrete milestones, so binding the bar straight
 * to them made it jump a fifth of its length at a time and sit still in
 * between. The milestones stay the authority for *where* the bar is going;
 * this is the rate it is allowed to get there, which is what turns the steps
 * into one continuous movement. Fast enough that a runtime which is already
 * warm still fills promptly.
 */
export const FIRST_RUN_BAR_PERCENT_PER_SECOND = 34;

/** Matches the approved word-ripple preview and the keyframes in styles.css. */
export const FIRST_RUN_CAPTION_ENTER_MS = 660;
export const FIRST_RUN_CAPTION_EXIT_MS = 420;
export const FIRST_RUN_CAPTION_ENTER_STAGGER_MS = 60;
export const FIRST_RUN_CAPTION_EXIT_STAGGER_MS = 28;
const FIRST_RUN_CAPTION_HOLD_MS = 1_200;

export function captionWords(label: string): readonly string[] {
  return label.trim().split(/\s+/u).filter(Boolean);
}

export function captionExitDuration(label: string): number {
  return FIRST_RUN_CAPTION_EXIT_MS
    + Math.max(0, captionWords(label).length - 1) * FIRST_RUN_CAPTION_EXIT_STAGGER_MS;
}

function captionEnterDuration(label: string): number {
  return FIRST_RUN_CAPTION_ENTER_MS
    + Math.max(0, captionWords(label).length - 1) * FIRST_RUN_CAPTION_ENTER_STAGGER_MS;
}

/**
 * One frame of bar travel: move toward the milestone, never past it, and
 * never further than the rate allows for the time that actually elapsed.
 */
export function advanceBarPercent(
  current: number,
  target: number,
  seconds: number,
): number {
  // A backgrounded window can hand back a huge delta on its first frame.
  const elapsed = Math.min(0.25, Math.max(0, seconds));
  const delta = target - current;
  const step = FIRST_RUN_BAR_PERCENT_PER_SECOND * elapsed;
  if (Math.abs(delta) <= step) return target;
  return current + Math.sign(delta) * step;
}

export interface CaptionState {
  readonly current: string;
  readonly leaving: string | null;
  readonly enterDelayMs: number;
}

/**
 * What the caption line should hold once `label` becomes the milestone.
 *
 * The outgoing string is retained only while animating; with motion reduced
 * there is nothing to fade, so it is dropped immediately.
 */
export function nextCaptionState(
  previous: CaptionState,
  label: string,
  animate: boolean,
): CaptionState {
  if (previous.current === label) {
    return !animate && (previous.leaving !== null || previous.enterDelayMs !== 0)
      ? { current: label, leaving: null, enterDelayMs: 0 }
      : previous;
  }
  return {
    current: label,
    leaving: animate ? previous.current : null,
    enterDelayMs: animate ? captionExitDuration(previous.current) : 0,
  };
}

/**
 * Advance the bar every frame toward the milestone percent.
 *
 * Written straight to the node rather than through state: this ticks at the
 * display refresh rate, and re-rendering the phase that often to move one
 * transform is waste the splash cannot afford while Core is still starting.
 */
function useSmoothBar(
  targetPercent: number,
  animate: boolean,
): (node: HTMLSpanElement | null) => void {
  const nodeRef = useRef<HTMLSpanElement | null>(null);
  const currentRef = useRef(0);
  const targetRef = useRef(targetPercent);
  targetRef.current = targetPercent;

  const paint = useCallback((percent: number): void => {
    const node = nodeRef.current;
    if (node) node.style.transform = `scaleX(${percent / 100})`;
  }, []);

  const attach = useCallback(
    (node: HTMLSpanElement | null): void => {
      nodeRef.current = node;
      if (node) paint(currentRef.current);
    },
    [paint],
  );

  useEffect(() => {
    if (!animate) {
      currentRef.current = targetRef.current;
      paint(currentRef.current);
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number): void => {
      const seconds = (now - last) / 1000;
      last = now;
      currentRef.current = advanceBarPercent(
        currentRef.current,
        targetRef.current,
        seconds,
      );
      paint(currentRef.current);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [animate, paint, targetPercent]);

  return attach;
}

/**
 * Let the last outgoing word finish before the new sentence enters. Fast
 * readiness events coalesce to the latest caption after a readable hold;
 * this is presentation-only and never delays the bar or installation.
 */
function useCaptionRipple(label: string, animate: boolean): CaptionState {
  const [state, setState] = useState<CaptionState>(() => ({
    current: label,
    leaving: null,
    enterDelayMs: 0,
  }));
  const readableUntil = useRef(performance.now() + captionEnterDuration(label) + FIRST_RUN_CAPTION_HOLD_MS);

  useEffect(() => {
    if (!animate) {
      setState((previous) => nextCaptionState(previous, label, false));
      readableUntil.current = 0;
      return;
    }
    if (state.current === label) return;
    const timer = window.setTimeout(() => {
      readableUntil.current = performance.now() + captionExitDuration(state.current)
        + captionEnterDuration(label) + FIRST_RUN_CAPTION_HOLD_MS;
      setState((previous) => nextCaptionState(previous, label, true));
    }, Math.max(0, readableUntil.current - performance.now()));
    return () => window.clearTimeout(timer);
  }, [animate, label, state.current]);

  useEffect(() => {
    if (state.leaving === null) return;
    const timer = window.setTimeout(
      () => setState((previous) => ({ ...previous, leaving: null })),
      captionExitDuration(state.leaving),
    );
    return () => window.clearTimeout(timer);
  }, [state.leaving, state.current]);

  return state;
}

function CaptionWords({ label, delayMs = 0 }: {
  readonly label: string;
  readonly delayMs?: number;
}): ReactNode {
  return captionWords(label).map((word, index) => (
    <span key={`${index}-${word}`}>
      {index > 0 ? " " : null}
      <span className="first-run-status-word" style={{
        "--word-enter-delay": `${delayMs + index * FIRST_RUN_CAPTION_ENTER_STAGGER_MS}ms`,
        "--word-exit-delay": `${index * FIRST_RUN_CAPTION_EXIT_STAGGER_MS}ms`,
      } as CSSProperties}>{word}</span>
    </span>
  ));
}

export function PreparingPhase({
  progress,
  animate,
  wayOut = null,
  onTryAgain,
  onOpenAnyway,
}: {
  readonly progress: FirstRunProgressView;
  readonly animate: boolean;
  /** Setup cannot go on by itself: its one line is the caption, and the two ways on. */
  readonly wayOut?: FirstRunWayOut | null;
  readonly onTryAgain?: () => void;
  readonly onOpenAnyway?: () => void;
}): ReactNode {
  const barRef = useSmoothBar(progress.percent, animate);
  const caption = useCaptionRipple(progress.label, animate);
  return (
    <AmbientFrame>
      <section className="first-run-preparing">
        <div className="first-run-preparing-glow" />
        <AgencLogo className="first-run-preparing-logo" />
        <h1>preparing agenc</h1>
        <div
          className="first-run-progress"
          role="progressbar"
          aria-label="Preparing AgenC"
          aria-valuemin={0}
          aria-valuemax={100}
          /* The milestone, not the smoothed paint: assistive tech should
             hear where startup actually is. */
          aria-valuenow={progress.percent}
          aria-valuetext={progress.valueText}
        >
          <span ref={barRef} />
        </div>
        {/* One line, whatever happens: a step caption, or the way-out line. */}
        <p role="status" aria-live="polite" aria-atomic="true">
          <span className="visually-hidden">{caption.current}</span>
          <span className="first-run-status-line" aria-hidden="true" data-motion={animate ? "on" : "off"}>
            {caption.leaving !== null && (
              <span
                key={`${caption.leaving}-leaving`}
                className="first-run-status-text is-leaving"
                aria-hidden="true"
              >
                <CaptionWords label={caption.leaving} />
              </span>
            )}
            <span key={caption.current} className="first-run-status-text">
              <CaptionWords label={caption.current} delayMs={caption.enterDelayMs} />
            </span>
          </span>
        </p>
        {/* The buttons arrive with their line, not under the step caption
            that is still reading out. */}
        {wayOut !== null && caption.current === wayOut.line && onOpenAnyway !== undefined && <div className="first-run-problem">
          <div className="first-run-way-out-actions">
            {onTryAgain !== undefined && <button type="button" className="first-run-button" onClick={onTryAgain}>try again</button>}
            <button type="button" className="first-run-button" onClick={onOpenAnyway}>open anyway</button>
          </div>
        </div>}
      </section>
    </AmbientFrame>
  );
}

function ReadyPhase(): ReactNode {
  return (
    <AmbientFrame>
      <section className="first-run-ready" aria-label="AgenC Ready" aria-live="polite" role="status">
        <span className="visually-hidden">AgenC Ready</span>
        <HandwrittenText
          asset={READY_HANDWRITING}
          className="first-run-ready-handwriting"
          drawDurationMs={2_400}
          maskId="first-run-ready-ink"
          startDelayMs={650}
        />
      </section>
    </AmbientFrame>
  );
}

/** The window can be seen: the bar follows Core even while another app has focus. */
function isFirstRunVisible(): boolean {
  return isWindowVisible();
}

/** Seen and focused: only then do the timed beats (welcome, ready) advance. */
function isFirstRunPresentationActive(): boolean {
  return isFirstRunVisible() && document.hasFocus();
}

const FIRST_RUN_COMPLETION_RETRY_BASE_MS = 1_200;

function firstRunCompletionRetryDelay(failures: number): number {
  if (failures <= 0) return 0;
  return FIRST_RUN_COMPLETION_RETRY_BASE_MS * (2 ** Math.min(failures - 1, 3));
}

export function FirstRunFlow({
  onComplete,
  onOpenAnyway,
}: {
  readonly onComplete: () => void;
  /** Setup was left while Core could not start; the app opens without it. */
  readonly onOpenAnyway?: () => void;
}): ReactNode {
  const [phaseState, setPhaseState] = useState<FirstRunPhaseState>(() => ({
    phase: "welcome",
    startedAt: Date.now(),
  }));
  const [readiness, setReadiness] = useState<RuntimeReadiness>({
    phase: "starting",
    detail: null,
    inventory: EMPTY_RUNTIME_INVENTORY,
  });
  const [completionFailures, setCompletionFailures] = useState(0);
  const [displayedProgressStage, setDisplayedProgressStage] = useState(0);
  const [progressReadySettled, setProgressReadySettled] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [presentationActive, setPresentationActive] = useState(() =>
    isFirstRunPresentationActive(),
  );
  const [visible, setVisible] = useState(() => isFirstRunVisible());
  const [patient, setPatient] = useState(true);
  const [startFailed, setStartFailed] = useState(false);
  /** Each try again starts setup's patience over. */
  const [attempt, setAttempt] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const completingRef = useRef(false);
  const presentationActiveRef = useRef(presentationActive);
  const suspendedAtRef = useRef<number | null>(
    presentationActive ? null : Date.now(),
  );
  const visibleRef = useRef(visible);
  const hiddenAtRef = useRef<number | null>(visible ? null : Date.now());
  /** How long the window was out of sight during the current suspension. */
  const hiddenForRef = useRef(0);

  const enterPhase = useCallback((phase: FirstRunPhase): void => {
    setPhaseState({ phase, startedAt: Date.now() });
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReducedMotion(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // Setup waits for Core and nothing else.
  const actualProgressStage = firstRunProgressStageIndex(readiness);

  useEffect(() => {
    if (phaseState.phase !== "preparing") return;
    if (actualProgressStage < displayedProgressStage) {
      setDisplayedProgressStage(actualProgressStage);
      return;
    }
    // While the window can be seen the bar keeps following Core, focused or
    // not, so a person who looked away never comes back to a frozen bar.
    if (!visible || actualProgressStage === displayedProgressStage) return;
    if (reducedMotion) {
      setDisplayedProgressStage(actualProgressStage);
      return;
    }
    const timer = window.setTimeout(() => {
      setDisplayedProgressStage((current) => Math.min(current + 1, actualProgressStage));
    }, FIRST_RUN_PROGRESS_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [
    actualProgressStage,
    displayedProgressStage,
    phaseState.phase,
    reducedMotion,
    visible,
  ]);

  useEffect(() => {
    const visuallyReady =
      phaseState.phase === "preparing" &&
      readiness.phase === "ready" &&
      actualProgressStage === READY_PROGRESS_STAGE_INDEX &&
      displayedProgressStage === READY_PROGRESS_STAGE_INDEX;
    if (!visuallyReady) {
      setProgressReadySettled(false);
      return;
    }
    if (!visible) return;
    if (reducedMotion) {
      setProgressReadySettled(true);
      return;
    }
    const timer = window.setTimeout(() => {
      if (isFirstRunVisible()) setProgressReadySettled(true);
    }, FIRST_RUN_PROGRESS_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [
    actualProgressStage,
    displayedProgressStage,
    phaseState.phase,
    readiness.phase,
    reducedMotion,
    visible,
  ]);

  useEffect(() => {
    const syncPresentationActivity = (): void => {
      const now = Date.now();
      const nowVisible = isFirstRunVisible();
      if (visibleRef.current !== nowVisible) {
        visibleRef.current = nowVisible;
        if (!nowVisible) {
          hiddenAtRef.current = now;
        } else if (hiddenAtRef.current !== null) {
          hiddenForRef.current += Math.max(0, now - hiddenAtRef.current);
          hiddenAtRef.current = null;
        }
        setVisible(nowVisible);
      }
      const active = isFirstRunPresentationActive();
      if (presentationActiveRef.current === active) return;

      presentationActiveRef.current = active;
      if (!active) {
        suspendedAtRef.current = now;
        hiddenForRef.current = 0;
      } else {
        const suspendedAt = suspendedAtRef.current;
        suspendedAtRef.current = null;
        if (suspendedAt !== null) {
          const suspendedFor = Math.max(0, now - suspendedAt);
          const hiddenFor = Math.min(suspendedFor, hiddenForRef.current);
          // The welcome and the ready beat are for the person to see, so only
          // focused time counts. The preparing screen is a status: the time it
          // was in view counts even while another app had focus.
          setPhaseState((current) => ({
            ...current,
            startedAt: current.startedAt + (current.phase === "preparing" ? hiddenFor : suspendedFor),
          }));
        }
        hiddenForRef.current = 0;
      }
      setPresentationActive(active);
    };

    const unsubscribeVisibility = onWindowVisibility(syncPresentationActivity);
    window.addEventListener("focus", syncPresentationActivity);
    window.addEventListener("blur", syncPresentationActivity);
    syncPresentationActivity();
    return () => {
      unsubscribeVisibility();
      window.removeEventListener("focus", syncPresentationActivity);
      window.removeEventListener("blur", syncPresentationActivity);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const updateFromEvent = (event: IpcEvent): void => {
      if (!alive || event.kind !== "runtime-readiness") return;
      setReadiness(event.readiness);
    };
    const unsubscribe = window.agenc.onEvent(updateFromEvent);
    void window.agenc
      .runtimeReadiness()
      .then((current) => {
        if (!alive) return;
        setReadiness(current);
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        const detail = failure instanceof Error ? failure.message : String(failure);
        // For the log only: the screen says one plain line.
        console.warn("[first-run] readiness read failed:", detail);
        setReadiness({ phase: "starting", detail, inventory: EMPTY_RUNTIME_INVENTORY });
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!presentationActive) return;
    const runtimeReady =
      readiness.phase === "ready" &&
      actualProgressStage === READY_PROGRESS_STAGE_INDEX &&
      (phaseState.phase !== "preparing" || progressReadySettled);
    const now = Date.now();
    const next = nextFirstRunPhase(
      phaseState,
      now,
      runtimeReady,
      reducedMotion,
    );
    if (next !== null) {
      if (phaseState.phase !== "ready") enterPhase(next);
      return;
    }
    if (phaseState.phase === "preparing" && !runtimeReady) return;
    const timer = window.setTimeout(() => {
      if (!isFirstRunPresentationActive()) return;
      const target = nextFirstRunPhase(
        phaseState,
        Date.now(),
        runtimeReady,
        reducedMotion,
      );
      if (target !== null && phaseState.phase !== "ready") enterPhase(target);
    }, firstRunPhaseDelay(phaseState, now, reducedMotion));
    return () => window.clearTimeout(timer);
  }, [
    enterPhase,
    actualProgressStage,
    phaseState,
    presentationActive,
    displayedProgressStage,
    progressReadySettled,
    readiness.phase,
    reducedMotion,
  ]);

  useEffect(() => {
    if (!presentationActive) return;
    if (phaseState.phase !== "ready") return;
    if (
      readiness.phase !== "ready" ||
      actualProgressStage !== READY_PROGRESS_STAGE_INDEX
    ) {
      setCompletionFailures(0);
      enterPhase("preparing");
      return;
    }
    const phaseRemaining = firstRunPhaseDelay(
      phaseState,
      Date.now(),
      reducedMotion,
    );
    const remaining = completionFailures === 0
      ? phaseRemaining
      : Math.max(
          phaseRemaining,
          firstRunCompletionRetryDelay(completionFailures),
        );
    const timer = window.setTimeout(() => {
      if (!isFirstRunPresentationActive()) return;
      if (completingRef.current) return;
      completingRef.current = true;
      void window.agenc
        .completeFirstRun()
        .then(onComplete)
        .catch(() => {
          completingRef.current = false;
          setCompletionFailures((current) => current + 1);
        });
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [
    actualProgressStage,
    completionFailures,
    enterPhase,
    onComplete,
    phaseState,
    presentationActive,
    readiness.phase,
    reducedMotion,
  ]);

  // A failed start keeps setup paused until Core gets further, or until the
  // person presses try again.
  useEffect(() => {
    if (readiness.phase !== "starting") setStartFailed(false);
    else if (runtimeReadinessProblem(readiness) !== null) setStartFailed(true);
  }, [readiness]);

  // Patience counts from the preparing screen, not from the welcome, and
  // starts over when the person presses try again.
  const preparing = phaseState.phase === "preparing";
  useEffect(() => {
    if (!preparing) return;
    setPatient(true);
    const timer = window.setTimeout(() => setPatient(false), FIRST_RUN_PATIENCE_MS);
    return () => window.clearTimeout(timer);
  }, [preparing, attempt]);
  const wayOut = firstRunWayOut(readiness, patient, startFailed);
  // A stuck setup says so where the step caption was; the bar stays where
  // the real steps left it.
  const progress = firstRunProgressView(
    Math.min(displayedProgressStage, actualProgressStage),
    wayOut?.line ?? null,
  );
  const openAnyway = onOpenAnyway === undefined ? undefined : (): void => {
    if (leaving) return;
    setLeaving(true);
    void window.agenc
      .openAnywayFirstRun()
      .then(onOpenAnyway)
      .catch(() => setLeaving(false));
  };

  return (
    <div className={`first-run-root phase-${phaseState.phase}`} data-phase={phaseState.phase}>
      {usesRendererWindowControls(window.agenc.platform) && <WindowControls />}
      {phaseState.phase === "welcome" ? (
        <WelcomePhase />
      ) : phaseState.phase === "preparing" ? (
        <PreparingPhase
          progress={progress}
          animate={visible && !reducedMotion}
          wayOut={wayOut}
          onTryAgain={() => {
            // The caption says setup is on its way again while Core retries.
            setStartFailed(false);
            setAttempt((current) => current + 1);
            void window.agenc.reconnect();
          }}
          {...(openAnyway !== undefined ? { onOpenAnyway: openAnyway } : {})}
        />
      ) : (
        <ReadyPhase />
      )}
    </div>
  );
}
