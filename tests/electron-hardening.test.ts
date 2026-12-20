// Static audit of the thirteen-point Electron checklist (NightBeam Launcher Security Spec).
// These read the source and the build configuration; the packaged binary's fuses are verified separately at package time.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const root = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const srcFiles = walk(path.join(root, "src")).filter((f) => /\.(ts|tsx|css|html)$/.test(f));
const rendererFiles = srcFiles.filter((f) => f.includes(`${path.sep}renderer${path.sep}`));
const mainFiles = srcFiles.filter((f) => f.includes(`${path.sep}main${path.sep}`));

describe("main process hardening", () => {
  const index = read("src/main/index.ts");
  const hard = read("src/main/security/hardening.ts");

  it("enables the sandbox before app ready and takes the single-instance lock", () => {
    expect(index).toMatch(/app\.enableSandbox\(\)/);
    expect(index.indexOf("app.enableSandbox()")).toBeLessThan(index.indexOf("whenReady"));
    expect(index).toMatch(/requestSingleInstanceLock\(\)/);
  });

  it("registers NO custom nightbeam:// protocol and no default protocol client", () => {
    for (const f of srcFiles) {
      const t = fs.readFileSync(f, "utf8");
      expect(t, f).not.toMatch(/nightbeam:\/\//);
      expect(t, f).not.toMatch(/setAsDefaultProtocolClient/);
    }
    const builder = YAML.parse(read("electron-builder.yml")) as Record<string, unknown>;
    expect(JSON.stringify(builder)).not.toMatch(/protocols|nightbeam:/);
  });

  it("creates windows with the full secure webPreferences set", () => {
    for (const needle of [
      "contextIsolation: true",
      "sandbox: true",
      "nodeIntegration: false",
      "nodeIntegrationInWorker: false",
      "nodeIntegrationInSubFrames: false",
      "webSecurity: true",
      "allowRunningInsecureContent: false",
      "webviewTag: false",
      "devTools: !app.isPackaged",
    ]) expect(hard).toContain(needle);
    expect(hard).not.toMatch(/nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false/);
  });

  it("locks navigation, popups, webviews and every permission", () => {
    expect(hard).toMatch(/will-navigate/);
    expect(hard).toMatch(/will-attach-webview/);
    expect(hard).toMatch(/setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
    expect(hard).toMatch(/setPermissionRequestHandler\(\(_wc, _perm, cb\) => cb\(false\)\)/);
    expect(hard).toMatch(/setPermissionCheckHandler\(\(\) => false\)/);
  });

  it("serves the UI only through a custom app:// protocol with the CSP header", () => {
    expect(hard).toMatch(/protocol\.handle\("app"/);
    expect(hard).toMatch(/APP_RESPONSE_HEADERS/);
    expect(index).toContain("app://launcher/index.html");
    expect(index).not.toMatch(/loadFile\(|loadURL\((?!"app:\/\/launcher\/)/);
  });

  it("only registers IPC through the validating handleIpc wrapper", () => {
    for (const f of mainFiles) {
      const t = fs.readFileSync(f, "utf8");
      if (f.endsWith(`security${path.sep}hardening.ts`)) continue;
      expect(t, f).not.toMatch(/ipcMain\.(handle|on|once)\(/);
    }
    expect(hard).toMatch(/assertTrustedIpc/);
    expect(hard).toMatch(/schema\.safeParse\(/);
    expect(read("src/main/ipc.ts")).not.toMatch(/z\.any\(|z\.unknown\(|\.passthrough\(\)/);
  });

  it("openExternal is only reachable through the allowlist", () => {
    for (const f of mainFiles) {
      const t = fs.readFileSync(f, "utf8");
      if (f.endsWith(`security${path.sep}hardening.ts`)) continue;
      // the controller calls an injected port (`this.d.shell`), which index.ts wires to openExternalSafe
      expect(t.replace(/\/\/.*$/gm, ""), f).not.toMatch(/(?<!\bd\.)\bshell\.openExternal\(/);
    }
    expect(hard).toMatch(/isAllowedExternalUrl/);
    const index = read("src/main/index.ts");
    expect(index).not.toMatch(/openExternal: \(url\) => shell/);
  });

  it("never hands tokens to the renderer: no token field in the shared view types", () => {
    const types = read("src/shared/types.ts");
    expect(types).not.toMatch(/accessToken|refreshToken|access_token|refresh_token|grantId|nbdi_/i);
  });

  it("never starts the game with a shell or JVM flags from the player", () => {
    const launch = read("src/main/minecraft/launch.ts");
    expect(launch).toMatch(/shell: false/);
    expect(launch).toMatch(/windowsHide: true/);
    expect(launch).toMatch(/stdio: \["pipe", "pipe", "pipe"\]/);
    expect(launch).toMatch(/extraMCArgs: \[\]/);
    expect(read("src/main/settings.ts")).not.toMatch(/jvmArgs|extraArgs|javaArgs/i);
  });
});

describe("preload", () => {
  const preload = read("src/preload/index.ts");
  it("exposes a frozen typed API through contextBridge and never the raw ipcRenderer", () => {
    expect(preload).toMatch(/contextBridge\.exposeInMainWorld\("nightbeam"/);
    expect(preload).toMatch(/Object\.freeze/);
    expect(preload).not.toMatch(/exposeInMainWorld\([^)]*ipcRenderer/);
    expect(preload).not.toMatch(/invoke:\s*ipcRenderer|ipcRenderer\s*[,}]\s*\)/);
    expect(preload).not.toMatch(/\bsend\s*:|\bon\s*:\s*ipcRenderer\.on/);
  });
});

describe("renderer", () => {
  it("makes zero network requests and injects no raw HTML", () => {
    for (const f of rendererFiles) {
      const t = fs.readFileSync(f, "utf8");
      expect(t, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML\s*=|insertAdjacentHTML|document\.write|eval\(|new Function\(/);
      expect(t, f).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|navigator\.sendBeacon|importScripts|<iframe|<webview|<object|<embed/);
      expect(t.replace(/\\/g, ""), f).not.toMatch(/(?<!["'`])https?:\/\/(?!nightbeam\.dev)[^\s"'`)]+/);
    }
  });
  it("uses no remote fonts or CDNs", () => {
    const css = read("src/renderer/styles.css");
    expect(css).not.toMatch(/@import\s+url\(|fonts\.googleapis|fonts\.gstatic|cdn\./);
    expect(css.match(/url\("([^"]+)"\)/g)!.every((u) => u.includes("./assets/fonts/"))).toBe(true);
  });
  it("talks to the main process only through window.nightbeam", () => {
    for (const f of rendererFiles) {
      const t = fs.readFileSync(f, "utf8");
      expect(t, f).not.toMatch(/ipcRenderer|require\(["']electron|from ["']electron["']/);
    }
  });
  it("contains no exclamation marks in user-facing strings (art direction 12)", () => {
    const strings = read("src/renderer/strings.ts") + read("src/shared/schedule-data.ts");
    expect(strings.replace(/!==|!=|![\w(]/g, "")).not.toMatch(/!/);
  });
  const dist = path.join(root, "dist", "renderer", "index.html");
  it.skipIf(!fs.existsSync(dist))("the built renderer satisfies the CSP: no inline script/style, no data: fonts, no remote URLs", () => {
    const html = fs.readFileSync(dist, "utf8");
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style[\s>]|\sstyle\s*=|\son\w+\s*=/i);
    expect(html).not.toMatch(/https?:\/\//);
    const assets = path.join(root, "dist", "renderer", "assets");
    for (const f of fs.readdirSync(assets).filter((x) => x.endsWith(".css"))) {
      const css = fs.readFileSync(path.join(assets, f), "utf8");
      expect(css).not.toMatch(/url\(\s*["']?data:/i);
      expect(css).not.toMatch(/url\(\s*["']?https?:|@import\s+(url\()?["']?https?:/i);
    }
    expect(fs.readdirSync(assets).some((f) => f.endsWith(".woff2"))).toBe(true);
  });
});

describe("packaging", () => {
  const cfg = YAML.parse(read("electron-builder.yml")) as { asar: boolean; afterPack: string; nsis: Record<string, unknown>; win: { target: Array<{ target: string }> }; linux: unknown; mac: unknown };
  it("builds a per-user NSIS installer and also configures Linux and macOS targets", () => {
    expect(cfg.nsis.perMachine).toBe(false);
    expect(cfg.nsis.allowElevation).toBe(false);
    expect(cfg.win.target[0]!.target).toBe("nsis");
    expect(cfg.linux).toBeTruthy();
    expect(cfg.mac).toBeTruthy();
    expect(cfg.asar).toBe(true);
    expect(cfg.afterPack).toBe("scripts/after-pack.cjs");
  });
  it("keeps every runtime dependency out of `dependencies` so the asar stays small", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies ?? {}).toEqual({});
  });
  it("afterPack flips the seven required fuses to the required values", async () => {
    const req = createRequire(import.meta.url);
    const fusesPath = req.resolve("@electron/fuses");
    let flipped: Record<string, unknown> | null = null;
    const real = req(fusesPath) as { FuseV1Options: Record<string, number>; FuseVersion: { V1: number } };
    const saved = req.cache[fusesPath];
    req.cache[fusesPath] = { id: fusesPath, filename: fusesPath, loaded: true, exports: { ...real, flipFuses: async (_exe: string, cfg: Record<string, unknown>) => { flipped = cfg; } } } as never;
    try {
      const hook = req("../scripts/after-pack.cjs") as { default: (c: unknown) => Promise<void> };
      await hook.default({ electronPlatformName: "win32", appOutDir: "C:/x", packager: { appInfo: { productFilename: "NightBeam" }, executableName: "nightbeam" } });
    } finally {
      if (saved) req.cache[fusesPath] = saved;
      else delete req.cache[fusesPath];
    }
    const F = real.FuseV1Options;
    expect(flipped).toMatchObject({
      [F.RunAsNode!]: false,
      [F.EnableNodeOptionsEnvironmentVariable!]: false,
      [F.EnableNodeCliInspectArguments!]: false,
      [F.EnableEmbeddedAsarIntegrityValidation!]: true,
      [F.OnlyLoadAppFromAsar!]: true,
      [F.EnableCookieEncryption!]: true,
      [F.GrantFileProtocolExtraPrivileges!]: false,
    });
  });
});
