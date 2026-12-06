import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { pathToFileURL } from "node:url";

/** Says whether the call comes from the expected document in the shell's main frame. */
export type TrustedConnectionsSender = (event: IpcMainInvokeEvent) => boolean;

export function shellDocumentUrl(isPackaged: boolean, bundledFile: string, devUrl?: string): string {
  return !isPackaged && devUrl ? new URL(devUrl).href : pathToFileURL(bundledFile).href;
}

export function trustedShellSender(getWindow: () => BrowserWindow | null, expectedUrl: string): TrustedConnectionsSender {
  return event => {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.sender.isDestroyed()) return false;
    const frame = event.senderFrame;
    return frame !== null && frame === window.webContents.mainFrame && frame.url === expectedUrl;
  };
}
