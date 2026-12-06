import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { z } from "zod";
import { SshManager } from "./manager.js";

export function registerSshIpc(options: { userDataPath: string; isTrustedSender?: (event: IpcMainInvokeEvent) => boolean }): SshManager {
  const manager = new SshManager(join(options.userDataPath, "ssh-connections.json"));
  const trusted = options.isTrustedSender ?? ((event: IpcMainInvokeEvent) => {
    if (event.senderFrame !== event.sender.mainFrame) return false;
    try { const url = new URL(event.senderFrame.url); return url.protocol === "file:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)); } catch { return false; }
  });
  const hostId = (input: unknown): string => z.string().uuid().parse(input);
  const handlers: Record<string, (input: unknown) => Promise<unknown>> = {
    sshList: () => manager.list(), sshAdd: input => manager.add(input), sshConnect: input => manager.connect(hostId(input)),
    sshDisconnect: input => manager.disconnect(hostId(input)), sshDelete: input => manager.delete(hostId(input)), sshSessions: input => manager.sessions(hostId(input)),
    sshTranscript: input => manager.transcript(input), sshSend: input => manager.send(input), sshCancel: input => manager.cancel(input),
    sshApprovals: input => manager.approvals(hostId(input)), sshApprove: input => manager.approve(input),
  };
  for (const [method, handler] of Object.entries(handlers)) ipcMain.handle(`agenc:${method}`, async (event, input: unknown) => {
    if (!trusted(event)) throw new Error("SSH_UNTRUSTED_SENDER");
    try { return await handler(input); } catch (error) {
      const message = error instanceof Error && /^SSH_[A-Z_]+$/u.test(error.message) ? error.message : "SSH_REQUEST_FAILED";
      throw new Error(message);
    }
  });
  return manager;
}
