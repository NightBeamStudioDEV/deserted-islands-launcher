// Signed modpack updater (NightBeam Launcher Security Spec).
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "../auth/token-store";
import { downloadVerified, readBounded, runPool, secureFetch, sha256OfFile, type FetchLike } from "../net/http";
import { InstanceLock, LockHeldError } from "./instance-lock";
import { verifySignedManifest, type Channel, type Manifest, type ManifestFile, type PinnedKeys, type VerifyResult } from "./manifest";
import { assertNoReparsePoints, assertSafeManifestPath, resolveInside } from "./paths";
import { ReleaseState } from "./release-state";
import { RELEASES_BASE } from "../../shared/constants";

export type PresetId = "performance" | "balanced" | "cinematic";
const RANK: Record<PresetId, number> = { performance: 0, balanced: 1, cinematic: 2 };
/** Roots the modpack fully owns (swapped wholesale) vs. merged file by file. */
const DIR_OWNED = ["mods", "presets"] as const;
const FILE_LEVEL = ["config", "resourcepacks", "shaderpacks"] as const;

export interface InstanceState {
  schema: 1;
  version: string;
  sequence: number;
  manifestSha256: string;
  channel: Channel;
  preset: PresetId;
  minecraft: string;
  fabricLoader: string;
  files: Record<string, { sha256: string; size: number }>;
  overlay: { preset: PresetId; version: string } | null;
}

export type CheckStatus =
  | { status: "not-installed"; manifest: Manifest; verify: VerifyResult }
  | { status: "update-available"; manifest: Manifest; installed: InstanceState; verify: VerifyResult }
  | { status: "up-to-date"; manifest: Manifest; installed: InstanceState; verify: VerifyResult }
  | { status: "offline"; installed: InstanceState | null; reason: string }
  | { status: "expired"; installed: InstanceState | null; reason: string }
  | { status: "rejected"; errors: string[] };

export interface ApplyProgress {
  phase: "downloading" | "verifying" | "installing";
  receivedBytes: number;
  totalBytes: number;
  files: number;
  filesDone: number;
}

export type ApplyResult =
  | { status: "installed"; version: string; downloadedFiles: number }
  | { status: "unchanged"; version: string }
  | { status: "deferred"; reason: "game-running" };

export interface UpdaterDeps {
  instanceDir: string;
  releaseState: ReleaseState;
  pinned: PinnedKeys;
  fetch: FetchLike;
  now?: () => number;
  concurrency?: number;
  log?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
  /** Test seam: called between swap steps; throwing here exercises the automatic rollback. */
  hooks?: { beforeStateWrite?: () => void | Promise<void>; afterSwapStep?: (step: string) => void | Promise<void> };
  lock?: InstanceLock;
  sleep?: (ms: number) => Promise<void>;
}

export function wantsFile(f: Pick<ManifestFile, "path" | "preset">, preset: PresetId): boolean {
  if (f.path.startsWith("presets/")) return f.path.startsWith(`presets/${preset}/`);
  if (f.preset === null) return true;
  const rank = RANK[f.preset as PresetId];
  return rank !== undefined && RANK[preset] >= rank;
}

const rootOf = (p: string) => p.split("/", 1)[0]!;

async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i < 4 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        await new Promise((r) => setTimeout(r, 120 * (i + 1)));
        continue;
      }
      throw e;
    }
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.promises.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export class ModpackUpdater {
  readonly lock: InstanceLock;
  private readonly now: () => number;

  constructor(private readonly d: UpdaterDeps) {
    this.lock = d.lock ?? new InstanceLock(d.instanceDir);
    this.now = d.now ?? Date.now;
  }

  get stateFile(): string {
    return path.join(this.d.instanceDir, "instance-state.json");
  }

  readInstalled(): InstanceState | null {
    try {
      const s = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as InstanceState;
      if (s && s.schema === 1 && typeof s.version === "string" && s.files && typeof s.files === "object") return s;
    } catch {
      /* none */
    }
    return null;
  }

  private writeState(state: InstanceState): void {
    atomicWriteFileSync(this.stateFile, JSON.stringify(state, null, 2), 0o600);
  }

  // --------------------------------------------------------------------------- check

  /** Fetch + verify + sequence-check the signed manifest. Never touches the instance. */
  async check(channel: Channel, signal?: AbortSignal): Promise<CheckStatus> {
    const installed = this.readInstalled();
    const base = `${RELEASES_BASE}modpack/${channel}/`;
    let manifestBytes: Buffer;
    let sigBytes: Buffer;
    try {
      const [mRes, sRes] = await Promise.all([
        secureFetch(this.d.fetch, `${base}manifest.json`, { signal }),
        secureFetch(this.d.fetch, `${base}manifest.json.sig`, { signal }),
      ]);
      if (!mRes.ok || !sRes.ok) {
        await mRes.body?.cancel().catch(() => undefined);
        await sRes.body?.cancel().catch(() => undefined);
        return { status: "offline", installed, reason: `manifest HTTP ${mRes.status}/${sRes.status}` };
      }
      manifestBytes = await readBounded(mRes, 4 * 1024 * 1024);
      sigBytes = await readBounded(sRes, 4096);
    } catch (e) {
      return { status: "offline", installed, reason: (e as Error).message };
    }

    const lastAccepted = this.d.releaseState.get("modpack", channel);
    const common = { manifestBytes, sigBytes, pinned: this.d.pinned, expectedKind: "modpack" as const, expectedChannel: channel, now: this.now(), lastAccepted };
    let verify = verifySignedManifest(common);
    if (!verify.valid && verify.errors.length > 0 && verify.errors.every((e) => e.startsWith("manifest has expired"))) {
      // Expired: never install, but an already-installed version may still be launched offline.
      return { status: "expired", installed, reason: verify.errors[0]! };
    }
    if (!verify.valid || !verify.manifest) return { status: "rejected", errors: verify.errors };
    const manifest = verify.manifest;
    this.d.releaseState.commit("modpack", channel, { sequence: manifest.sequence, manifestSha256: verify.manifestSha256, version: manifest.version });
    verify = { ...verify };
    if (!installed) return { status: "not-installed", manifest, verify };
    const same = installed.version === manifest.version && installed.manifestSha256 === verify.manifestSha256;
    return same ? { status: "up-to-date", manifest, installed, verify } : { status: "update-available", manifest, installed, verify };
  }

  // --------------------------------------------------------------------------- verify / quarantine

  /** Hashes every installed managed file; returns the paths that are missing or changed. */
  async verifyInstalled(): Promise<string[]> {
    const s = this.readInstalled();
    if (!s) return [];
    const bad: string[] = [];
    for (const [p, meta] of Object.entries(s.files)) {
      const abs = resolveInside(this.d.instanceDir, p);
      try {
        const st = await fs.promises.lstat(abs);
        if (!st.isFile() || st.size !== meta.size || (await sha256OfFile(abs)) !== meta.sha256) bad.push(p);
      } catch {
        bad.push(p);
      }
    }
    return bad;
  }

  /**
   * Section 3.6.3 rule 8 + Owner H-2/L-1: quarantine unmanaged entries across mods/,
   * resourcepacks/, and shaderpacks/ using case-insensitive matching so unauthorized
   * mods or X-ray resource packs cannot load.
   */
  async quarantineUnmanagedMods(): Promise<string[]> {
    const state = this.readInstalled();
    const dirs = ["mods", "resourcepacks", "shaderpacks"] as const;
    const moved: string[] = [];
    for (const dirName of dirs) {
      const prefix = `${dirName}/`;
      const managed = new Set(
        Object.keys(state?.files ?? {})
          .filter((p) => p.toLowerCase().startsWith(prefix))
          .map((p) => p.slice(prefix.length).toLowerCase()),
      );
      const targetDir = path.join(this.d.instanceDir, dirName);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(targetDir, { withFileTypes: true });
      } catch {
        continue;
      }
      const qDir = path.join(this.d.instanceDir, `${dirName}.quarantine`);
      for (const e of entries) {
        if (managed.has(e.name.toLowerCase())) continue;
        await fs.promises.mkdir(qDir, { recursive: true });
        let target = path.join(qDir, e.name);
        if (await exists(target)) target = path.join(qDir, `${e.name}.${Date.now()}.${randomBytes(2).toString("hex")}`);
        await renameRetry(path.join(targetDir, e.name), target);
        moved.push(dirName === "mods" ? e.name : `${dirName}/${e.name}`);
        this.d.log?.warn(`quarantined unmanaged ${dirName} entry`, e.name);
      }
    }
    return moved;
  }

  // --------------------------------------------------------------------------- apply

  async apply(
    manifest: Manifest,
    verifiedSha256: string,
    channel: Channel,
    preset: PresetId,
    opts: { onProgress?: (p: ApplyProgress) => void; signal?: AbortSignal; repair?: boolean } = {},
  ): Promise<ApplyResult> {
    let handle;
    try {
      handle = this.lock.acquire("update");
    } catch (e) {
      if (e instanceof LockHeldError) return { status: "deferred", reason: "game-running" };
      throw e;
    }
    try {
      return await this.applyLocked(manifest, verifiedSha256, channel, preset, opts);
    } finally {
      handle.release();
    }
  }

  private async applyLocked(
    manifest: Manifest,
    verifiedSha256: string,
    channel: Channel,
    preset: PresetId,
    opts: { onProgress?: (p: ApplyProgress) => void; signal?: AbortSignal; repair?: boolean },
  ): Promise<ApplyResult> {
    const inst = this.d.instanceDir;
    await fs.promises.mkdir(inst, { recursive: true });
    const installed = this.readInstalled();
    const wanted = manifest.files.filter((f) => wantsFile(f, preset));
    // Re-assert every path (defence in depth: the manifest was verified, but this is the write path).
    for (const f of wanted) {
      assertSafeManifestPath(f.path, "modpack");
      await assertNoReparsePoints(inst, f.path);
    }

    const unchanged =
      !opts.repair &&
      installed &&
      installed.version === manifest.version &&
      installed.manifestSha256 === verifiedSha256 &&
      installed.preset === preset;
    if (unchanged && (await this.verifyInstalled()).length === 0) return { status: "unchanged", version: manifest.version };

    await this.quarantineUnmanagedMods();

    const stagingDir = path.join(inst, ".staging", `${manifest.version}-${randomBytes(4).toString("hex")}`);
    await fs.promises.mkdir(stagingDir, { recursive: true });
    let rollbackDir: string | null = null;
    const undo: Array<() => Promise<void>> = [];
    try {
      // ---- plan: which files can be reused from the live instance
      const total = wanted.reduce((n, f) => n + f.size, 0);
      let received = 0;
      let filesDone = 0;
      const progress = (phase: ApplyProgress["phase"]) =>
        opts.onProgress?.({ phase, receivedBytes: received, totalBytes: total, files: wanted.length, filesDone });

      const todo: ManifestFile[] = [];
      const reuse: ManifestFile[] = [];
      for (const f of wanted) {
        const live = resolveInside(inst, f.path);
        let ok = false;
        try {
          const st = await fs.promises.lstat(live);
          ok = st.isFile() && st.size === f.size && (await sha256OfFile(live)) === f.sha256;
        } catch {
          ok = false;
        }
        (ok ? reuse : todo).push(f);
        if (ok) {
          received += f.size;
          filesDone++;
        }
      }
      progress("downloading");

      // ---- download into staging (parallel, resumable, size capped, sha256 verified)
      await runPool(
        todo,
        this.d.concurrency ?? 4,
        async (f) => {
          const dest = resolveInside(stagingDir, f.path);
          await downloadVerified({
            fetch: this.d.fetch,
            url: f.url,
            dest,
            expectedSize: f.size,
            sha256: f.sha256,
            signal: opts.signal,
            sleep: this.d.sleep,
            onBytes: (n) => {
              received += n;
              progress("downloading");
            },
          });
          filesDone++;
          progress("downloading");
        },
        opts.signal,
      );

      // dir-owned roots are swapped wholesale, so they need the FULL wanted set in staging.
      for (const f of reuse) {
        if (!DIR_OWNED.includes(rootOf(f.path) as never)) continue;
        const dest = resolveInside(stagingDir, f.path);
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.copyFile(resolveInside(inst, f.path), dest);
        if ((await sha256OfFile(dest)) !== f.sha256) throw new Error(`reused file changed while staging: ${f.path}`);
      }
      progress("verifying");
      await fs.promises.writeFile(path.join(stagingDir, ".complete"), verifiedSha256, "utf8");

      // ---- re-check the lock invariant and ancestry immediately before touching the instance
      for (const f of wanted) await assertNoReparsePoints(inst, f.path);

      // ---- atomic swap with a reversible journal
      rollbackDir = path.join(inst, ".rollback", `${installed?.version ?? "initial"}-${randomBytes(3).toString("hex")}`);
      await fs.promises.mkdir(rollbackDir, { recursive: true });
      if (installed) await fs.promises.copyFile(this.stateFile, path.join(rollbackDir, "instance-state.json")).catch(() => undefined);
      const hook = async (step: string) => this.d.hooks?.afterSwapStep?.(step);

      for (const root of DIR_OWNED) {
        const live = path.join(inst, root);
        const staged = path.join(stagingDir, root);
        const saved = path.join(rollbackDir, root);
        const hadLive = await exists(live);
        if (hadLive) {
          await renameRetry(live, saved);
          undo.push(async () => {
            if (await exists(live)) await fs.promises.rm(live, { recursive: true, force: true });
            await renameRetry(saved, live);
          });
        }
        if (await exists(staged)) {
          await renameRetry(staged, live);
          undo.push(async () => {
            if (await exists(live)) await renameRetry(live, staged);
          });
        } else {
          await fs.promises.mkdir(live, { recursive: true });
          undo.push(async () => {
            await fs.promises.rm(live, { recursive: true, force: true });
          });
        }
        await hook(`dir:${root}`);
      }

      for (const f of todo.filter((x) => FILE_LEVEL.includes(rootOf(x.path) as never))) {
        const live = resolveInside(inst, f.path);
        const staged = resolveInside(stagingDir, f.path);
        const saved = resolveInside(rollbackDir, f.path);
        const prevHash = installed?.files[f.path]?.sha256;
        const hadLive = await exists(live);
        if (hadLive && !opts.repair && prevHash && (await sha256OfFile(live)) !== prevHash) {
          // The player edited this managed config themselves: keep their copy (personal settings).
          this.d.log?.info("preserving user-modified file", f.path);
          continue;
        }
        await fs.promises.mkdir(path.dirname(live), { recursive: true });
        if (hadLive) {
          await fs.promises.mkdir(path.dirname(saved), { recursive: true });
          await renameRetry(live, saved);
          undo.push(async () => {
            if (await exists(live)) await fs.promises.rm(live, { force: true });
            await renameRetry(saved, live);
          });
        }
        await renameRetry(staged, live);
        undo.push(async () => {
          if (await exists(live)) await fs.promises.rm(live, { force: true });
          if (hadLive && (await exists(saved))) await renameRetry(saved, live);
        });
        await hook(`file:${f.path}`);
      }

      // previously managed file-level files that the new selection no longer wants
      if (installed) {
        const wantedSet = new Set(wanted.map((f) => f.path));
        for (const [p, meta] of Object.entries(installed.files)) {
          if (wantedSet.has(p) || !FILE_LEVEL.includes(rootOf(p) as never)) continue;
          const live = resolveInside(inst, p);
          if (!(await exists(live))) continue;
          if ((await sha256OfFile(live)) !== meta.sha256) continue; // user-modified: leave alone
          const saved = resolveInside(rollbackDir, p);
          await fs.promises.mkdir(path.dirname(saved), { recursive: true });
          await renameRetry(live, saved);
          undo.push(async () => {
            await renameRetry(saved, live);
          });
        }
      }

      await this.d.hooks?.beforeStateWrite?.();
      const state: InstanceState = {
        schema: 1,
        version: manifest.version,
        sequence: manifest.sequence,
        manifestSha256: verifiedSha256,
        channel,
        preset,
        minecraft: manifest.minecraft,
        fabricLoader: manifest.fabricLoader,
        files: Object.fromEntries(wanted.map((f) => [f.path, { sha256: f.sha256, size: f.size }])),
        overlay: installed?.overlay ?? null,
      };
      this.writeState(state);

      // success: keep exactly one rollback, drop staging
      await this.pruneRollbacks(rollbackDir);
      await fs.promises.rm(stagingDir, { recursive: true, force: true });
      return { status: "installed", version: manifest.version, downloadedFiles: todo.length };
    } catch (e) {
      this.d.log?.warn("modpack update failed, rolling back", (e as Error).message);
      for (const step of undo.reverse()) {
        try {
          await step();
        } catch (re) {
          this.d.log?.warn("rollback step failed", (re as Error).message);
        }
      }
      if (rollbackDir) await fs.promises.rm(rollbackDir, { recursive: true, force: true }).catch(() => undefined);
      // Staging is kept on download failure so the next attempt resumes from `.part` files.
      if (!(e instanceof Error) || !/abort|network|fetch|HTTP|incomplete/i.test(e.message)) {
        await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      }
      throw e;
    }
  }

  private async pruneRollbacks(keep: string): Promise<void> {
    const dir = path.join(this.d.instanceDir, ".rollback");
    let names: string[] = [];
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(dir, n);
      if (path.resolve(p) !== path.resolve(keep)) await fs.promises.rm(p, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // --------------------------------------------------------------------------- preset overlay

  /**
   * Copies `presets/<preset>/options.txt` and `config/**` onto the instance. options.txt is only
   * overwritten on first install or when the preset itself changes, so player tweaks survive updates.
   */
  async applyPresetOverlay(preset: PresetId, version: string): Promise<{ optionsWritten: boolean; configWritten: number }> {
    const inst = this.d.instanceDir;
    const state = this.readInstalled();
    const overlayRoot = path.join(inst, "presets", preset);
    if (!(await exists(overlayRoot))) return { optionsWritten: false, configWritten: 0 };
    const presetChanged = !state?.overlay || state.overlay.preset !== preset;
    const versionChanged = !state?.overlay || state.overlay.version !== version;
    let optionsWritten = false;
    let configWritten = 0;

    const opt = path.join(overlayRoot, "options.txt");
    if ((presetChanged || !(await exists(path.join(inst, "options.txt")))) && (await exists(opt))) {
      const live = path.join(inst, "options.txt");
      if (await exists(live)) await fs.promises.copyFile(live, `${live}.nb-backup`);
      await assertNoReparsePoints(inst, "options.txt");
      atomicWriteFileSync(live, await fs.promises.readFile(opt), 0o644);
      optionsWritten = true;
    }
    if (presetChanged || versionChanged) {
      const cfgRoot = path.join(overlayRoot, "config");
      const walk = async (dir: string, rel: string): Promise<void> => {
        let items: fs.Dirent[] = [];
        try {
          items = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const it of items) {
          const r = rel ? `${rel}/${it.name}` : it.name;
          if (it.isDirectory()) await walk(path.join(dir, it.name), r);
          else if (it.isFile()) {
            const target = `config/${r}`;
            assertSafeManifestPath(target, "modpack");
            await assertNoReparsePoints(inst, target);
            atomicWriteFileSync(resolveInside(inst, target), await fs.promises.readFile(path.join(dir, it.name)), 0o644);
            configWritten++;
          }
        }
      };
      await walk(cfgRoot, "");
    }
    if (state) this.writeState({ ...state, overlay: { preset, version } });
    return { optionsWritten, configWritten };
  }
}
