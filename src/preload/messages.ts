import { contextBridge, ipcRenderer } from "electron";
import { messagesTheme, type MessagesApi, type MessagesUpdate } from "../shared/messages.js";

const api: MessagesApi = {
  whisper: {
    start: () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive
      ? ipcRenderer.invoke("messages:voice", "start") : Promise.resolve("unavailable"),
    transcribe: wav => ipcRenderer.invoke("messages:voice", "transcribe", wav),
    cancel: () => { void ipcRenderer.invoke("messages:voice", "cancel").catch(() => {}); },
    onInterrupt: stop => {
      const wrapped = () => stop();
      ipcRenderer.on("messages:interrupt", wrapped);
      return () => { ipcRenderer.removeListener("messages:interrupt", wrapped); };
    },
  },
  connection: choice => ipcRenderer.invoke("messages:connection", choice),
  request: data => {
    if (data.action === "report" && !(navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive)
      return Promise.reject(new Error("Press Report in Messages."));
    return ipcRenderer.invoke("messages:request", data);
  },
  viewing: chat => { void ipcRenderer.invoke("messages:viewing", chat).catch(() => {}); },
  subscribe: (notify) => {
    const update = (_event: unknown, kind: MessagesUpdate, account?: string) => notify(kind, account);
    ipcRenderer.on("messages:update", update);
    return () => {
      ipcRenderer.removeListener("messages:update", update);
    };
  },
};
if (process.isMainFrame && process.sandboxed && process.contextIsolated) {
  contextBridge.exposeInMainWorld("messages", api);
}

// No contacts, text or arbitrary CSS ever pass through the shell.
type Strip = {
  navigation: string; lights: boolean; windowButtons: boolean;
  height: number; paddingTop: number; lightSpace: number;
};
type StripDocument = {
  documentElement: {
    dataset: Record<string, string>;
    style: { setProperty(key: string, value: string): void };
  };
  addEventListener(type: string, handler: () => void): void;
  getElementById(id: string): {
    addEventListener(type: string, handler: (event: { isTrusted: boolean }) => void): void;
  } | null;
};
const page = (globalThis as { document?: StripDocument }).document;
if (process.isMainFrame && process.sandboxed && process.contextIsolated && page) {
  // Only an actual click or keyboard activation of a static control is
  // forwarded. No window-control method is exposed to page JavaScript.
  page.addEventListener("DOMContentLoaded", () => {
    for (const id of ["show-sidebar", "minimize", "maximize", "close"]) {
      page.getElementById(id)?.addEventListener("click", event => {
        if (event.isTrusted) void ipcRenderer.invoke("messages:window", id).catch(() => {});
      });
    }
  });
  ipcRenderer.on("messages:strip", (_event, strip: Strip) => {
    const root = page.documentElement;
    if (!root) return;
    if (strip.navigation === "none") delete root.dataset.navigation;
    else root.dataset.navigation = strip.navigation;
    if (strip.lights) root.dataset.trafficLights = "";
    else delete root.dataset.trafficLights;
    if (strip.windowButtons) root.dataset.windowButtons = "";
    else delete root.dataset.windowButtons;
    root.style.setProperty("--strip-height", strip.height + "px");
    root.style.setProperty("--strip-padding", strip.paddingTop + "px");
    root.style.setProperty("--light-space", strip.lightSpace + "px");
  });
  ipcRenderer.on("messages:palette", (_event, code: unknown) => {
    const root = page.documentElement;
    const id = messagesTheme(code);
    if (root && root.dataset.messagesTheme !== id) root.dataset.messagesTheme = id;
  });
}
