import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(enc: Buffer): string;
  getSelectedStorageBackend?(): string;
}

/** Writes via temp file + rename so an interrupted write never leaves a truncated secret file. */
export function atomicWriteFileSync(file: string, data: Buffer | string, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, "wx", mode);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/**
 * Section 3.2.6 / section 5 item 8. A secret is persisted ONLY when OS-backed encryption is
 * genuinely available. On Linux `basic_text` (no keyring: fixed hard-coded key) counts as unavailable.
 */
export class SecretFile {
  constructor(
    private readonly file: string,
    private readonly safe: SafeStorageLike,
  ) {}

  canPersist(): boolean {
    try {
      if (!this.safe.isEncryptionAvailable()) return false;
      const backend = this.safe.getSelectedStorageBackend?.();
      if (backend === "basic_text") return false;
      return true;
    } catch {
      return false;
    }
  }

  /** Returns true if persisted, false if refused (caller then keeps the secret in RAM only). */
  save(secret: string): boolean {
    if (!this.canPersist()) {
      this.clear();
      return false;
    }
    atomicWriteFileSync(this.file, this.safe.encryptString(secret), 0o600);
    return true;
  }

  load(): string | null {
    if (!this.canPersist()) return null;
    try {
      return this.safe.decryptString(fs.readFileSync(this.file));
    } catch {
      return null;
    }
  }

  clear(): void {
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
      /* ignore */
    }
  }

  get path(): string {
    return this.file;
  }
}
