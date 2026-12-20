import os from "node:os";
import { RAM_MAX_MIB, RAM_MIN_MIB } from "../../shared/constants";
import type { PresetId } from "../updater/modpack-updater";

const GiB = 1024 ** 3;

/** Auto-selects `performance` on weaker hardware; Cinematic (shaders) is never picked automatically. */
export function recommendPreset(totalMemBytes = os.totalmem(), cpuCores = os.cpus().length): PresetId {
  if (totalMemBytes < 12 * GiB || cpuCores < 4) return "performance";
  return "balanced";
}

/** Rounded to 512 MiB, always inside the validated [2048, 16384] range and never above ~60 % of system RAM. */
export function recommendedRamMiB(totalMemBytes = os.totalmem()): number {
  const totalMiB = Math.floor(totalMemBytes / (1024 * 1024));
  const target = Math.floor((totalMiB * 0.4) / 512) * 512;
  return clampRam(Math.min(target, 8192));
}

export function clampRam(mib: number): number {
  if (!Number.isFinite(mib)) return RAM_MIN_MIB;
  return Math.max(RAM_MIN_MIB, Math.min(RAM_MAX_MIB, Math.round(mib)));
}

/** At launch time never ask the JVM for more than the machine can give. */
export function effectiveRamMiB(requested: number, totalMemBytes = os.totalmem()): number {
  const ceiling = Math.max(RAM_MIN_MIB, Math.floor(totalMemBytes / (1024 * 1024)) - 1024);
  return Math.min(clampRam(requested), ceiling);
}
