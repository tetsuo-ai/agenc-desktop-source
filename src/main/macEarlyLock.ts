import { app } from "electron";
import { join } from "node:path";
import { LAUNCH_PARENT_PID, rejectsDebugLaunch } from "./launchSnapshot.js";
import { startMacInstance } from "./macUpdateStartup.js";

// Reject a forbidden launch before it can acknowledge an update or acquire the profile lock.
if (rejectsDebugLaunch(app.isPackaged, process.argv.slice(1), name => app.commandLine.hasSwitch(name))) {
  process.exit(1);
}

// Report the lock winner before module-level service setup or Electron readiness.
export const macLock = process.platform === "darwin" && app.isPackaged ? startMacInstance({
  executable: process.execPath, version: app.getVersion(), profile: app.getPath("userData"),
  parentPid: LAUNCH_PARENT_PID, inspector: join(process.resourcesPath, "bundle-processes"),
  requestLock: () => app.requestSingleInstanceLock(),
}) : undefined;
