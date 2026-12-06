/** A browser request refused before any page load or input was dispatched: a known no-effect, like a terminal pre-dispatch rejection. */
export class BrowserPreDispatchError extends Error {}

/** An Electron loadURL failure, not an inferred disposition for arbitrary tool errors. */
export class DesktopNavigationError extends Error {
  constructor(readonly tabId: string, readonly currentUrl: string, readonly requestedUrl: string,
    readonly errno: number, readonly code: string, cause: unknown) {
    super(`Navigation failed (${code}): ${requestedUrl}`, { cause });
    this.name = "DesktopNavigationError";
  }
}

export function isElectronNavigationFailure(error: unknown): error is { errno: number; code: string } {
  if (error === null || typeof error !== "object") return false;
  const failure = error as { errno?: unknown; code?: unknown };
  return typeof failure.errno === "number" && Number.isSafeInteger(failure.errno) && failure.errno < 0
    && typeof failure.code === "string" && /^ERR_[A-Z0-9_]+$/.test(failure.code);
}

/** The page acknowledged that the expression ran and threw. */
export class BrowserScriptError extends Error {}

/** A completed action whose subsequent observation failed. */
export class BrowserCompletedActionError extends Error {}

/** The page left, through a main-frame navigation, while an evaluated expression was running. */
export class BrowserNavigatedDuringEvaluationError extends BrowserCompletedActionError {}
