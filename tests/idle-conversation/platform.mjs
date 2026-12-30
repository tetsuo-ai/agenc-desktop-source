// Follow messages/window.test.ts for the host window and native dialog. The
// Electron run uses the real private view, session, preload and request IPC.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const native = __ELECTRON_QA__ ? require("electron") : {};
const profile = join(process.env.HOME, "profile");
export const app = native.app ?? Object.assign(new EventEmitter(), { getPath: () => profile });
if (__ELECTRON_QA__) {
  app.dock?.hide();
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-background-networking");
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
}
export const { session, WebContentsView, BrowserWindow, clipboard, systemPreferences } = native;
export const Notification = { isSupported: () => false };
export const powerMonitor = native.powerMonitor ?? new EventEmitter();
let openPane;
export const ipcMain = { handle(channel, fn) {
  if (channel === "agenc:messagesOpen") openPane = fn;
} };

let shell, choice;
export const dialog = { async showMessageBox(parent, options) {
  assert.equal(parent, shell);
  assert(choice && !choice.seen, "Unexpected approval");
  choice.seen = options;
  return { response: options.buttons.indexOf(choice.button) };
} };
export function select(button) { choice = { button }; }
export function decision() {
  const { seen } = choice;
  choice = undefined;
  assert(seen, "No native approval shown");
  const { buttons, defaultId, cancelId, message, detail } = seen;
  return { buttons, defaultId, cancelId, message, detail };
}

let foreground = false;
export function focus(on) { foreground = on; }
export async function makeShell() {
  if (__ELECTRON_QA__) {
    await app.whenReady();
    session.defaultSession.webRequest.onBeforeRequest((_request, reply) => reply({ cancel: true }));
    shell = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: {
      offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false,
    } });
  } else {
    shell = { id: 1, isDestroyed: () => false, isMinimized: () => false,
      webContents: { isDestroyed: () => false, mainFrame: { url: "" } } };
  }
  // An offscreen shell has no OS focus. Only a scripted foreground turn
  // and the click in Messages see it focused. Idle replies never do.
  Object.defineProperties(shell, {
    isVisible: { value: () => foreground }, isFocused: { value: () => foreground },
  });
  return shell;
}

export async function clickStop(peer) {
  const sender = shell.webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  assert(openPane(event, { x: 0, y: 0, width: 940, height: 650 }, true, "dark"));
  const wc = shell.contentView.children.at(-1).webContents;
  Object.defineProperty(wc, "isFocused", { value: () => foreground });
  try {
    for (let i = 0; i < 160; i++) {
      if (!wc.isLoading() && wc.getURL().endsWith("/messages.html")) {
        const clicked = await wc.executeJavaScript(`(() => {
          const buttons = [...document.querySelectorAll(".agent-conversation button")];
          const stop = buttons.find(b => b.textContent === "Stop" && !b.disabled && b.offsetWidth);
          if (!stop || buttons.length !== 2 || !buttons.some(b => b.textContent === "Block" && b.offsetWidth) ||
              !stop.closest(".agent-conversation").textContent.includes(${JSON.stringify(peer)}))
            return false;
          Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
          try { stop.click(); } finally { delete document.hasFocus; }
          return true;
        })()`, true);
        if (clicked) return;
      }
      await wait(50);
    }
    throw Error("The Messages pane did not render Stop for " + peer);
  } finally {
    // Keep the pane attached through the asynchronous IPC. The caller waits
    // for the host to confirm revocation before detaching.
  }
}
export function detach() {
  const sender = shell.webContents;
  assert(openPane({ sender, senderFrame: sender.mainFrame }, null));
}
