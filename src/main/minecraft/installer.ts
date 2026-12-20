// Minecraft 1.21.4 + Fabric Loader via @xmcl/installer (MIT, https://github.com/Voxelum/minecraft-launcher-core-node).
import { MinecraftFolder, Version, type ResolvedVersion } from "@xmcl/core";
import {
  ProgressTrackerMultiple,
  createDefaultNodeInstallRuntime,
  createFabricInstallWorkflow,
  executeInstallManifest,
  executeInstallWorkflow,
  getVersionList,
  resolveAssetMetadataInstallFiles,
  resolveAssetObjectInstallFiles,
  resolveLibraryInstallFiles,
  resolveMinecraftJarInstallFile,
  resolveMinecraftVersionJsonInstallFile,
  type InstallFile,
  type InstallManifest,
} from "@xmcl/installer";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "../auth/token-store";

export interface McProgress {
  phase: "metadata" | "fabric" | "game" | "libraries" | "assets";
  receivedBytes: number;
  totalBytes: number;
}

export interface McInstallOptions {
  root: string;
  minecraft: string;
  fabricLoader: string;
  signal?: AbortSignal;
  onProgress?: (p: McProgress) => void;
  log?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
}

interface Marker {
  schema: 1;
  minecraft: string;
  fabricLoader: string;
  versionId: string;
}
const markerFile = (root: string) => path.join(root, ".nb-minecraft.json");

/** The id @xmcl/installer gives the merged Fabric profile (live-verified: `1.21.4-fabric0.16.9`). */
export const fabricVersionId = (mc: string, loader: string) => `${mc}-fabric${loader}`;

/** The version id recorded by the last successful install, or null. Prefer this over recomputing a name. */
export function installedVersionId(root: string, minecraft: string, fabricLoader: string): string | null {
  try {
    const m = JSON.parse(fs.readFileSync(markerFile(root), "utf8")) as Marker;
    return m.schema === 1 && m.minecraft === minecraft && m.fabricLoader === fabricLoader && /^[A-Za-z0-9._-]{1,80}$/.test(m.versionId) ? m.versionId : null;
  } catch {
    return null;
  }
}

/** Cheap check used on every launch; `repairMinecraft` does the full hash diagnosis. */
export function isMinecraftInstalled(root: string, minecraft: string, fabricLoader: string): boolean {
  try {
    const m = JSON.parse(fs.readFileSync(markerFile(root), "utf8")) as Marker;
    if (m.schema !== 1 || m.minecraft !== minecraft || m.fabricLoader !== fabricLoader) return false;
    return fs.existsSync(path.join(root, "versions", m.versionId, `${m.versionId}.json`)) && fs.existsSync(path.join(root, "versions", minecraft, `${minecraft}.jar`));
  } catch {
    return false;
  }
}

async function downloadFiles(files: InstallFile[], opts: McInstallOptions, phase: McProgress["phase"]): Promise<void> {
  if (files.length === 0) return;
  const tracker = new ProgressTrackerMultiple();
  const runtime = createDefaultNodeInstallRuntime({ tracker, signal: opts.signal, maxConcurrency: 16 });
  const plan: InstallManifest = { schemaVersion: 1, tasks: [{ id: phase, type: "files", files }] };
  const timer = setInterval(() => opts.onProgress?.({ phase, receivedBytes: tracker.progress, totalBytes: Math.max(tracker.total, tracker.progress) }), 400);
  try {
    // executeInstallManifest validates existing files (size/checksum), skips valid ones, retries with backoff
    // and resumes partial transfers through @xmcl/file-transfer range requests.
    await executeInstallManifest(plan, runtime, { attempts: 5, signal: opts.signal });
  } finally {
    clearInterval(timer);
    opts.onProgress?.({ phase, receivedBytes: tracker.progress, totalBytes: Math.max(tracker.total, tracker.progress) });
  }
}

/** Installs (or completes) vanilla 1.21.4 + the pinned Fabric loader into `root`. Safe to re-run: valid files are skipped. */
export async function installMinecraft(opts: McInstallOptions): Promise<string> {
  const folder = MinecraftFolder.from(opts.root);
  await fs.promises.mkdir(opts.root, { recursive: true });
  opts.onProgress?.({ phase: "metadata", receivedBytes: 0, totalBytes: 0 });

  const list = await getVersionList();
  const meta = list.versions.find((v) => v.id === opts.minecraft);
  if (!meta) throw new Error(`Minecraft ${opts.minecraft} is not listed by Mojang`);
  await downloadFiles([resolveMinecraftVersionJsonInstallFile(meta, folder)], opts, "metadata");

  opts.onProgress?.({ phase: "fabric", receivedBytes: 0, totalBytes: 0 });
  const runtime = createDefaultNodeInstallRuntime({ signal: opts.signal });
  const versionId = await executeInstallWorkflow(
    createFabricInstallWorkflow({ minecraftVersion: opts.minecraft, version: opts.fabricLoader, minecraft: folder }),
    runtime,
    { signal: opts.signal },
  );

  const resolved = await Version.parse(folder, versionId);
  await installResolved(resolved, folder, opts);
  atomicWriteFileSync(markerFile(opts.root), JSON.stringify({ schema: 1, minecraft: opts.minecraft, fabricLoader: opts.fabricLoader, versionId } satisfies Marker), 0o644);
  opts.log?.info("minecraft install complete", versionId);
  return versionId;
}

async function installResolved(resolved: ResolvedVersion, folder: MinecraftFolder, opts: McInstallOptions): Promise<void> {
  const jar = resolveMinecraftJarInstallFile(resolved);
  await downloadFiles(jar ? [jar] : [], opts, "game");
  await downloadFiles(resolveLibraryInstallFiles(resolved.libraries, folder), opts, "libraries");
  await downloadFiles(resolveAssetMetadataInstallFiles(resolved, folder), opts, "assets");
  const objects = await resolveAssetObjectInstallFiles(resolved, folder);
  await downloadFiles(objects, opts, "assets");
}

/** Resolves the launch version (fabric profile merged over vanilla). */
export async function resolveLaunchVersion(root: string, versionId: string): Promise<ResolvedVersion> {
  return Version.parse(MinecraftFolder.from(root), versionId);
}

/** Repair: re-validate every library/asset by checksum and re-download what is missing or damaged. */
export async function repairMinecraft(opts: McInstallOptions): Promise<string> {
  try {
    await fs.promises.rm(markerFile(opts.root), { force: true });
  } catch {
    /* ignore */
  }
  return installMinecraft(opts);
}
