/** Hand Market over before stopping the runtime. Recover both if the install is cancelled. */
import type { InstallPreparation } from "./appUpdateController.js";

export interface UpdateInstallDeps {
  readonly market: {
    readonly handOverForUpdate: (cancelled: AbortSignal, waiting: (message: string) => void) =>
      Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
    readonly resumeAfterUpdate: () => Promise<void>;
  };
  readonly gate: { reserve(): void; release(): void };
  /** Why the install cannot go on now, or null. */
  readonly blocked: () => string | null;
  /** Stops Core and the app's tool server; rejects when either failed. */
  readonly stopRuntime: () => Promise<void>;
  /** Starts them again after a called-off install. */
  readonly startRuntime: () => Promise<void>;
  readonly quitting: () => boolean;
  readonly shutdownDeadlineMs: number;
}

export interface UpdateInstallSteps {
  readonly prepare: (preparation: InstallPreparation) => Promise<void>;
  readonly recover: () => Promise<void>;
  /** The app is ready to quit for the install: the quit is the updater's, not the person's. */
  readonly quitReady: () => boolean;
}

const CALLED_OFF = "The install was called off";

export function createUpdateInstallSteps(deps: UpdateInstallDeps): UpdateInstallSteps {
  let quitReady = false;
  let shutdown: Promise<unknown> | null = null;
  /** Market handed its wallet over for the install under way. */
  let handedOver = false;
  /** Market goes back as it was before the hand-over, once per hand-over. */
  const callOffMarket = async (): Promise<void> => {
    if (!handedOver) return;
    handedOver = false;
    await deps.market.resumeAfterUpdate();
  };
  return {
    quitReady: () => quitReady,
    prepare: async ({ signal, say }) => {
      const market = await deps.market.handOverForUpdate(signal, say);
      if (!market.ok) throw Object.assign(Error("Market handover did not finish"), { userMessage: market.message });
      handedOver = true;
      // Called off while the hand-over finished: Market goes back, and nothing more is stopped.
      if (signal.aborted) {
        await callOffMarket();
        throw Error(CALLED_OFF);
      }
      deps.gate.reserve();
      const blocked = deps.blocked();
      if (blocked !== null) { deps.gate.release(); throw Error(blocked); }
      // Wait for both resources even if one rejects, so recovery cannot start a
      // new runtime while the other resource is still being closed.
      say("Stopping the app before installation.");
      shutdown = deps.stopRuntime();
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([shutdown, new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(Error("Runtime shutdown timed out")), deps.shutdownDeadlineMs);
        })]);
        // Called off while Core stopped: its recovery puts Core and Market back, and this is no update quit.
        if (signal.aborted) throw Error(CALLED_OFF);
        quitReady = true;
      } finally { clearTimeout(deadline); }
    },
    recover: async () => {
      quitReady = false;
      try {
        if (shutdown !== null) {
          // Core's socket RPC is bounded (30s); MCP closes its owned transports.
          // Do not race reconnection with outstanding teardown after a timeout.
          await shutdown.catch(() => {});
          shutdown = null;
          if (!deps.quitting()) await deps.startRuntime();
        }
      } finally {
        await callOffMarket();
        deps.gate.release();
      }
    },
  };
}
