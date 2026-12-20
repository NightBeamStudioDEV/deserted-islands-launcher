import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";

export type FetchLike = typeof fetch;

export class NetworkPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkPolicyError";
  }
}
export class HashMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HashMismatchError";
  }
}
export class SizeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SizeLimitError";
  }
}

export interface SecureFetchOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  maxRedirects?: number;
  /** Extra https hosts a redirect may land on (default: same origin only). */
  redirectHosts?: readonly string[];
}

/**
 * HTTPS fetch that follows redirects manually and REJECTS any redirect that leaves the origin
 * of the original request (section 3.6.3 rule 1). Never downgrades to http.
 */
export async function secureFetch(f: FetchLike, url: string, opts: SecureFetchOptions = {}): Promise<Response> {
  const origin = new URL(url);
  if (origin.protocol !== "https:") throw new NetworkPolicyError(`refusing non-https URL: ${url}`);
  let current = url;
  const max = opts.maxRedirects ?? 3;
  for (let i = 0; i <= max; i++) {
    const res = await f(current, { redirect: "manual", headers: opts.headers, signal: opts.signal });
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers.get("location");
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      if (!loc) throw new NetworkPolicyError("redirect without Location");
      const next = new URL(loc, current);
      const hostOk = next.protocol === "https:" && (opts.redirectHosts ?? []).includes(next.hostname);
      if (next.origin !== origin.origin && !hostOk) throw new NetworkPolicyError(`cross-origin redirect rejected: ${origin.origin} -> ${next.origin}`);
      current = next.toString();
      continue;
    }
    return res;
  }
  throw new NetworkPolicyError("too many redirects");
}

/** Reads a response body fully but aborts as soon as `maxBytes` is exceeded. */
export async function readBounded(res: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    throw new SizeLimitError(`response larger than ${maxBytes} bytes`);
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new SizeLimitError(`response larger than ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function sha256OfFile(file: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(fs.createReadStream(file), h);
  return h.digest("hex");
}

export interface DownloadOptions {
  fetch: FetchLike;
  url: string;
  dest: string;
  expectedSize: number;
  sha256: string;
  signal?: AbortSignal;
  onBytes?: (n: number) => void;
  attempts?: number;
  redirectHosts?: readonly string[];
  retryBaseMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Resumable, size-capped, hash-verified download to `dest`.
 * Bytes land in `dest.part` (resumed with Range on retry); only a file whose size AND sha256 match
 * is renamed to `dest`. A mismatch deletes the partial and is never retried (poisoned mirror).
 */
export async function downloadVerified(o: DownloadOptions): Promise<void> {
  const attempts = o.attempts ?? 3;
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const part = `${o.dest}.part`;
  await fs.promises.mkdir(path.dirname(o.dest), { recursive: true });
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await attemptDownload(o, part);
      return;
    } catch (e) {
      lastErr = e;
      if (e instanceof HashMismatchError || e instanceof SizeLimitError || e instanceof NetworkPolicyError || o.signal?.aborted) throw e;
      if (attempt < attempts) await sleep((o.retryBaseMs ?? 400) * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

async function attemptDownload(o: DownloadOptions, part: string): Promise<void> {
  let have = 0;
  try {
    have = (await fs.promises.stat(part)).size;
  } catch {
    have = 0;
  }
  if (have > o.expectedSize) {
    await fs.promises.rm(part, { force: true });
    have = 0;
  }
  if (have === o.expectedSize) {
    await finalize(o, part);
    return;
  }
  const headers: Record<string, string> = {};
  if (have > 0) headers.Range = `bytes=${have}-`;
  const res = await secureFetch(o.fetch, o.url, { headers, signal: o.signal, redirectHosts: o.redirectHosts });
  let append = false;
  if (res.status === 206 && have > 0) {
    const m = /^bytes (\d+)-/.exec(res.headers.get("content-range") ?? "");
    if (!m || Number(m[1]) !== have) {
      await res.body?.cancel();
      throw new Error("server returned an unexpected Content-Range");
    }
    append = true;
  } else if (res.status === 200) {
    have = 0;
  } else {
    await res.body?.cancel();
    throw new Error(`download failed with HTTP ${res.status}`);
  }
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > 0 && have + declared > o.expectedSize) {
    await res.body?.cancel();
    await fs.promises.rm(part, { force: true });
    throw new SizeLimitError(`server announced more than the manifest size for ${o.url}`);
  }
  if (!res.body) throw new Error("empty response body");
  let received = have;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length;
      if (received > o.expectedSize) return cb(new SizeLimitError(`stream exceeded manifest size for ${o.url}`));
      o.onBytes?.(chunk.length);
      cb(null, chunk);
    },
  });
  const out = fs.createWriteStream(part, { flags: append ? "a" : "w" });
  try {
    await pipeline(Readable.fromWeb(res.body as never), cap, out, o.signal ? { signal: o.signal } : {});
  } catch (e) {
    if (e instanceof SizeLimitError) await fs.promises.rm(part, { force: true });
    throw e;
  }
  await finalize(o, part);
}

async function finalize(o: DownloadOptions, part: string): Promise<void> {
  const size = (await fs.promises.stat(part)).size;
  if (size !== o.expectedSize) throw new Error(`incomplete download: ${size} of ${o.expectedSize} bytes`);
  const digest = await sha256OfFile(part);
  if (digest !== o.sha256) {
    await fs.promises.rm(part, { force: true });
    throw new HashMismatchError(`sha256 mismatch for ${o.url}`);
  }
  await fs.promises.rename(part, o.dest);
}

/** Tiny promise pool. Rejects on the first failure after letting in-flight tasks settle. */
export async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  let firstError: unknown;
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      if (firstError !== undefined || signal?.aborted) return;
      const i = next++;
      if (i >= items.length) return;
      try {
        await worker(items[i]!);
      } catch (e) {
        firstError ??= e;
        return;
      }
    }
  });
  await Promise.all(lanes);
  if (firstError !== undefined) throw firstError;
  if (signal?.aborted) throw new Error("aborted");
}
