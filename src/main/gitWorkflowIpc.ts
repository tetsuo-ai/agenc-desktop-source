import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { GitWorkflowService } from "./gitWorkflow.js";
import type { TrustedConnectionsSender } from "./trustedSender.js";

/** Local repository access is reserved for the native application's main frame. */
export function registerGitWorkflowIpc(service: GitWorkflowService, trusted: TrustedConnectionsSender): void {
  const authorize = (event: IpcMainInvokeEvent): void => {
    if (!trusted(event) || event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Git project settings are only available in AgenC Desktop.");
    }
  };
  ipcMain.handle("agenc:gitWorkflowGet", (event, cwd: unknown) => { authorize(event); return service.getProject(cwd); });
  ipcMain.handle("agenc:gitWorkflowSave", (event, request: unknown) => { authorize(event); return service.savePreferences(request); });
  ipcMain.handle("agenc:gitProjectIdentitySave", (event, request: unknown) => { authorize(event); return service.saveProjectIdentity(request); });
}
