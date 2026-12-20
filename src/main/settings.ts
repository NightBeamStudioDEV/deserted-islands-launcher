import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { RAM_MAX_MIB, RAM_MIN_MIB } from "../shared/constants";
import { atomicWriteFileSync } from "./auth/token-store";
import { recommendPreset, recommendedRamMiB } from "./minecraft/presets";

export const settingsSchema = z
  .object({
    ramMiB: z.number().int().min(RAM_MIN_MIB).max(RAM_MAX_MIB),
    preset: z.enum(["performance", "balanced", "cinematic"]),
    channel: z.enum(["stable", "beta"]),
    profileMode: z.enum(["community", "microsoft"]),
    reduceMotion: z.boolean(),
    closeLauncherWhilePlaying: z.boolean(),
    fullscreen: z.boolean(),
  })
  .strict();
export type Settings = z.infer<typeof settingsSchema>;

export const settingsPatchSchema = settingsSchema.partial().strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export function defaultSettings(): Settings {
  return {
    ramMiB: recommendedRamMiB(),
    preset: recommendPreset(),
    channel: "stable",
    profileMode: "community",
    reduceMotion: false,
    closeLauncherWhilePlaying: false,
    fullscreen: false,
  };
}

export class SettingsStore {
  private cache: Settings;
  constructor(private readonly file: string) {
    this.cache = this.load();
  }
  private load(): Settings {
    const defaults = defaultSettings();
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, unknown>;
      const merged = settingsSchema.safeParse({ ...defaults, ...raw });
      if (merged.success) return merged.data;
    } catch {
      /* first run or corrupt */
    }
    return defaults;
  }
  get(): Settings {
    return { ...this.cache };
  }
  patch(p: SettingsPatch): Settings {
    const next = settingsSchema.parse({ ...this.cache, ...p });
    this.cache = next;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    atomicWriteFileSync(this.file, JSON.stringify(next, null, 2), 0o600);
    return this.get();
  }
}
