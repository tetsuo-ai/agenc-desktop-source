import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AppUpdateState } from "../../shared/appUpdates.js";
import { cleanIpcError } from "./settingsData.js";

export type AppUpdateAction = "check" | "download" | "install";

/** One app-wide subscription, independent of the daemon connection. */
export function useAppUpdate(): {
  readonly state: AppUpdateState | null;
  readonly busy: AppUpdateAction | null;
  readonly error: string | null;
  readonly check: () => Promise<void>;
  readonly download: () => Promise<void>;
  readonly install: () => Promise<void>;
  readonly setAutomaticChecks: (enabled: boolean) => Promise<void>;
} {
  const [state, setState] = useState<AppUpdateState | null>(null);
  const [busy, setBusy] = useState<AppUpdateAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revisionRef = useRef(-1);
  const mountedRef = useRef(false);
  const busyRef = useRef<AppUpdateAction | null>(null);

  const accept = useCallback((next: AppUpdateState): void => {
    if (!mountedRef.current || next.revision <= revisionRef.current) return;
    revisionRef.current = next.revision;
    setState(next);
    setError(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    // A renderer opened against an older preload must still render the app.
    if (typeof window.agenc.appUpdateState !== "function" ||
        typeof window.agenc.onAppUpdateState !== "function") {
      setError("Updates are not supported by this build.");
      return () => { mountedRef.current = false; };
    }
    let live = true;
    let eventReceived = false;
    const unsubscribe = window.agenc.onAppUpdateState((next) => {
      if (!live) return;
      eventReceived = true;
      accept(next);
    });
    void window.agenc.appUpdateState().then((next) => { if (live) accept(next); }).catch((cause: unknown) => {
      if (live && !eventReceived) {
        setError(cause instanceof Error ? cause.message : "Could not load update status.");
      }
    });
    return () => {
      live = false;
      mountedRef.current = false;
      unsubscribe();
    };
  }, [accept]);

  const run = useCallback(async (action: AppUpdateAction): Promise<void> => {
    if (busyRef.current !== null) return;
    busyRef.current = action;
    setBusy(action);
    setError(null);
    try {
      const method = action === "check"
        ? window.agenc.checkForAppUpdates
        : action === "download"
          ? window.agenc.downloadAppUpdate
          : window.agenc.installAppUpdate;
      accept(await method());
    } catch (cause: unknown) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cleanIpcError(cause) : "The update could not be completed. Try again.");
      }
    } finally {
      busyRef.current = null;
      if (mountedRef.current) setBusy(null);
    }
  }, [accept]);

  const check = useCallback(() => run("check"), [run]);
  const download = useCallback(() => run("download"), [run]);
  const install = useCallback(() => run("install"), [run]);
  /** The schedule switch; independent of check, download and install. */
  const setAutomaticChecks = useCallback(async (enabled: boolean): Promise<void> => {
    if (typeof window.agenc.setAppUpdateAutomaticChecks !== "function") return;
    setError(null);
    try {
      accept(await window.agenc.setAppUpdateAutomaticChecks(enabled));
    } catch (cause: unknown) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cleanIpcError(cause) : "The update preference could not be saved. Try again.");
      }
    }
  }, [accept]);
  return useMemo(() => ({ state, busy, error, check, download, install, setAutomaticChecks }),
    [state, busy, error, check, download, install, setAutomaticChecks]);
}
