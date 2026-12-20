import fs from "node:fs";
import path from "node:path";

export type LockPurpose = "game" | "update";

export class LockHeldError extends Error {
  constructor(
    readonly purpose: LockPurpose | "unknown",
    readonly pid: number | null,
  ) {
    super(`instance is locked (${purpose}${pid ? `, pid ${pid}` : ""})`);
    this.name = "LockHeldError";
  }
}

export interface LockHandle {
  readonly purpose: LockPurpose;
  release(): void;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * `<instance>/.nb-lock` (section 3.6.3 rule 7). Created with O_EXCL so only one holder can exist.
 * The launcher holds it for the whole lifetime of the game process; an update takes it for the
 * duration of the swap. A lock left behind by a dead process is stale and is reclaimed.
 */
export class InstanceLock {
  readonly file: string;
  private held: LockPurpose | null = null;
  constructor(instanceDir: string) {
    this.file = path.join(instanceDir, ".nb-lock");
  }

  /** True when some live holder (this process or another) has the lock. */
  isHeld(): boolean {
    if (this.held) return true;
    return this.readHolder() !== null;
  }

  private readHolder(): { pid: number; purpose: LockPurpose | "unknown" } | null {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      return null;
    }
    try {
      const j = JSON.parse(raw) as { pid?: number; purpose?: string };
      const pid = Number(j.pid);
      if (!pidAlive(pid)) return null;
      return { pid, purpose: j.purpose === "game" || j.purpose === "update" ? j.purpose : "unknown" };
    } catch {
      return null;
    }
  }

  acquire(purpose: LockPurpose): LockHandle {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(this.file, "wx", 0o600);
        try {
          fs.writeSync(fd, JSON.stringify({ pid: process.pid, purpose, at: new Date().toISOString() }));
        } finally {
          fs.closeSync(fd);
        }
        this.held = purpose;
        let released = false;
        return {
          purpose,
          release: () => {
            if (released) return;
            released = true;
            this.held = null;
            try {
              fs.rmSync(this.file, { force: true });
            } catch {
              /* ignore */
            }
          },
        };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        const holder = this.held ? { pid: process.pid, purpose: this.held } : this.readHolder();
        if (holder) throw new LockHeldError(holder.purpose, holder.pid);
        // stale: owner died. Reclaim.
        try {
          fs.rmSync(this.file, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
    throw new LockHeldError("unknown", null);
  }
}
