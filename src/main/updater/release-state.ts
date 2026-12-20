import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "../auth/token-store";
import type { LastAccepted } from "./manifest";

interface Entry extends LastAccepted {
  version: string;
  acceptedAt: string;
}
interface FileShape {
  schema: 1;
  entries: Record<string, Entry>;
}

/** `<userData>/state/release-state.json`: highest accepted `sequence` per (kind, channel). */
export class ReleaseState {
  constructor(private readonly file: string) {}

  private read(): FileShape {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as FileShape;
      if (parsed && parsed.schema === 1 && typeof parsed.entries === "object" && parsed.entries) return parsed;
    } catch {
      /* missing or corrupt */
    }
    return { schema: 1, entries: {} };
  }

  get(kind: string, channel: string): LastAccepted | null {
    const e = this.read().entries[`${kind}:${channel}`];
    if (!e || !Number.isInteger(e.sequence) || typeof e.manifestSha256 !== "string") return null;
    return { sequence: e.sequence, manifestSha256: e.manifestSha256 };
  }

  /** Only moves forward: a lower sequence is ignored. */
  commit(kind: string, channel: string, entry: { sequence: number; manifestSha256: string; version: string }): void {
    const data = this.read();
    const key = `${kind}:${channel}`;
    const prev = data.entries[key];
    if (prev && prev.sequence > entry.sequence) return;
    data.entries[key] = { ...entry, acceptedAt: new Date().toISOString() };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    atomicWriteFileSync(this.file, JSON.stringify(data, null, 2), 0o600);
  }
}
