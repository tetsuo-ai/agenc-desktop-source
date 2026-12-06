const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("fixture", (action, ...args) => ipcRenderer.invoke("money-fixture", action, ...args));
contextBridge.exposeInMainWorld("agenc", { marketCall: (method, params) => ipcRenderer.invoke("money-fixture", "rpc", method, params) });
