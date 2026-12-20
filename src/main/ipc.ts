import { clipboard, shell, BrowserWindow } from "electron";
import { z } from "zod";
import { CH } from "../shared/channels";
import { handleIpc } from "./security/hardening";
import type { Controller } from "./controller";
import type { Logger } from "./logging/logger";
import { settingsPatchSchema } from "./settings";

const none = z.null();
const openSchema = z
  .object({
    target: z.enum(["discord", "site", "account", "register", "link-discord", "privacy", "news-post", "details"]),
    path: z.string().max(200).optional(),
  })
  .strict();
const choiceSchema = z.object({ choice: z.enum(["stay", "minimize", "close"]) }).strict();

export interface WindowControls {
  confirmClose(choice: "stay" | "minimize" | "close"): void;
}

/** Every channel: sender verified (app://launcher/), payload parsed with a strict zod schema, plain data returned. */
export function registerIpc(c: Controller, logger: Logger, instanceDir: string, wc: WindowControls): void {
  const win = (e: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender);

  handleIpc(CH.stateGet, none, () => c.snapshot());
  handleIpc(CH.primary, none, () => c.primaryAction());
  handleIpc(CH.cancel, none, () => c.cancel());
  handleIpc(CH.reopenBrowser, none, () => c.reopenBrowser());
  handleIpc(CH.signOut, none, () => c.signOut());
  handleIpc(CH.open, openSchema, async (a) => void (await c.openTarget(a.target, a.path)));
  handleIpc(CH.settingsPatch, settingsPatchSchema, (p) => c.patchSettings(p));
  handleIpc(CH.openInstance, none, async () => void (await shell.openPath(instanceDir)));
  handleIpc(CH.openLogs, none, async () => {
    if (logger.logsDir) await shell.openPath(logger.logsDir);
  });
  handleIpc(CH.logsGet, none, () => logger.dump(500));
  handleIpc(CH.diagnosticsCopy, none, () => clipboard.writeText(c.diagnosticsText()));
  handleIpc(CH.repair, none, () => c.repair());
  handleIpc(CH.reinstallJava, none, () => c.reinstallJava());
  handleIpc(CH.recheck, none, () => c.recheck());
  handleIpc(CH.dismissError, none, () => c.dismissError());
  handleIpc(CH.launcherCheckUpdate, none, () => c.checkLauncherUpdates());
  handleIpc(CH.launcherDownloadUpdate, none, () => c.downloadLauncherUpdate());
  handleIpc(CH.launcherInstallUpdate, none, () => c.installLauncherUpdate());
  handleIpc(CH.msLogin, none, () => c.microsoftLogin());
  handleIpc(CH.msLogout, none, () => c.microsoftLogout());
  handleIpc(CH.winMinimize, none, (_a, e) => win(e)?.minimize());
  handleIpc(CH.winMaximize, none, (_a, e) => {
    const w = win(e);
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  });
  handleIpc(CH.winClose, none, (_a, e) => win(e)?.close());
  handleIpc(CH.confirmClose, choiceSchema, (a) => wc.confirmClose(a.choice));
}
