/**
 * An update that was downloaded and verified but could not be installed, with
 * the words the person sees and what the app offers next. The native updater
 * raises it; the update controller shows the message and moves to the next step.
 */
export const UPDATE_INSTALL_FAILED = "AGENC_UPDATE_INSTALL_FAILED";

/**
 * - "retry": the download stays ready and "Restart and install" tries again
 *   (a dismissed or unanswered prompt, a wrong password, a busy package manager).
 * - "download-page": this computer cannot install it in place (no administrator
 *   prompt); the update action opens the configured page instead.
 * - "download-again": the downloaded file is no longer the verified update and
 *   was discarded; downloading again replaces it.
 */
export type UpdateInstallNextStep = "retry" | "download-page" | "download-again";

export class UpdateInstallError extends Error {
  readonly code = UPDATE_INSTALL_FAILED;
  constructor(
    /** What happened, for the updates log. */
    detail: string,
    /** What the person reads in Settings; plain words, what to do next. */
    readonly userMessage: string,
    readonly next: UpdateInstallNextStep,
  ) {
    super(detail);
    this.name = "UpdateInstallError";
  }
}

export function isUpdateInstallError(error: unknown): error is UpdateInstallError {
  return error instanceof UpdateInstallError;
}
