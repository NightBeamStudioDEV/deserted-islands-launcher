// Orchestrates sign-in, install/update, launch and the state pushed to the renderer.
// Electron-free: every platform capability is injected (see main/index.ts).
import fs from "node:fs";
import path from "node:path";
import { DISCORD_INVITE_URL, MINECRAFT_VERSION, SERVER_ADDRESS_DEFAULT, SERVER_ID_DEFAULT, SITE_ORIGIN } from "../shared/constants";
import type { ErrorView, LauncherState, OpenTarget, PrimaryActionId, ProgressView, SettingsView } from "../shared/types";
import { AuthError, type NightBeamAuth } from "./auth/session";
import { atomicWriteFileSync } from "./auth/token-store";
import type { Logger } from "./logging/logger";
import { redact } from "./logging/redact";
import { createGrantRequester, describeGrantCode } from "./minecraft/grant-client";
import type { GrantResult } from "./minecraft/grant-broker";
import { ensureJava, existingJava } from "./minecraft/java-runtime";
import { fabricVersionId, installedVersionId, installMinecraft, isMinecraftInstalled, repairMinecraft } from "./minecraft/installer";
import { launchGame, type RunningGame } from "./minecraft/launch";
import { effectiveRamMiB, recommendPreset, recommendedRamMiB } from "./minecraft/presets";
import type { MicrosoftAccount } from "./microsoft/ms-auth";
import type { FetchLike } from "./net/http";
import { computePrimary } from "./primary-action";
import { buildEvents, buildHome, buildNews, type ScheduleInput } from "./season-view";
import { fetchMe, fetchPublic, fetchStatus, type MeResponse, type PublicResponse, type StatusResponse } from "./server-api";
import type { SettingsStore } from "./settings";
import { InstanceLock } from "./updater/instance-lock";
import { checkLauncherUpdate } from "./updater/launcher-updater";
import { compareSemver, type Channel, type Manifest, type PinnedKeys } from "./updater/manifest";
import { ModpackUpdater, wantsFile, type CheckStatus, type PresetId } from "./updater/modpack-updater";
import type { ReleaseState } from "./updater/release-state";

export interface VerifiedLauncherUpdate {
  version: string;
  sha512Base64: string;
}

export interface LauncherUpdatePort {
  /** electron-updater (generic provider). download() must verify the downloaded binary's SHA-512 against the Ed25519-signed manifest (H-1). */
  download(expected: VerifiedLauncherUpdate, onProgress: (percent: number) => void): Promise<void>;
  quitAndInstall(): void;
  configure(channel: Channel): void;
}

export interface ControllerDeps {
  paths: { instanceDir: string; runtimeDir: string; stateDir: string; logsDir: string };
  appVersion: string;
  platform: string;
  authenticodeSigned: boolean;
  fetch: FetchLike;
  logger: Logger;
  auth: NightBeamAuth;
  ms: MicrosoftAccount;
  settings: SettingsStore;
  releaseState: ReleaseState;
  pinned: PinnedKeys;
  shell: { openExternal(url: string): Promise<boolean>; openPath(p: string): Promise<string>; copyText(t: string): void };
  emit(state: LauncherState): void;
  updatePort: LauncherUpdatePort | null;
  machine: () => { totalMem: number; cpus: number };
  onGameLifecycle?: (e: "started" | "exited") => void;
  hasPinnedKeys: boolean;
  pollMs?: { publicMs: number; accountMs: number };
}

const idleProgress: ProgressView = { kind: "idle", label: "", received: 0, total: 0, speedBps: null, indeterminate: false };

const mb = (n: number) => Math.max(0, Math.round(n / 1048576));
function fmtEta(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  return sec < 90 ? "less than a minute" : `about ${Math.round(sec / 60)} min`;
}

export class Controller {
  private readonly log;
  private publicData: PublicResponse | null = null;
  private serverOffsetMs = 0;
  private me: MeResponse | null = null;
  private status: StatusResponse | null = null;
  private offline = false;
  private newsOffline = false;
  private progress: ProgressView = idleProgress;
  private samples: Array<{ t: number; b: number }> = [];
  private error: ErrorView | null = null;
  private blocked: { action: PrimaryActionId; line: string } | null = null;
  private busy: "none" | "install" | "repair" | "launch" = "none";
  private abort: AbortController | null = null;
  private game: RunningGame | null = null;
  private gameReady = false;
  private gameLock: ReturnType<InstanceLock["acquire"]> | null = null;
  private pending: { manifest: Manifest; sha: string; channel: Channel } | null = null;
  private modpackStatus: LauncherState["modpack"]["status"] = "unknown";
  private modpackSize: number | null = null;
  private updater: ModpackUpdater;
  private javaInstalled = false;
  private deferredUpdate = false;
  private msDevice: { userCode: string; verificationUri: string } | null = null;
  private msBusy = false;
  private launcherUpdate: LauncherState["launcherUpdate"] = { status: "idle", version: null, percent: null, message: null };
  private pendingLauncherUpdate: VerifiedLauncherUpdate | null = null;
  private launcherUpdateRequired = false;
  private closing: LauncherState["closing"] = "none";
  private emitTimer: NodeJS.Timeout | null = null;
  private timers: NodeJS.Timeout[] = [];
  private readonly cacheFile: string;

  constructor(private readonly d: ControllerDeps) {
    this.log = d.logger.scope("controller");
    this.cacheFile = path.join(d.paths.stateDir, "public-cache.json");
    this.updater = new ModpackUpdater({
      instanceDir: d.paths.instanceDir,
      releaseState: d.releaseState,
      pinned: d.pinned,
      fetch: d.fetch,
      log: d.logger.scope("updater"),
    });
    this.loadCache();
  }

  // ------------------------------------------------------------------ lifecycle
  async start(): Promise<void> {
    this.javaInstalled = (await existingJava(this.d.paths.runtimeDir)) !== null;
    this.d.auth.restore().then(() => this.refreshAccount()).catch(() => undefined);
    this.d.ms.restore().then(() => this.emitSoon()).catch(() => undefined);
    void this.refreshPublic();
    void this.refreshModpack();
    void this.checkLauncherUpdates();
    const p = this.d.pollMs ?? { publicMs: 60_000, accountMs: 30_000 };
    this.timers.push(
      setInterval(() => void this.refreshPublic(), p.publicMs),
      setInterval(() => void this.refreshAccount(), p.accountMs),
      setInterval(() => void this.checkLauncherUpdates(), 1_800_000),
      setInterval(() => this.emitSoon(), 15_000),
    );
    this.timers.forEach((t) => t.unref?.());
    this.emitSoon();
  }
  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.abort?.abort();
    this.gameLock?.release();
  }

  // ------------------------------------------------------------------ cache
  private loadCache(): void {
    try {
      const j = JSON.parse(fs.readFileSync(this.cacheFile, "utf8")) as { public?: PublicResponse };
      if (j.public) this.publicData = j.public;
    } catch {
      /* none */
    }
  }
  private saveCache(): void {
    try {
      atomicWriteFileSync(this.cacheFile, JSON.stringify({ public: this.publicData }), 0o600);
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------ polling
  async refreshPublic(): Promise<void> {
    try {
      const { data, serverDateMs } = await fetchPublic(this.d.fetch);
      this.publicData = data;
      if (serverDateMs) this.serverOffsetMs = serverDateMs - Date.now();
      this.offline = false;
      this.newsOffline = false;
      this.saveCache();
    } catch (e) {
      this.offline = true;
      this.newsOffline = true;
      this.log.warn("public overview unavailable", (e as Error).message);
    }
    this.emitSoon();
  }

  async refreshAccount(): Promise<void> {
    if (!this.d.auth.isSignedIn) {
      this.me = null;
      this.status = null;
      this.emitSoon();
      return;
    }
    try {
      const [me, status] = await Promise.all([fetchMe(this.d.auth), fetchStatus(this.d.auth)]);
      this.me = me;
      this.status = status;
      this.offline = false;
      if (status.minLauncherVersion && compareSemver(status.minLauncherVersion, this.d.appVersion) > 0) this.launcherUpdateRequired = true;
    } catch (e) {
      if (e instanceof AuthError && (e.code === "invalid_grant" || e.code === "not_signed_in")) {
        this.me = null;
        this.status = null;
      } else {
        this.offline = true;
        this.log.warn("account refresh failed", (e as Error).message);
      }
    }
    this.emitSoon();
  }

  async refreshModpack(): Promise<void> {
    if (this.busy === "launch" || this.busy === "repair") return;
    const channel = this.d.settings.get().channel;
    const r: CheckStatus = await this.updater.check(channel);
    switch (r.status) {
      case "rejected":
        this.modpackStatus = "rejected";
        this.pending = null;
        this.log.warn("modpack manifest rejected", r.errors.join("; "));
        if (this.d.hasPinnedKeys || !r.errors.some((e) => /not a pinned release key/.test(e))) {
          this.setError({ id: "signature", message: "The update could not be verified, so it was not installed. Try again later; if this keeps happening, tell us on Discord.", action: { id: "resume", label: "Try again" } });
        }
        break;
      case "offline":
        this.modpackStatus = r.installed ? "offline" : "unknown";
        break;
      case "expired":
        this.modpackStatus = r.installed ? "expired" : "rejected";
        break;
      default:
        this.pending = { manifest: r.manifest, sha: r.verify.manifestSha256, channel };
        this.modpackStatus = r.status;
        this.modpackSize = this.estimateDownload(r.manifest);
        if (r.manifest.minLauncherVersion && compareSemver(this.d.appVersion, r.manifest.minLauncherVersion) < 0) {
          this.launcherUpdateRequired = true;
        }
    }
    this.emitSoon();
  }

  private estimateDownload(m: Manifest): number {
    const installed = this.updater.readInstalled();
    const preset = this.d.settings.get().preset;
    return m.files.filter((f) => wantsFile(f, preset) && installed?.files[f.path]?.sha256 !== f.sha256).reduce((n, f) => n + f.size, 0);
  }

  // ------------------------------------------------------------------ progress
  private setProgress(kind: ProgressView["kind"], label: string, received = 0, total = 0, indeterminate = false): void {
    const now = Date.now();
    this.samples.push({ t: now, b: received });
    this.samples = this.samples.filter((s) => now - s.t <= 4000);
    let speed: number | null = null;
    if (this.samples.length >= 2) {
      const a = this.samples[0]!;
      const b = this.samples[this.samples.length - 1]!;
      if (b.t > a.t && b.b >= a.b) speed = ((b.b - a.b) / (b.t - a.t)) * 1000;
    }
    this.progress = { kind, label, received, total, speedBps: speed, indeterminate };
    this.emitSoon();
  }
  private clearProgress(): void {
    this.progress = idleProgress;
    this.samples = [];
    this.emitSoon();
  }
  private xferLine(prefix: string, received: number, total: number, speed: number | null): string {
    let s = `${prefix} · ${mb(received)} of ${mb(total)} MB`;
    if (speed && speed > 1024) s += ` · ${(speed / 1048576).toFixed(1)} MB/s`;
    if (speed && speed > 1024 && total > received) s += ` · ${fmtEta((total - received) / speed)}`;
    return s;
  }

  // ------------------------------------------------------------------ errors
  private setError(e: ErrorView | null): void {
    this.error = e;
    this.emitSoon();
  }
  dismissError(): void {
    this.error = null;
    this.emitSoon();
  }
  private failure(e: unknown, fallback: string): void {
    const msg = e instanceof Error ? e.message : String(e);
    this.log.error("operation failed", msg);
    if (this.abort?.signal.aborted) return;
    if (/ENOSPC|no space/i.test(msg)) {
      this.setError({ id: "disk", message: "Not enough disk space. Free up 1.2 GB and try again.", action: { id: "open-folder", label: "Open game folder" } });
    } else if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network|EAI_AGAIN|UND_ERR/i.test(msg)) {
      this.offline = true;
      this.setError({ id: "download", message: "The download stopped. Nothing is lost; it will pick up where it left off.", action: { id: "resume", label: "Resume" } });
    } else if (/sha256|hash|checksum|mismatch/i.test(msg)) {
      this.setError({ id: "files", message: "Some game files were changed or damaged. They need to be downloaded again.", action: { id: "repair", label: "Repair" } });
    } else {
      this.setError({ id: "unknown", message: fallback, action: { id: "copy-details", label: "Copy details" } });
    }
  }

  // ------------------------------------------------------------------ actions
  async primaryAction(): Promise<void> {
    const s = this.snapshot();
    this.dismissError();
    switch (s.primary.action) {
      case "sign-in":
        return this.signIn();
      case "register":
        await this.openTarget("register");
        return;
      case "link-discord":
        await this.openTarget("link-discord");
        return;
      case "join-discord":
        await this.openTarget("discord");
        return;
      case "install":
      case "update":
        return this.installOrUpdate(true);
      case "play":
        return this.play();
      case "restart-to-update":
        return this.installLauncherUpdate();
      default:
        return;
    }
  }

  async signIn(): Promise<void> {
    try {
      this.blocked = null;
      const p = this.d.auth.signIn();
      this.emitSoon();
      await p;
      await this.refreshAccount();
    } catch (e) {
      if (e instanceof AuthError && e.code === "cancelled") {
        this.emitSoon();
        return;
      }
      this.setError({ id: "signin", message: "Sign-in was not finished.", action: { id: "sign-in", label: "Sign in" } });
    }
    this.emitSoon();
  }

  async reopenBrowser(): Promise<void> {
    await this.d.auth.reopenBrowser?.();
  }

  async signOut(): Promise<void> {
    await this.d.auth.logout();
    this.me = null;
    this.status = null;
    this.blocked = null;
    this.emitSoon();
  }

  cancel(): void {
    if (this.d.auth.current === "waiting_browser") this.d.auth.cancelSignIn();
    this.abort?.abort();
  }

  async openTarget(target: OpenTarget, p?: string): Promise<boolean> {
    let url: string;
    switch (target) {
      case "discord":
        url = DISCORD_INVITE_URL;
        break;
      case "site":
      case "details":
        url = `${SITE_ORIGIN}/deserted-islands`;
        break;
      case "account":
      case "link-discord":
        url = `${SITE_ORIGIN}/dashboard`;
        break;
      case "register":
        url = `${SITE_ORIGIN}/deserted-islands#register`;
        break;
      case "privacy":
        url = `${SITE_ORIGIN}/privacy`;
        break;
      case "news-post":
        url = `${SITE_ORIGIN}/deserted-islands${p && /^\/[A-Za-z0-9/_.\-?=&%]*$/.test(p) ? p : ""}`;
        break;
    }
    return this.d.shell.openExternal(url);
  }

  async recheck(): Promise<void> {
    this.blocked = null;
    this.dismissError();
    await Promise.all([this.refreshAccount(), this.refreshPublic(), this.refreshModpack()]);
  }

  // ------------------------------------------------------------------ install / update
  private presetNow(): PresetId {
    return this.d.settings.get().preset;
  }

  async installOrUpdate(thenPlay: boolean): Promise<void> {
    if (this.busy !== "none") return;
    this.busy = "install";
    this.abort = new AbortController();
    const signal = this.abort.signal;
    try {
      await this.refreshModpack();
      if (!this.pending) {
        if (this.modpackStatus === "rejected") throw new Error("manifest rejected");
        throw new Error("network: the release manifest is not reachable");
      }
      const { manifest, sha, channel } = this.pending;

      this.setProgress("java", "Installing Java 21", 0, 0, true);
      await ensureJava({
        runtimeDir: this.d.paths.runtimeDir,
        fetch: this.d.fetch,
        pinned: this.d.pinned,
        releaseState: this.d.releaseState,
        channel,
        log: this.d.logger.scope("java"),
        signal,
        onProgress: (p) =>
          this.setProgress(
            "java",
            p.phase === "downloading" ? this.xferLine("Installing Java 21", p.receivedBytes, p.totalBytes, this.progress.speedBps) : `Installing Java 21 · ${p.phase}`,
            p.receivedBytes,
            p.totalBytes,
          ),
      });
      this.javaInstalled = true;

      if (!isMinecraftInstalled(this.d.paths.instanceDir, MINECRAFT_VERSION, manifest.fabricLoader)) {
        const modCount = manifest.files.filter((f) => f.path.startsWith("mods/") && wantsFile(f, this.presetNow())).length;
        await installMinecraft({
          root: this.d.paths.instanceDir,
          minecraft: MINECRAFT_VERSION,
          fabricLoader: manifest.fabricLoader,
          signal,
          log: this.d.logger.scope("minecraft"),
          onProgress: (p) =>
            this.setProgress(
              "minecraft",
              this.xferLine(`Installing Minecraft ${MINECRAFT_VERSION} and ${modCount} mods`, p.receivedBytes, p.totalBytes, this.progress.speedBps),
              p.receivedBytes,
              p.totalBytes,
              p.totalBytes === 0,
            ),
        });
      }

      this.setProgress("modpack", "Verifying the modpack signature", 0, 0, true);
      const preset = this.presetNow();
      const res = await this.updater.apply(manifest, sha, channel, preset, {
        signal,
        onProgress: (p) => {
          if (p.phase === "verifying") this.setProgress("verify", `Checking ${p.files.toLocaleString("en-US")} files`, p.receivedBytes, p.totalBytes);
          else this.setProgress("modpack", this.xferLine("Downloading modpack", p.receivedBytes, p.totalBytes, this.progress.speedBps), p.receivedBytes, p.totalBytes);
        },
      });
      if (res.status === "deferred") {
        this.deferredUpdate = true;
        this.log.info("update deferred: the game is running");
      } else {
        this.deferredUpdate = false;
        await this.updater.applyPresetOverlay(preset, manifest.version);
        this.modpackStatus = "up-to-date";
      }
      this.clearProgress();
      this.busy = "none";
      await this.refreshModpack();
      if (thenPlay && !signal.aborted && res.status !== "deferred") await this.play();
    } catch (e) {
      this.clearProgress();
      this.busy = "none";
      this.failure(e, "Something went wrong and the launcher does not know what.");
    } finally {
      this.busy = "none";
      this.abort = null;
      this.emitSoon();
    }
  }

  // ------------------------------------------------------------------ repair
  async repair(): Promise<void> {
    if (this.busy !== "none" || this.game) return;
    this.busy = "repair";
    this.abort = new AbortController();
    const signal = this.abort.signal;
    try {
      this.setProgress("verify", "Checking files", 0, 0, true);
      this.busy = "none";
      await this.refreshModpack();
      this.busy = "repair";
      if (!this.pending) throw new Error("network: the release manifest is not reachable");
      const { manifest, sha, channel } = this.pending;
      await ensureJava({ runtimeDir: this.d.paths.runtimeDir, fetch: this.d.fetch, pinned: this.d.pinned, releaseState: this.d.releaseState, channel, log: this.d.logger.scope("java"), signal });
      this.javaInstalled = true;
      await repairMinecraft({
        root: this.d.paths.instanceDir,
        minecraft: MINECRAFT_VERSION,
        fabricLoader: manifest.fabricLoader,
        signal,
        log: this.d.logger.scope("minecraft"),
        onProgress: (p) => this.setProgress("minecraft", this.xferLine("Repairing Minecraft", p.receivedBytes, p.totalBytes, this.progress.speedBps), p.receivedBytes, p.totalBytes, p.totalBytes === 0),
      });
      const preset = this.presetNow();
      const res = await this.updater.apply(manifest, sha, channel, preset, {
        repair: true,
        signal,
        onProgress: (p) =>
          this.setProgress(p.phase === "verifying" ? "verify" : "modpack", this.xferLine("Repairing modpack", p.receivedBytes, p.totalBytes, this.progress.speedBps), p.receivedBytes, p.totalBytes),
      });
      if (res.status === "deferred") this.deferredUpdate = true;
      else await this.updater.applyPresetOverlay(preset, manifest.version);
      await this.updater.quarantineUnmanagedMods();
    } catch (e) {
      this.failure(e, "Some game files were changed or damaged. They need to be downloaded again.");
    } finally {
      this.clearProgress();
      this.busy = "none";
      this.abort = null;
      await this.refreshModpack();
    }
  }

  async reinstallJava(): Promise<void> {
    if (this.busy !== "none") return;
    await fs.promises.rm(path.join(this.d.paths.runtimeDir, "java-21"), { recursive: true, force: true });
    this.javaInstalled = false;
    this.emitSoon();
    await this.installOrUpdate(false);
  }

  // ------------------------------------------------------------------ play
  async play(): Promise<void> {
    if (this.busy === "launch" || this.game) return;
    const s = this.snapshot();
    if (s.primary.action === "update" || s.primary.action === "install") return this.installOrUpdate(true);
    this.busy = "launch";
    this.blocked = null;
    this.setProgress("launch", "Asking the server for a place", 0, 0, true);
    try {
      const settings = this.d.settings.get();
      await this.d.auth.getAccessToken(); // throws not_signed_in; the token never leaves main
      const installed = this.updater.readInstalled();
      if (!installed) throw new Error("not installed");
      const javaPath = await existingJava(this.d.paths.runtimeDir);
      if (!javaPath) {
        this.javaInstalled = false;
        this.setError({ id: "java", message: "Java could not be started. The launcher can reinstall it.", action: { id: "reinstall-java", label: "Reinstall Java" } });
        return;
      }
      await this.updater.quarantineUnmanagedMods();
      const bad = await this.updater.verifyInstalled();
      if (bad.length > 0) {
        this.log.warn("installed files changed or missing", bad.slice(0, 5).join(", "));
        this.setError({ id: "files", message: "Some game files were changed or damaged. They need to be downloaded again.", action: { id: "repair", label: "Repair" } });
        return;
      }
      if (installed.preset !== settings.preset) {
        // The preset changed in Settings: re-select files and overlay before launching.
        this.busy = "none";
        this.clearProgress();
        return this.installOrUpdate(true);
      }
      const versionId = installedVersionId(this.d.paths.instanceDir, MINECRAFT_VERSION, installed.fabricLoader) ?? fabricVersionId(MINECRAFT_VERSION, installed.fabricLoader);
      const serverId = this.status?.season?.serverId ?? this.me?.season?.serverId ?? SERVER_ID_DEFAULT;
      const rawAddress = this.status?.season?.serverAddress ?? SERVER_ADDRESS_DEFAULT;
      // L-2: Allow only verified NightBeam hostnames or VPS IPv4 with explicit port.
      const serverAddress = /^(?:(?:[a-z0-9-]+\.)*nightbeam\.dev|51\.83\.4\.21):[0-9]{1,5}$/i.test(rawAddress)
        ? rawAddress
        : SERVER_ADDRESS_DEFAULT;

      let profile: { name: string; uuid: string };
      if (settings.profileMode === "microsoft") {
        if (!this.d.ms.profile) {
          this.setError({ id: "ms", message: "Sign in with Microsoft in Settings, or switch to the NightBeam Community profile.", action: null });
          return;
        }
        profile = this.d.ms.profile;
      } else {
        // Display only: Velocity always assigns the authoritative server identity from the signed grant.
        profile = { name: this.me?.eventUsername ?? "NightBeam", uuid: this.me?.eventUuid ?? "00000000-0000-5000-8000-000000000000" };
      }

      this.gameLock = this.updater.lock.acquire("game");
      const requester = createGrantRequester(this.d.auth, { serverId, modpackVersion: installed.version, launcherVersion: this.d.appVersion });
      const onGrant = (r: GrantResult) => {
        if (r.ok) return;
        const info = describeGrantCode(r.code);
        const actionMap: Partial<Record<typeof info.action, PrimaryActionId>> = {
          "sign-in": "sign-in",
          "join-discord": "join-discord",
          register: "register",
          "link-discord": "link-discord",
          update: "update",
        };
        const mapped = actionMap[info.action];
        if (mapped) this.blocked = { action: mapped, line: info.message };
        this.setError({
          id: `grant-${r.code}`,
          message: info.message,
          action: info.action === "recheck" ? { id: "recheck", label: "Recheck" } : info.action === "sign-in" ? { id: "sign-in", label: "Sign in" } : null,
        });
      };

      this.game = await launchGame({
        root: this.d.paths.instanceDir,
        versionId,
        javaPath,
        ramMiB: effectiveRamMiB(settings.ramMiB, this.d.machine().totalMem),
        profile,
        serverId,
        serverAddress,
        modpackVersion: installed.version,
        fullscreen: settings.fullscreen,
        requestGrant: requester,
        onGrantResult: onGrant,
        log: this.d.logger.scope("broker"),
        onLog: (t) => this.d.logger.game(t),
        onReady: () => {
          this.gameReady = true;
          this.emitSoon();
        },
        onExit: (e) => {
          this.log.info("game exited", `code=${e.code} signal=${e.signal}`);
          this.game = null;
          this.gameReady = false;
          this.gameLock?.release();
          this.gameLock = null;
          this.d.onGameLifecycle?.("exited");
          if (e.diagnosis) {
            const a = e.diagnosis.action;
            this.setError({
              id: e.diagnosis.id,
              message: e.diagnosis.message,
              action:
                a === "reinstall-java"
                  ? { id: "reinstall-java", label: "Reinstall Java" }
                  : a === "repair"
                    ? { id: "repair", label: "Repair" }
                    : a === "lower-preset"
                      ? { id: "lower-preset", label: "Use Performance" }
                      : a === "open-logs"
                        ? { id: "open-logs", label: "Open logs" }
                        : null,
            });
          }
          void this.refreshModpack().then(() => this.refreshAccount());
        },
      });
      this.d.onGameLifecycle?.("started");
      this.clearProgress();
    } catch (e) {
      this.gameLock?.release();
      this.gameLock = null;
      this.clearProgress();
      if (e instanceof AuthError && e.code === "not_signed_in") {
        this.setError({ id: "signed-out", message: "You have been signed out. Sign in again to play.", action: { id: "sign-in", label: "Sign in" } });
      } else {
        this.failure(e, "Minecraft could not be started.");
      }
    } finally {
      this.busy = "none";
      this.emitSoon();
    }
  }

  lowerPreset(): void {
    this.d.settings.patch({ preset: "performance" });
    this.emitSoon();
  }

  // ------------------------------------------------------------------ settings & misc
  patchSettings(p: Partial<SettingsView>): SettingsView {
    const next = this.d.settings.patch(p);
    this.d.updatePort?.configure(next.channel);
    if (p.channel !== undefined || p.preset !== undefined) void this.refreshModpack();
    this.emitSoon();
    return next;
  }

  async microsoftLogin(): Promise<void> {
    if (this.msBusy) return;
    this.msBusy = true;
    this.emitSoon();
    try {
      await this.d.ms.login();
    } catch (e) {
      this.setError({ id: "ms", message: redact((e as Error).message), action: null });
    } finally {
      this.msBusy = false;
      this.msDevice = null;
      this.emitSoon();
    }
  }
  setMsDeviceCode(c: { userCode: string; verificationUri: string } | null): void {
    this.msDevice = c;
    this.emitSoon();
  }
  microsoftLogout(): void {
    this.d.ms.cancel();
    this.d.ms.logout();
    this.emitSoon();
  }

  diagnosticsText(): string {
    const s = this.snapshot();
    return redact(
      [
        `NightBeam Deserted Islands launcher ${s.appVersion} (${s.platform})`,
        `Auth: ${s.auth.state}${s.auth.persistent ? "" : " (session only)"} · Modpack: ${s.modpack.installed ?? "none"} (${s.modpack.status})`,
        `Minecraft ${s.minecraft.version} installed: ${s.minecraft.installed} · Java managed: ${s.java.installed}`,
        `Preset ${s.settings.preset} · RAM ${s.settings.ramMiB} MiB · Channel ${s.settings.channel}`,
        `Release keys pinned: ${s.releaseKeysPinned} · Authenticode: ${s.authenticodeSigned ? "signed" : "unsigned build"}`,
        "",
        this.d.logger.dump(200),
      ].join("\n"),
    );
  }

  // ------------------------------------------------------------------ launcher self-update
  async checkLauncherUpdates(autoApply = true): Promise<void> {
    if (this.launcherUpdate.status === "downloading" || this.launcherUpdate.status === "ready") return;
    this.launcherUpdate = { status: "checking", version: null, percent: null, message: null };
    this.emitSoon();
    const r = await checkLauncherUpdate(
      { fetch: this.d.fetch, pinned: this.d.pinned, releaseState: this.d.releaseState, currentVersion: this.d.appVersion },
      this.d.settings.get().channel,
    );
    if (r.status === "available" && r.yml) {
      this.pendingLauncherUpdate = { version: r.version, sha512Base64: r.yml.sha512 };
      this.launcherUpdate = { status: "available", version: r.version, percent: null, message: null };
      this.emitSoon();
      if (autoApply && this.d.updatePort) {
        this.log.info("auto-downloading verified launcher update", `v${r.version}`);
        void this.downloadLauncherUpdate(true);
      }
      return;
    } else if (r.status === "none") {
      this.pendingLauncherUpdate = null;
      this.launcherUpdate = { status: "idle", version: null, percent: null, message: r.reason };
    } else if (r.status === "rejected") {
      this.pendingLauncherUpdate = null;
      this.launcherUpdate = { status: "error", version: null, percent: null, message: "The launcher update could not be verified, so it was not installed." };
    } else {
      this.pendingLauncherUpdate = null;
      this.launcherUpdate = { status: "error", version: null, percent: null, message: "The launcher could not check for updates." };
    }
    this.emitSoon();
  }

  async downloadLauncherUpdate(autoInstall = false): Promise<void> {
    if (!this.d.updatePort || this.launcherUpdate.status !== "available" || !this.pendingLauncherUpdate) return;
    const expected = this.pendingLauncherUpdate;
    const v = expected.version;
    this.launcherUpdate = { status: "downloading", version: v, percent: 0, message: null };
    this.emitSoon();
    try {
      this.d.updatePort.configure(this.d.settings.get().channel);
      await this.d.updatePort.download(expected, (percent) => {
        this.launcherUpdate = { status: "downloading", version: v, percent, message: null };
        this.emitSoon();
      });
      this.launcherUpdate = {
        status: "ready",
        version: v,
        percent: 100,
        message: autoInstall && !this.game ? "Verified — restarting to apply update…" : null,
      };
      this.emitSoon();
      if (autoInstall && !this.game && this.busy === "none") {
        const timer = setTimeout(() => {
          if (!this.game && this.busy === "none" && this.launcherUpdate.status === "ready") {
            this.log.info("auto-applying verified launcher update", `v${v}`);
            void this.installLauncherUpdate();
          }
        }, 2500);
        timer.unref?.();
      }
      return;
    } catch (e) {
      this.log.warn("launcher update download failed", (e as Error).message);
      this.launcherUpdate = { status: "error", version: v, percent: null, message: "The launcher update was not installed. Nothing was changed." };
    }
    this.emitSoon();
  }

  async installLauncherUpdate(): Promise<void> {
    if (this.launcherUpdate.status !== "ready" || this.game) return; // never while Minecraft is running
    this.d.updatePort?.quitAndInstall();
  }

  // ------------------------------------------------------------------ closing
  requestClose(): "close" | "ask" {
    if (this.game) {
      this.closing = "playing";
      this.emitSoon();
      return "ask";
    }
    if (this.busy === "install" || this.busy === "repair") {
      this.closing = "downloading";
      this.emitSoon();
      return "ask";
    }
    return "close";
  }
  resolveClose(): void {
    this.closing = "none";
    this.emitSoon();
  }
  abortDownloads(): void {
    this.abort?.abort();
  }
  get gameRunning(): boolean {
    return this.game !== null;
  }

  // ------------------------------------------------------------------ state
  private scheduleInput(): ScheduleInput {
    const p = this.publicData;
    const events = (p?.schedule ?? []).slice().sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    return {
      seasonStartsAt: p?.season?.startsAt ?? null,
      seasonEndsAt: p?.season?.endsAt ?? null,
      seasonStatus: this.status?.season?.status ?? p?.season?.status ?? null,
      seasonName: p?.season?.name ?? null,
      serverEvents: events.map((e) => ({ title: e.title, startsAt: e.startsAt, description: e.description ?? null })),
    };
  }

  snapshot(): LauncherState {
    const now = Date.now() + this.serverOffsetMs;
    const input = this.scheduleInput();
    const settings = this.d.settings.get();
    const m = this.d.machine();
    const home = buildHome(input, now, 0);
    home.lightsLit = home.day !== null && home.day >= 2 ? 4 : 0;
    const installed = this.updater.readInstalled();
    const me = this.me;
    const account = me
      ? {
          displayName: me.user.displayName ?? null,
          eventUsername: me.eventUsername ?? null,
          eventUuid: me.eventUuid ?? null,
          registrationStatus: me.registration?.status ?? null,
          role: me.registration?.role ?? null,
          discord: me.discordStatus,
        }
      : null;
    const st = this.status;
    const server = {
      online: st ? (st.onlineCount !== null && st.onlineCount !== undefined ? true : null) : null,
      players: st?.onlineCount ?? null,
      serverAddress: st?.season?.serverAddress ?? SERVER_ADDRESS_DEFAULT,
      serverId: st?.season?.serverId ?? SERVER_ID_DEFAULT,
      seasonStatus: st?.season?.status ?? this.publicData?.season?.status ?? null,
      joinOpen: st ? (st.joinOpen ?? null) : null,
      seasonName: st?.season?.name ?? this.publicData?.season?.name ?? null,
      startsAt: this.publicData?.season?.startsAt ?? null,
    };
    const modpack = {
      installed: installed?.version ?? null,
      available: this.pending?.manifest.version ?? null,
      status: this.modpackStatus,
      sizeBytes: this.modpackSize,
    };
    const mcInstalled = installed ? isMinecraftInstalled(this.d.paths.instanceDir, MINECRAFT_VERSION, installed.fabricLoader) : false;
    const primary = computePrimary({
      auth: this.d.auth.current,
      account,
      server,
      modpack,
      minecraftInstalled: mcInstalled,
      javaInstalled: this.javaInstalled,
      progress: this.progress,
      game: { running: this.game !== null, ready: this.gameReady },
      launching: this.busy === "launch",
      launcherUpdate: this.launcherUpdate,
      launcherUpdateRequired: this.launcherUpdateRequired,
      offline: this.offline,
      registrationOpen: me?.season?.registrationOpen ?? this.publicData?.season?.registrationOpen ?? null,
      hasStatus: st !== null,
      deferredUpdate: this.deferredUpdate,
      blockedReason: this.blocked,
    });
    const news = buildNews((this.publicData?.announcements ?? []).map((a) => ({ id: a.id, title: a.title, bodyMd: a.bodyMd, publishedAt: a.publishedAt, pinned: a.pinned })));
    return {
      appVersion: this.d.appVersion,
      platform: this.d.platform,
      releaseKeysPinned: this.d.hasPinnedKeys,
      authenticodeSigned: this.d.authenticodeSigned,
      auth: { state: this.d.auth.current, persistent: !this.d.auth.ephemeralOnly },
      account,
      server,
      home,
      events: buildEvents(input, now),
      news,
      newsOffline: this.newsOffline,
      modpack,
      minecraft: { installed: mcInstalled, version: MINECRAFT_VERSION },
      java: { installed: this.javaInstalled, managed: true },
      progress: this.progress,
      primary,
      game: { running: this.game !== null, ready: this.gameReady },
      launcherUpdate: this.launcherUpdate,
      error: this.error,
      settings,
      recommended: { ramMiB: recommendedRamMiB(m.totalMem), preset: recommendPreset(m.totalMem, m.cpus), totalMemBytes: m.totalMem, cpuCores: m.cpus },
      microsoft: { configured: this.d.ms.configured, signedIn: this.d.ms.profile !== null, name: this.d.ms.profile?.name ?? null, deviceCode: this.msDevice, busy: this.msBusy },
      paths: { instanceDir: this.d.paths.instanceDir, logsDir: this.d.paths.logsDir },
      offline: this.offline,
      deferredUpdate: this.deferredUpdate,
      closing: this.closing,
    };
  }

  emitSoon(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      try {
        this.d.emit(this.snapshot());
      } catch (e) {
        this.log.warn("state emit failed", (e as Error).message);
      }
    }, 40);
  }
}
