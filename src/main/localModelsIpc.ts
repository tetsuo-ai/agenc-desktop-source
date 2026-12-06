/**
 * The renderer's door to the local-model tools.
 *
 * Everything here shells out to a binary or talks to a server on localhost, so
 * the sender is checked the way the other machine-touching bridges check it:
 * only the app's own main frame, never a remote renderer or an embedded page.
 */

import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";

import {
  installModel,
  installedTags,
  localRuntimeStatus,
  probeToolCalling,
  recommendationsAvailable,
  scanModels,
  startLocalRuntimeShared,
} from "./localModels.js";
import {
  detectRuntimes,
  installRuntime,
  runtimeInstallOptions,
} from "./runtimes.js";
import {
  LOCAL_MODEL_CHOICE_COUNT,
  type LocalModelInstallProgress,
  type LocalModelInstallResult,
  type LocalModelScan,
  type LocalRuntimeStatus,
  type RuntimeInstallOption,
  type ToolProbeResult,
} from "../shared/localModels.js";

export const LOCAL_MODEL_PROGRESS_CHANNEL = "agenc:localModels:progress";

export interface LocalModelsAvailability {
  readonly runtime: LocalRuntimeStatus;
  /**
   * Whether a recommendation can be produced at all, by the service or by a
   * local llm-checker. False means the local card has no way to answer and
   * must not be offered.
   */
  readonly checkerAvailable: boolean;
  readonly installed: readonly string[];
}

type TrustedSender = (event: IpcMainInvokeEvent) => boolean;

export function registerLocalModelsIpc(isTrustedSender: TrustedSender): void {
  /** One download at a time, and cancellable, so a second click cannot fork it. */
  let inFlight: AbortController | null = null;

  const owner = (event: IpcMainInvokeEvent): WebContents => {
    const sender = event.sender;
    if (
      !isTrustedSender(event) ||
      sender.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== sender.mainFrame
    ) {
      throw new Error(
        "LOCAL_MODELS_UNTRUSTED: local models are only available in AgenC Desktop.",
      );
    }
    return sender;
  };

  ipcMain.handle(
    "agenc:localModels:availability",
    async (event): Promise<LocalModelsAvailability> => {
      owner(event);
      const [runtime, checkerAvailable] = await Promise.all([
        localRuntimeStatus(),
        recommendationsAvailable(),
      ]);
      return {
        runtime,
        checkerAvailable,
        installed: runtime.kind === "ready" ? await installedTags() : [],
      };
    },
  );

  ipcMain.handle(
    "agenc:localModels:scan",
    async (event): Promise<LocalModelScan> => {
      owner(event);
      return await scanModels(LOCAL_MODEL_CHOICE_COUNT);
    },
  );

  ipcMain.handle(
    "agenc:localModels:startRuntime",
    async (event): Promise<LocalRuntimeStatus> => {
      owner(event);
      return await startLocalRuntimeShared();
    },
  );

  ipcMain.handle(
    "agenc:localModels:install",
    async (event, tag: unknown): Promise<LocalModelInstallResult> => {
      const sender = owner(event);
      if (typeof tag !== "string" || tag.trim().length === 0) {
        return { ok: false, reason: "No model was named." };
      }
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      try {
        return await installModel(
          tag,
          (progress: LocalModelInstallProgress) => {
            if (!sender.isDestroyed()) {
              sender.send(LOCAL_MODEL_PROGRESS_CHANNEL, progress);
            }
          },
          { signal: controller.signal },
        );
      } finally {
        if (inFlight === controller) inFlight = null;
      }
    },
  );

  ipcMain.handle(
    "agenc:localModels:runtimeOptions",
    async (event): Promise<readonly RuntimeInstallOption[]> => {
      owner(event);
      return await runtimeInstallOptions(await detectRuntimes());
    },
  );

  ipcMain.handle(
    "agenc:localModels:installRuntime",
    async (event, kind: unknown): Promise<{ ok: boolean; reason?: string }> => {
      owner(event);
      // The renderer sends a kind, never an option object. An option carries
      // the command that gets run, and a command that arrives from the window
      // is a command an injected page could choose. The main process looks up
      // its own, from the list it just built, or refuses.
      const options = await runtimeInstallOptions(await detectRuntimes());
      const option = options.find((candidate) => candidate.kind === kind);
      if (option === undefined) {
        return { ok: false, reason: "That runtime is not on offer here." };
      }
      const result = await installRuntime(option);
      return result.ok ? { ok: true } : { ok: false, reason: result.reason };
    },
  );

  ipcMain.handle(
    "agenc:localModels:verifyTools",
    async (event, tag: unknown): Promise<ToolProbeResult> => {
      owner(event);
      if (typeof tag !== "string" || tag.trim() === "") return { kind: "unknown" };
      return await probeToolCalling(tag);
    },
  );

  ipcMain.handle("agenc:localModels:cancelInstall", (event): boolean => {
    owner(event);
    if (inFlight === null) return false;
    inFlight.abort();
    inFlight = null;
    return true;
  });
}
