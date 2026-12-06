/**
 * Settings > About opens the AgenC Desktop license, the terms of official builds and the third-party licenses with the system's
 * default app. A packaged app has them in Resources/legal (resources/legal off macOS), where
 * scripts/write-legal-notices.mjs put them. A development copy reads build/legal when that was
 * written, and the repository's own files otherwise.
 *
 * The renderer names one of the notices, never a path.
 */
import { app, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const LEGAL_NOTICE_FILES = {
  license: "LICENSE.txt",
  eula: "EULA.txt",
  "third-party-licenses": "THIRD-PARTY-LICENSES.txt",
} as const;

export type LegalNotice = keyof typeof LEGAL_NOTICE_FILES;

/** What a development copy opens when build/legal was never written. */
const DEVELOPMENT_FILES: Readonly<Record<LegalNotice, string>> = {
  license: "LICENSE",
  eula: "EULA.md",
  "third-party-licenses": "NOTICE.md",
};

export function isLegalNotice(value: unknown): value is LegalNotice {
  return typeof value === "string" && Object.hasOwn(LEGAL_NOTICE_FILES, value);
}

export interface LegalNoticePlace {
  readonly packaged: boolean;
  /** process.resourcesPath. */
  readonly resourcesPath: string;
  /** The repository of a development copy: app.getAppPath(). */
  readonly appPath: string;
  readonly exists?: (path: string) => boolean;
}

export function legalNoticePath(notice: LegalNotice, place: LegalNoticePlace): string {
  const file = LEGAL_NOTICE_FILES[notice];
  if (place.packaged) return join(place.resourcesPath, "legal", file);
  const built = join(place.appPath, "build", "legal", file);
  return (place.exists ?? existsSync)(built) ? built : join(place.appPath, DEVELOPMENT_FILES[notice]);
}

export function registerLegalNoticesIpc(isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle("agenc:openLegalNotice", async (event, notice: unknown) => {
    if (!isTrustedSender(event) || !isLegalNotice(notice)) throw new Error("This license cannot be opened.");
    const path = legalNoticePath(notice, { packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });
    const failure = await shell.openPath(path);
    if (failure !== "") throw new Error(`The license could not be opened: ${failure}`);
  });
}
