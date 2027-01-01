import { replaceFile } from "./replaceFile.js";
import { Notification } from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AppUpdateState } from "../shared/appUpdates.js";

/** Small port so the notification policy is unit tested without Electron. */
export interface UpdateNotificationPort {
  show(title: string, body: string, onClick: () => void): void;
}

export function electronNotificationPort(): UpdateNotificationPort | null {
  if (!Notification.isSupported()) return null;
  return {
    show: (title, body, onClick) => {
      const notification = new Notification({ title, body });
      notification.on("click", onClick);
      notification.show();
    },
  };
}

/**
 * Which notice a state earns, if any. When updates download on their own the
 * "available" notice would ask for a click the app is not waiting for, so it
 * is kept back: the "ready" notice follows the download, and a download that
 * fails announces the version instead, so every version is announced once.
 */
function announcement(state: AppUpdateState): "available" | "downloaded" | null {
  if (state.status === "downloaded") return "downloaded";
  if (state.status === "available") return state.downloadsAutomatically === true ? null : "available";
  if (state.status === "error" && state.downloadsAutomatically === true) return "available";
  return null;
}

/**
 * Tells the user once per version when an update can be downloaded and once
 * when it is ready to install. Clicking opens Settings; nothing downloads or
 * restarts from a notification.
 */
export function createUpdateNotifier(
  port: UpdateNotificationPort | null,
  openUpdateSettings: () => void,
  historyFile?: string,
  /** Records each notice shown, so updates.log tells the whole story. */
  log?: (message: string) => void,
): (state: AppUpdateState) => void {
  let history: string[] = [];
  let pending: Promise<void> = historyFile === undefined ? Promise.resolve() : readFile(historyFile, "utf8")
    .then(text => {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed) && parsed.every(value => typeof value === "string")) history = parsed.slice(-20);
    }).catch(() => {});
  return state => {
    if (port === null) return;
    const version = state.availableVersion;
    if (version === null || version.trim().length === 0) return;
    const kind = announcement(state);
    if (kind === null) return;
    const show = (): void => {
      const [title, body] = kind === "available"
        ? [`AgenC ${version} is available`, state.installMode === "download-page"
          ? "Open Settings to download it from agenc.ag."
          : "Open Settings to download and install the update."]
        : [`AgenC ${version} is ready to install`, "Relaunch AgenC to finish the update."];
      port.show(title, body, openUpdateSettings);
      log?.(`notified: ${title}. ${body}`);
    };
    const announce = async (): Promise<void> => {
      const id = `${kind}:${version}`;
      if (history.includes(id)) return;
      history.push(id);
      history = history.slice(-20);
      if (historyFile !== undefined) {
        try {
          await mkdir(dirname(historyFile), { recursive: true });
          const temporary = `${historyFile}.${process.pid}.tmp`;
          await writeFile(temporary, `${JSON.stringify(history)}\n`, { mode: 0o600 });
          await replaceFile(temporary, historyFile);
        } catch { /* The notification still appears if the profile is read-only. */ }
      }
      show();
    };
    if (historyFile === undefined) {
      const id = `${kind}:${version}`;
      if (history.includes(id)) return;
      history.push(id);
      history = history.slice(-20);
      show();
    } else pending = pending.then(announce).catch(() => {});
  };
}
