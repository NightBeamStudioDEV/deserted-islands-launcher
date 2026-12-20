import { app, BrowserWindow, protocol, session, shell, type IpcMainInvokeEvent, ipcMain } from "electron";
import fs from "node:fs";
import type { ZodType } from "zod";
import {
  APP_RESPONSE_HEADERS,
  isAllowedExternalUrl,
  isAllowedRendererRequest,
  isAppNavigation,
  isTrustedSenderUrl,
  mimeFor,
  resolveAppFile,
} from "./policy";

/** Must run before `app.whenReady()` (privileged schemes can only be registered before ready). */
export function registerPrivilegedScheme(): void {
  protocol.registerSchemesAsPrivileged([
    // standard+secure so module scripts / fonts work; deliberately NOT bypassCSP, NOT corsEnabled.
    { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** Serves ONLY normalised paths inside the bundled renderer output (the ASAR when packaged). */
export function installAppProtocol(rootDir: string): void {
  const handler = async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: APP_RESPONSE_HEADERS });
    }
    const file = resolveAppFile(rootDir, request.url);
    if (!file) return new Response("Not Found", { status: 404, headers: APP_RESPONSE_HEADERS });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: { ...APP_RESPONSE_HEADERS, "Content-Type": mimeFor(file) ?? "application/octet-stream" },
      });
    } catch {
      return new Response("Not Found", { status: 404, headers: APP_RESPONSE_HEADERS });
    }
  };
  protocol.handle("app", handler);
}

export function installSessionLockdown(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  // Defence in depth: the renderer performs NO network I/O (all HTTP happens in main).
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !isAllowedRendererRequest(details.url) }));
}

/** Applied to every webContents ever created (section 5 item 4). */
export function installWebContentsGuards(onBlockedExternal?: (url: string) => void): void {
  app.on("web-contents-created", (_e, contents) => {
    contents.on("will-navigate", (event, url) => {
      if (!isAppNavigation(url)) {
        event.preventDefault();
        onBlockedExternal?.(url);
      }
    });
    contents.on("will-redirect", (event, url) => {
      if (!isAppNavigation(url)) event.preventDefault();
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
}

/** Main-process-only opener. Renderer-supplied URLs are re-validated here. */
export async function openExternalSafe(url: unknown): Promise<boolean> {
  if (!isAllowedExternalUrl(url)) return false;
  await shell.openExternal(url, { activate: true });
  return true;
}

export function secureWindowPreferences(preload: string): Electron.WebPreferences {
  return {
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    experimentalFeatures: false,
    devTools: !app.isPackaged,
    spellcheck: false,
    enableWebSQL: false,
  };
}

export type IpcSender = Pick<IpcMainInvokeEvent, "senderFrame" | "sender">;

/** Throws unless the invoke came from our own app://launcher top-level frame. */
export function assertTrustedIpc(event: IpcSender): void {
  const frame = event.senderFrame;
  if (!frame || !isTrustedSenderUrl(frame.url)) throw new Error("IPC rejected: untrusted sender");
  if (frame !== event.sender.mainFrame) throw new Error("IPC rejected: sub-frame sender");
}

/**
 * The ONLY way channels are registered: sender verified, payload parsed by a
 * `.strict()` zod schema, result must be plain JSON data (never tokens).
 */
export function handleIpc<A, R>(channel: string, schema: ZodType<A>, fn: (args: A, event: IpcMainInvokeEvent) => Promise<R> | R): void {
  ipcMain.handle(channel, async (event, raw: unknown) => {
    assertTrustedIpc(event);
    const parsed = schema.safeParse(raw === undefined ? null : raw);
    if (!parsed.success) throw new Error(`IPC ${channel}: invalid arguments`);
    return fn(parsed.data, event);
  });
}

export function windowsOf(contents: Electron.WebContents): BrowserWindow | null {
  return BrowserWindow.fromWebContents(contents);
}
