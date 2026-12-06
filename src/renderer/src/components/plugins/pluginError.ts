import { cleanIpcError } from "../../settingsData.js";

/** Keep Core's useful error, without Electron's transport wrapper. */
export function pluginErrorMessage(error: unknown): string {
  return cleanIpcError(error).replace(/^agenc:\s*/i, "");
}
