export type FirstRunPhase = "welcome" | "preparing" | "ready";

export const FIRST_RUN_PHASE_MS = {
  welcome: 5_000,
  preparing: 4_400,
  ready: 5_000,
} as const satisfies Record<FirstRunPhase, number>;

export const REDUCED_FIRST_RUN_PHASE_MS = {
  // Reduced motion removes the reveal animations, but the requested first
  // impression still remains visible for the same five-second beat.
  welcome: 5_000,
  preparing: 350,
  // The user explicitly needs this confirmation to remain readable for five
  // seconds. Reduced motion removes its drawing animation, not its dwell.
  ready: 5_000,
} as const satisfies Record<FirstRunPhase, number>;

export interface FirstRunPhaseState {
  readonly phase: FirstRunPhase;
  readonly startedAt: number;
}

/**
 * The animation has minimum readable beats, but Core owns the preparing
 * gate. A slow runtime therefore holds on the progress view instead of
 * allowing a decorative timer to claim that AgenC is ready.
 */
export function nextFirstRunPhase(
  state: FirstRunPhaseState,
  now: number,
  runtimeReady: boolean,
  reducedMotion = false,
): FirstRunPhase | null {
  const elapsed = Math.max(0, now - state.startedAt);
  const phaseMs = reducedMotion
    ? REDUCED_FIRST_RUN_PHASE_MS
    : FIRST_RUN_PHASE_MS;
  if (state.phase === "welcome") {
    return elapsed >= phaseMs.welcome ? "preparing" : null;
  }
  if (state.phase === "preparing") {
    return runtimeReady && elapsed >= phaseMs.preparing
      ? "ready"
      : null;
  }
  return elapsed >= phaseMs.ready ? "ready" : null;
}

export function firstRunPhaseDelay(
  state: FirstRunPhaseState,
  now: number,
  reducedMotion = false,
): number {
  const phaseMs = reducedMotion
    ? REDUCED_FIRST_RUN_PHASE_MS
    : FIRST_RUN_PHASE_MS;
  return Math.max(0, phaseMs[state.phase] - (now - state.startedAt));
}
