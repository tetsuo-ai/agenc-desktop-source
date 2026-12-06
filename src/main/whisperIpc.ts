import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { WHISPER_INSTALL_PROGRESS_CHANNEL, isWhisperByteCount } from "../shared/whisper.js";
import type { TrustedConnectionsSender } from "./trustedSender.js";
import type { WhisperBridge } from "./whisperBridge.js";

/** Only the registered native application main frame may use local Whisper. */
export function registerWhisperIpc(bridge: WhisperBridge, isTrustedSender: TrustedConnectionsSender): void {
  const observed = new Map<WebContents, () => void>();
  function owner(event: IpcMainInvokeEvent): WebContents {
    const sender = event.sender;
    if (!isTrustedSender(event) || sender.isDestroyed() || !event.senderFrame || event.senderFrame !== sender.mainFrame) throw new Error("WHISPER_UNTRUSTED: Local Whisper is only available in AgenC Desktop.");
    if (!observed.has(sender)) {
      const release = (): void => bridge.releaseOwner(sender);
      const navigation = (_event: unknown, _url: string, _inPlace: boolean, mainFrame: boolean): void => { if (mainFrame) release(); };
      const dispose = (): void => {
        release(); observed.delete(sender);
        sender.removeListener("destroyed", dispose);
        sender.removeListener("render-process-gone", release);
        sender.removeListener("did-start-navigation", navigation);
      };
      sender.once("destroyed", dispose);
      sender.on("render-process-gone", release);
      sender.on("did-start-navigation", navigation);
      observed.set(sender, dispose);
    }
    return sender;
  }
  ipcMain.handle("agenc:whisper:status", (event, ...args: unknown[]) => {
    const sender = owner(event);
    if (args.length) throw new Error("WHISPER_INVALID_REQUEST: Status takes no parameters.");
    return bridge.status(sender);
  });
  ipcMain.handle("agenc:whisper:install", (event, model: unknown) => {
    const sender = owner(event);
    // Only the window that asked hears how far its download has got, and all it
    // hears is a byte count.
    return bridge.install(sender, model, receivedBytes => {
      if (!sender.isDestroyed() && isWhisperByteCount(receivedBytes)) sender.send(WHISPER_INSTALL_PROGRESS_CHANNEL, receivedBytes);
    });
  });
  ipcMain.handle("agenc:whisper:transcribe", (event, input: unknown) => bridge.transcribe(owner(event), input));
  ipcMain.handle("agenc:whisper:cancel", (event, requestId: unknown) => bridge.cancel(owner(event), requestId));
  app.once("before-quit", () => { for (const dispose of observed.values()) dispose(); bridge.close(); });
}
