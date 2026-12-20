// Sandboxed preload: exposes ONLY named functions. There is no generic invoke() and no ipcRenderer.
import { contextBridge, ipcRenderer } from "electron";
import { CH } from "../shared/channels";
import type { LauncherApi, LauncherState } from "../shared/types";

const call = <T = void>(channel: string, arg?: unknown): Promise<T> => ipcRenderer.invoke(channel, arg === undefined ? null : arg) as Promise<T>;

const api: LauncherApi = {
  getState: () => call<LauncherState>(CH.stateGet),
  onState: (cb) => {
    const handler = (_e: unknown, s: LauncherState) => cb(s);
    ipcRenderer.on(CH.stateEvent, handler);
    return () => {
      ipcRenderer.removeListener(CH.stateEvent, handler);
    };
  },
  primaryAction: () => call(CH.primary),
  cancel: () => call(CH.cancel),
  reopenBrowser: () => call(CH.reopenBrowser),
  signOut: () => call(CH.signOut),
  open: (target, path) => call(CH.open, path === undefined ? { target } : { target, path }),
  patchSettings: (p) => call(CH.settingsPatch, p),
  openInstanceFolder: () => call(CH.openInstance),
  openLogsFolder: () => call(CH.openLogs),
  getLogs: () => call<string>(CH.logsGet),
  copyDiagnostics: () => call(CH.diagnosticsCopy),
  repair: () => call(CH.repair),
  reinstallJava: () => call(CH.reinstallJava),
  recheck: () => call(CH.recheck),
  dismissError: () => call(CH.dismissError),
  checkLauncherUpdate: () => call(CH.launcherCheckUpdate),
  downloadLauncherUpdate: () => call(CH.launcherDownloadUpdate),
  installLauncherUpdate: () => call(CH.launcherInstallUpdate),
  microsoftLogin: () => call(CH.msLogin),
  microsoftLogout: () => call(CH.msLogout),
  minimize: () => call(CH.winMinimize),
  toggleMaximize: () => call(CH.winMaximize),
  close: () => call(CH.winClose),
  confirmClose: (choice) => call(CH.confirmClose, { choice }),
};

contextBridge.exposeInMainWorld("nightbeam", Object.freeze(api));
