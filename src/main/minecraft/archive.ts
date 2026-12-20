// Hostile-archive-safe extraction (NightBeam Launcher Security Spec).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { Parser } from "tar";
import { PathSafetyError, assertSafeArchiveEntryPath, resolveInside } from "../updater/paths";

export interface ExtractLimits {
  maxEntries: number;
  maxTotalBytes: number;
  maxRatio: number;
}
export const DEFAULT_LIMITS: ExtractLimits = { maxEntries: 20_000, maxTotalBytes: 1024 ** 3, maxRatio: 100 };

export class ArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveError";
  }
}

class Budget {
  entries = 0;
  total = 0;
  readonly seen = new Map<string, string>();
  constructor(readonly limits: ExtractLimits) {}
  entry(name: string): void {
    if (++this.entries > this.limits.maxEntries) throw new ArchiveError(`archive has more than ${this.limits.maxEntries} entries`);
    const key = name.toLowerCase();
    const prev = this.seen.get(key);
    if (prev !== undefined) throw new PathSafetyError(`duplicate archive entry (case-insensitive): ${name} vs ${prev}`);
    this.seen.set(key, name);
  }
  bytes(n: number): void {
    this.total += n;
    if (this.total > this.limits.maxTotalBytes) throw new ArchiveError("archive exceeds the total uncompressed size limit");
  }
}

function checkName(raw: string): { rel: string; isDir: boolean } {
  const isDir = raw.endsWith("/");
  return { rel: assertSafeArchiveEntryPath(raw), isDir };
}

async function writeCapped(read: NodeJS.ReadableStream, file: string, declared: number, budget: Budget, mode: number, signal?: AbortSignal): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  let n = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _e, cb) {
      n += chunk.length;
      try {
        if (n > declared) throw new ArchiveError("entry larger than its declared size");
        budget.bytes(chunk.length);
        cb(null, chunk);
      } catch (e) {
        cb(e as Error);
      }
    },
  });
  const out = fs.createWriteStream(file, { flags: "wx", mode });
  await pipeline(read, cap, out, signal ? { signal } : {});
}

export function extractZip(zipFile: string, destDir: string, limits: ExtractLimits = DEFAULT_LIMITS): Promise<void> {
  const budget = new Budget(limits);
  return new Promise<void>((resolve, reject) => {
    yauzl.open(zipFile, { lazyEntries: true, autoClose: true, strictFileNames: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error("cannot open zip"));
      let finished = false;
      const fail = (e: unknown) => {
        if (finished) return;
        finished = true;
        try {
          zip.close();
        } catch {
          /* ignore */
        }
        reject(e);
      };
      zip.on("error", fail);
      zip.on("end", () => {
        if (!finished) {
          finished = true;
          resolve();
        }
      });
      zip.on("entry", (entry: yauzl.Entry) => {
        void (async () => {
          try {
            const { rel, isDir } = checkName(entry.fileName);
            budget.entry(rel);
            const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
            const fmt = unixMode & 0xf000;
            if (fmt === 0xa000) throw new ArchiveError(`symlink entries are not allowed (${entry.fileName})`);
            if (fmt !== 0 && fmt !== 0x8000 && fmt !== 0x4000) throw new ArchiveError(`special file entries are not allowed (${entry.fileName})`);
            if (entry.generalPurposeBitFlag & 0x1) throw new ArchiveError("encrypted entries are not allowed");
            const dest = resolveInside(destDir, rel);
            if (isDir || fmt === 0x4000) {
              await fs.promises.mkdir(dest, { recursive: true });
              return zip.readEntry();
            }
            if (entry.uncompressedSize > limits.maxTotalBytes) throw new ArchiveError("entry exceeds the total size limit");
            if (entry.uncompressedSize > 1024 && entry.uncompressedSize / Math.max(1, entry.compressedSize) > limits.maxRatio) {
              throw new ArchiveError(`compression ratio above ${limits.maxRatio}:1 (${entry.fileName})`);
            }
            const stream = await new Promise<NodeJS.ReadableStream>((res, rej) =>
              zip.openReadStream(entry, (e, s) => (e || !s ? rej(e ?? new Error("no stream")) : res(s))),
            );
            const mode = process.platform === "win32" ? 0o644 : unixMode & 0o111 ? 0o755 : 0o644;
            await writeCapped(stream, dest, entry.uncompressedSize, budget, mode);
            zip.readEntry();
          } catch (e) {
            fail(e);
          }
        })();
      });
      zip.readEntry();
    });
  });
}

export async function extractTarGz(tarFile: string, destDir: string, limits: ExtractLimits = DEFAULT_LIMITS): Promise<void> {
  const budget = new Budget(limits);
  const compressedSize = (await fs.promises.stat(tarFile)).size;
  const jobs: Promise<void>[] = [];
  const abort = new AbortController(); // a failed archive must not leave writers waiting on a dead parser
  let failure: unknown;
  const parser = new Parser({
    strict: true,
    onReadEntry: (entry) => {
      const abortWith = (e: unknown) => {
        failure ??= e;
        entry.resume();
      };
      if (failure) return entry.resume();
      try {
        const type = entry.type as string;
        const name = entry.path;
        if (type === "SymbolicLink" || type === "Link") throw new ArchiveError(`symlink/hardlink entries are not allowed (${name})`);
        if (type !== "File" && type !== "OldFile" && type !== "ContiguousFile" && type !== "Directory") {
          throw new ArchiveError(`special file entries are not allowed (${name}, ${type})`);
        }
        const { rel, isDir } = checkName(type === "Directory" && !name.endsWith("/") ? `${name}/` : name);
        budget.entry(rel);
        const dest = resolveInside(destDir, rel);
        if (isDir || type === "Directory") {
          entry.resume();
          jobs.push(fs.promises.mkdir(dest, { recursive: true }).then(() => undefined));
          return;
        }
        if (entry.size > limits.maxTotalBytes) throw new ArchiveError("entry exceeds the total size limit");
        const mode = process.platform === "win32" ? 0o644 : (entry.mode ?? 0) & 0o111 ? 0o755 : 0o644;
        jobs.push(writeCapped(entry as unknown as NodeJS.ReadableStream, dest, entry.size, budget, mode, abort.signal).catch((e) => abortWith(e)));
      } catch (e) {
        abortWith(e);
      }
    },
  });
  let inflated = 0;
  const gunzip = zlib.createGunzip();
  const guard = new Transform({
    transform(chunk: Buffer, _e, cb) {
      inflated += chunk.length;
      if (inflated > limits.maxTotalBytes + 64 * 1024 * 1024) return cb(new ArchiveError("archive inflates beyond the size limit"));
      if (inflated > 10 * 1024 * 1024 && inflated / compressedSize > limits.maxRatio) return cb(new ArchiveError(`compression ratio above ${limits.maxRatio}:1`));
      cb(null, chunk);
    },
  });
  try {
    await pipeline(fs.createReadStream(tarFile), gunzip, guard, parser as unknown as NodeJS.WritableStream);
    await Promise.all(jobs);
  } catch (e) {
    failure ??= e;
    abort.abort();
    await Promise.allSettled(jobs);
  }
  if (failure) throw failure;
}
