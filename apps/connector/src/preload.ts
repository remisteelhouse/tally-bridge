import { contextBridge, ipcRenderer } from "electron";
import type { AppApi, AppState } from "./api";

const api: AppApi = {
  state: () => ipcRenderer.invoke("state"),
  onState: (fn) => { ipcRenderer.on("state", (_e, s: AppState) => fn(s)); },
  save: (s) => ipcRenderer.invoke("save", s),
  openPi: (id) => ipcRenderer.invoke("open-pi", id),
  openWeb: () => ipcRenderer.invoke("open-web"),
  openLogs: () => ipcRenderer.invoke("open-logs"),
};
contextBridge.exposeInMainWorld("bridge", api);
