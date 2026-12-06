const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("supplierCheck", {
  view: () => ipcRenderer.invoke("supplier-view"),
  refresh: (id) => ipcRenderer.invoke("supplier-refresh", id),
  decide: (id, yes) => ipcRenderer.invoke("supplier-decide", id, yes),
  open: (id) => ipcRenderer.send("supplier-open", id),
});
