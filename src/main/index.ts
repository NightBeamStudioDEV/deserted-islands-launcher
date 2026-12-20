import { app, BrowserWindow, Menu, Tray, nativeImage, safeStorage, screen, shell, clipboard } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OAUTH_CLIENT_ID, RELEASES_BASE } from "../shared/constants";
import { NightBeamAuth } from "./auth/session";
import { SecretFile } from "./auth/token-store";
import { Controller, type LauncherUpdatePort } from "./controller";
import { registerIpc } from "./ipc";
import { Logger } from "./logging/logger";
import { MicrosoftAccount } from "./microsoft/ms-auth";
import { SettingsStore } from "./settings";
import { installAppProtocol, installSessionLockdown, installWebContentsGuards, openExternalSafe, registerPrivilegedScheme, secureWindowPreferences } from "./security/hardening";
import { PINNED_KEYS, hasPinnedKeys } from "./updater/pinned-keys";
import { ReleaseState } from "./updater/release-state";
import { CH } from "../shared/channels";
import type { Channel } from "./updater/manifest";

declare const __NB_APP_VERSION__: string | undefined;
declare const __NB_AUTHENTICODE__: boolean | undefined;

// ---- Section 5 items 1 and 10: sandbox before ready, single instance, NO custom OAuth scheme (loopback only).
app.enableSandbox();
registerPrivilegedScheme();
app.setName("NightBeam Deserted Islands");
app.setPath("userData", path.join(app.getPath("appData"), "NightBeam", "di2"));
if (process.platform === "win32") app.setAppUserModelId("dev.nightbeam.deserted-islands");

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const APP_VERSION = typeof __NB_APP_VERSION__ !== "undefined" ? __NB_APP_VERSION__ : app.getVersion();
const AUTHENTICODE = typeof __NB_AUTHENTICODE__ !== "undefined" ? __NB_AUTHENTICODE__ : false;
const userData = app.getPath("userData");
const paths = {
  instanceDir: path.join(userData, "instances", "season2"),
  runtimeDir: path.join(userData, "runtime"),
  stateDir: path.join(userData, "state"),
  authDir: path.join(userData, "auth"),
  logsDir: path.join(userData, "logs"),
};

const logger = new Logger({ dir: paths.logsDir, console: !app.isPackaged });
const log = logger.scope("main");

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let controller: Controller | null = null;
let forceClose = false;

// The renderer performs no network I/O. Main uses Node's fetch with an explicit, generic client name.
const nodeFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  if (!headers.has("User-Agent")) headers.set("User-Agent", `NightBeamLauncher/${APP_VERSION}`);
  return fetch(input, { ...init, headers });
};

function createUpdatePort(): LauncherUpdatePort | null {
  if (!app.isPackaged) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { autoUpdater } = require("electron-updater") as typeof import("electron-updater");
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = null;
  return {
    configure(channel: Channel) {
      autoUpdater.setFeedURL({ provider: "generic", url: `${RELEASES_BASE}launcher/${channel}/`, channel: "latest" });
    },
    async download(expected, onProgress) {
      const handler = (p: { percent: number }) => onProgress(Math.round(p.percent));
      autoUpdater.on("download-progress", handler);
      try {
        const info = await autoUpdater.checkForUpdates();
        if (!info?.isUpdateAvailable || !info.updateInfo) throw new Error("no update available");
        // H-1: Bind electron-updater's fetched latest.yml to the Ed25519-verified manifest BEFORE downloading.
        const files = Array.isArray(info.updateInfo.files) ? info.updateInfo.files : [];
        const exe = files.find((f) => typeof f.url === "string" && /\.exe$/i.test(f.url)) ?? files[0];
        const fetchedSha = String(exe?.sha512 ?? info.updateInfo.sha512 ?? "");
        if (info.updateInfo.version !== expected.version || fetchedSha !== expected.sha512Base64) {
          throw new Error("latest.yml changed between signed verification and download (TOCTOU rejected)");
        }
        const downloadedPaths = await autoUpdater.downloadUpdate();
        // H-1: Independently hash the downloaded installer bytes on disk against the Ed25519-signed SHA-512.
        const installerPath = downloadedPaths.find((p) => /\.exe$|\.AppImage$|\.dmg$/i.test(p)) ?? downloadedPaths[0];
        if (!installerPath) throw new Error("electron-updater returned no downloaded file path");
        const { createHash, timingSafeEqual } = await import("node:crypto");
        const actualSha = createHash("sha512").update(await fs.promises.readFile(installerPath)).digest("base64");
        const a = Buffer.from(actualSha, "utf8");
        const b = Buffer.from(expected.sha512Base64, "utf8");
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          await fs.promises.rm(installerPath, { force: true }).catch(() => undefined);
          throw new Error("downloaded installer SHA-512 does not match Ed25519-signed manifest");
        }
      } finally {
        autoUpdater.removeListener("download-progress", handler);
      }
    },
    quitAndInstall() {
      forceClose = true;
      autoUpdater.quitAndInstall(false, true);
    },
  };
}

function iconPath(file: string): string {
  return path.join(app.getAppPath(), "dist", "assets", file);
}

function showWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideToTray(): void {
  if (!mainWindow) return;
  if (!tray) {
    try {
      tray = new Tray(nativeImage.createFromPath(iconPath("tray.png")));
      tray.setToolTip("NightBeam: playing");
      tray.on("click", () => showWindow());
      tray.setContextMenu(Menu.buildFromTemplate([{ label: "Open launcher", click: () => showWindow() }, { label: "Quit launcher", click: () => { forceClose = true; app.quit(); } }]));
    } catch (e) {
      log.warn("tray unavailable", (e as Error).message);
    }
  }
  if (tray) mainWindow.hide();
  else mainWindow.minimize();
}

function createWindow(): BrowserWindow {
  const display = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(1280, display.width),
    height: Math.min(800, display.height),
    minWidth: 1040,
    minHeight: 680,
    frame: false,
    show: false,
    backgroundColor: "#0B0D10",
    title: "NightBeam: Deserted Islands",
    icon: nativeImage.createFromPath(iconPath("icon.png")),
    webPreferences: secureWindowPreferences(path.join(__dirname, "..", "preload", "index.cjs")),
  });
  win.once("ready-to-show", () => win.show());
  win.on("close", (e) => {
    if (forceClose || !controller) return;
    if (controller.requestClose() === "ask") e.preventDefault();
  });
  win.on("closed", () => {
    mainWindow = null;
  });
  void win.loadURL("app://launcher/index.html");
  return win;
}

app.on("second-instance", () => showWindow());
app.on("window-all-closed", () => {
  controller?.stop();
  logger.close();
  app.quit();
});

installWebContentsGuards((url) => log.warn("blocked navigation attempt", new URL(url).origin));

void app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  installAppProtocol(path.join(app.getAppPath(), "dist", "renderer"));
  installSessionLockdown();

  const settings = new SettingsStore(path.join(paths.stateDir, "settings.json"));
  const releaseState = new ReleaseState(path.join(paths.stateDir, "release-state.json"));
  const auth = new NightBeamAuth({
    fetch: nodeFetch,
    refreshFile: new SecretFile(path.join(paths.authDir, "di2-refresh.bin"), safeStorage),
    openExternal: (url) => openExternalSafe(url),
    log: logger.scope("auth"),
    onChange: () => controller?.emitSoon(),
  });
  // Microsoft account refresh tokens: same safeStorage rules, never sent to nightbeam.dev.
  const ms = new MicrosoftAccount({
    fetch: nodeFetch,
    refreshFile: new SecretFile(path.join(paths.authDir, "ms-refresh.bin"), safeStorage),
    onDeviceCode: (c) => controller?.setMsDeviceCode(c),
    log: logger.scope("microsoft"),
  });

  controller = new Controller({
    paths,
    appVersion: APP_VERSION,
    platform: `${process.platform}-${process.arch}`,
    authenticodeSigned: AUTHENTICODE,
    fetch: nodeFetch,
    logger,
    auth,
    ms,
    settings,
    releaseState,
    pinned: PINNED_KEYS,
    hasPinnedKeys: hasPinnedKeys(),
    shell: {
      openExternal: (url) => openExternalSafe(url),
      openPath: (p) => shell.openPath(p),
      copyText: (t) => clipboard.writeText(t),
    },
    emit: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(CH.stateEvent, state);
    },
    updatePort: createUpdatePort(),
    machine: () => ({ totalMem: os.totalmem(), cpus: os.cpus().length }),
    onGameLifecycle: (e) => {
      if (e === "started" && settings.get().closeLauncherWhilePlaying) hideToTray();
      if (e === "exited") {
        tray?.destroy();
        tray = null;
        showWindow();
      }
    },
  });

  registerIpc(controller, logger, paths.instanceDir, {
    confirmClose: (choice) => {
      controller?.resolveClose();
      if (choice === "minimize") hideToTray();
      else if (choice === "close") {
        controller?.abortDownloads();
        forceClose = true;
        mainWindow?.close();
      }
    },
  });

  log.info("launcher starting", `v${APP_VERSION}`, `client=${OAUTH_CLIENT_ID}`, hasPinnedKeys() ? "release keys pinned" : "NO release keys pinned");
  mainWindow = createWindow();
  await controller.start();
});
