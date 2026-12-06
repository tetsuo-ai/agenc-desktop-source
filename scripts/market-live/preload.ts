// Preload for the live Market check: the same market API the app exposes,
// and nothing else.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("agenc", {
  platform: process.platform,
  clipboardWrite: async (): Promise<void> => {},
  openExternal: async (): Promise<void> => {},
  marketState: (start: boolean) => ipcRenderer.invoke("agenc:market:state", start),
  marketCall: (method: string, params: unknown) => ipcRenderer.invoke("agenc:market:call", method, params),
  marketSetNetwork: (network: string) => ipcRenderer.invoke("agenc:market:setNetwork", network),
  marketRetry: () => ipcRenderer.invoke("agenc:market:retry"),
  marketBackupSave: (password: string) => ipcRenderer.invoke("agenc:market:backup:save", password),
  marketJobDoors: (agentId: string) => ipcRenderer.invoke("agenc:market:doors:get", agentId),
  marketSetJobDoors: (agentId: string, doors: unknown) => ipcRenderer.invoke("agenc:market:doors:set", agentId, doors),
  marketSaveFile: (jobId: string, sha256: string) => ipcRenderer.invoke("agenc:market:file:save", jobId, sha256),
  marketBackupPick: () => ipcRenderer.invoke("agenc:market:backup:pick"),
  marketBackupRestore: (path: string, password: string) =>
    ipcRenderer.invoke("agenc:market:backup:restore", path, password),
  onMarketOpen: (listener: () => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("agenc:market:open", handler);
    return () => ipcRenderer.removeListener("agenc:market:open", handler);
  },
  onMarketState: (listener: (state: unknown) => void) => {
    const handler = (_event: unknown, state: unknown): void => listener(state);
    ipcRenderer.on("agenc:market:state", handler);
    return () => ipcRenderer.removeListener("agenc:market:state", handler);
  },
  onMarketEvent: (listener: (event: unknown) => void) => {
    const handler = (_event: unknown, event: unknown): void => listener(event);
    ipcRenderer.on("agenc:market:event", handler);
    return () => ipcRenderer.removeListener("agenc:market:event", handler);
  },
});
