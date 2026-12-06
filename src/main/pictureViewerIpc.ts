import { app, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import { copyFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";

function requireViewer(event: IpcMainInvokeEvent): void {
  if (process.env.AGENC_DESKTOP_TIMELINE !== "1" || event.senderFrame !== event.sender.mainFrame) throw new Error("Picture unavailable.");
}

export function registerPictureViewerIpc() {
  ipcMain.handle("agenc:copyPictureAt", (event, x: number, y: number) => {
    requireViewer(event);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Picture unavailable.");
    const zoom = event.sender.getZoomFactor();
    event.sender.copyImageAt(Math.round(x * zoom), Math.round(y * zoom));
  });

  ipcMain.handle("agenc:savePicture", async (event, source: string | Uint8Array, mime?: string) => {
    requireViewer(event);
    let name: string;
    if (typeof source === "string") {
      if (!isAbsolute(source)) throw new Error("Picture unavailable.");
      name = basename(source);
    } else {
      const extension = mime?.match(/^image\/(png|jpeg|webp|gif)$/)?.[1];
      if (!extension || !(source instanceof Uint8Array) || !source.length || source.length > 5 * 1024 * 1024) {
        throw new Error("Picture unavailable.");
      }
      name = `picture.${extension}`;
    }
    const choice = await dialog.showSaveDialog({ title: "Save picture", defaultPath: join(app.getPath("downloads"), name) });
    if (choice.canceled || !choice.filePath) return false;
    if (typeof source === "string") await copyFile(source, choice.filePath);
    else await writeFile(choice.filePath, source);
    return true;
  });
}
