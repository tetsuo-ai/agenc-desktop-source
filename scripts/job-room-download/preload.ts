// Preload for the job room download check: the Settings > Market part of the app's API, and nothing else.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("agenc", {
  platform: "linux",
  marketConnection: () => ipcRenderer.invoke("agenc:market:connection:get"),
  marketSetConnection: (input: string) => ipcRenderer.invoke("agenc:market:connection:set", input),
  marketRemoveConnection: () => ipcRenderer.invoke("agenc:market:connection:remove"),
  marketEarning: () => ipcRenderer.invoke("agenc:market:earning:get"),
  marketSetTakeJobs: (on: boolean) => ipcRenderer.invoke("agenc:market:earning:set", on),
  marketDownloadJobRoom: () => ipcRenderer.invoke("agenc:market:earning:download"),
  marketCancelJobRoomDownload: () => ipcRenderer.invoke("agenc:market:earning:cancel"),
  onMarketEarning: (listener: (state: unknown) => void) => {
    const handler = (_event: unknown, state: unknown): void => listener(state);
    ipcRenderer.on("agenc:market:earning", handler);
    return () => ipcRenderer.removeListener("agenc:market:earning", handler);
  },
});
