import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { gitPanelErrorMessage, type GitPanelService } from "./gitPanel.js";
import type { TrustedConnectionsSender } from "./trustedSender.js";

/** The panel is part of the timeline work and stays off unless the app started with the switch. */
export function gitPanelEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AGENC_DESKTOP_TIMELINE === "1";
}

export const GIT_PANEL_CHANNELS = [
  "agenc:gitPanelLog", "agenc:gitPanelComparison", "agenc:gitPanelHistoryDiff", "agenc:gitPanelGenerateMessage",
  "agenc:gitPanelStatus", "agenc:gitPanelDiff", "agenc:gitPanelCommit", "agenc:gitPanelPush",
  "agenc:gitPanelGitHub", "agenc:gitPanelOpenPr", "agenc:gitPanelEditors", "agenc:gitPanelOpenEditor",
  "agenc:gitPanelCleanupPlan", "agenc:gitPanelCleanup", "agenc:gitPanelSetupRun", "agenc:gitPanelSetSetup",
] as const;

/** Local repository actions are reserved for the native application's main frame. */
export function registerGitPanelIpc(service: GitPanelService, trusted: TrustedConnectionsSender): void {
  const authorize = (event: IpcMainInvokeEvent): void => {
    if (!trusted(event) || event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error("The git panel is only available in AgenC Desktop.");
    }
  };
  // Errors cross IPC as one plain sentence; git's own text never does.
  const handle = <A extends unknown[]>(channel: (typeof GIT_PANEL_CHANNELS)[number], action: (...args: A) => Promise<unknown>) => {
    ipcMain.handle(channel, async (event, ...args) => {
      authorize(event);
      try { return await action(...(args as A)); }
      catch (error) { throw new Error(gitPanelErrorMessage(error)); }
    });
  };
  handle("agenc:gitPanelLog", service.log);
  handle("agenc:gitPanelComparison", service.comparison);
  handle("agenc:gitPanelHistoryDiff", service.historyDiff);
  handle("agenc:gitPanelGenerateMessage", service.generateMessage);
  handle("agenc:gitPanelStatus", (cwd: unknown) => service.status(cwd));
  handle("agenc:gitPanelDiff", (cwd: unknown, file: unknown) => service.diff(cwd, file));
  handle("agenc:gitPanelCommit", (request: unknown) => service.commit(request));
  handle("agenc:gitPanelPush", (cwd: unknown) => service.push(cwd));
  handle("agenc:gitPanelGitHub", () => service.github());
  handle("agenc:gitPanelOpenPr", (cwd: unknown) => service.openPullRequest(cwd));
  handle("agenc:gitPanelEditors", () => service.editors());
  handle("agenc:gitPanelOpenEditor", (cwd: unknown, editor: unknown) => service.openEditor(cwd, editor));
  handle("agenc:gitPanelCleanupPlan", (cwd: unknown, keep: unknown) => service.cleanupPlan(cwd, keep));
  handle("agenc:gitPanelCleanup", (cwd: unknown, keep: unknown, shown: unknown) => service.cleanup(cwd, keep, shown));
  handle("agenc:gitPanelSetupRun", service.setupRun);
  handle("agenc:gitPanelSetSetup", (cwd: unknown, script: unknown) => service.setSetupScript(cwd, script));
}
