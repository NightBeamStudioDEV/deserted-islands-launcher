import { createHash, generateKeyPairSync, sign as edSign, type KeyObject } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { MINECRAFT_VERSION, PROTOCOL_VERSION, RELEASES_BASE } from "../src/shared/constants";
import { SIGNING_PREFIX, type Manifest, type ManifestFile, type PinnedKeys } from "../src/main/updater/manifest";

export function tmpDir(prefix = "nb-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
export function rmrf(p: string): void {
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
export const sha512 = (b: Buffer | string) => createHash("sha512").update(b).digest("hex");

// ---------------------------------------------------------------------------------------------- zip / tar writers

export interface ZipEntry {
  name: string;
  data?: Buffer;
  /** unix st_mode, e.g. 0o120777 for a symlink, 0o100644 for a regular file */
  mode?: number;
  deflate?: boolean;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal zip writer that can emit hostile names/modes yauzl-safe extractors must reject. */
export function makeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const raw = e.data ?? Buffer.alloc(0);
    const comp = e.deflate ? zlib.deflateRawSync(raw) : raw;
    const method = e.deflate ? 8 : 0;
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const local = Buffer.concat([lh, name, comp]);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE((3 << 8) | 20, 4); // made by unix
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    const mode = e.mode ?? (e.name.endsWith("/") ? 0o040755 : 0o100644);
    ch.writeUInt32LE((mode << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export interface TarEntry {
  name: string;
  data?: Buffer;
  /** "0" file, "5" directory, "2" symlink, "1" hardlink, "3" char device */
  type?: "0" | "5" | "2" | "1" | "3";
  linkname?: string;
}

function tarHeader(e: TarEntry, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(e.name, 0, 100, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(e.type ?? "0", 156);
  if (e.linkname) h.write(e.linkname, 157, 100, "utf8");
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

export function makeTarGz(entries: TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const data = e.data ?? Buffer.alloc(0);
    parts.push(tarHeader(e, data.length));
    if (data.length) {
      parts.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

// ---------------------------------------------------------------------------------------------- signing

export interface TestKey {
  keyId: string;
  privateKey: KeyObject;
  rawPublicB64Url: string;
}

export function makeKey(keyId = "test-key-1"): TestKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ type: "spki", format: "der" });
  return { keyId, privateKey, rawPublicB64Url: der.subarray(der.length - 32).toString("base64url") };
}

export const pinnedFor = (...keys: TestKey[]): PinnedKeys => ({ keys: Object.fromEntries(keys.map((k) => [k.keyId, k.rawPublicB64Url])), revoked: [] });

export function signBytes(bytes: Buffer, key: TestKey): Buffer {
  const sig = edSign(null, Buffer.concat([SIGNING_PREFIX, bytes]), key.privateKey);
  return Buffer.from(JSON.stringify({ alg: "Ed25519", keyId: key.keyId, sig: sig.toString("base64url") }));
}

// ---------------------------------------------------------------------------------------------- manifests

export const NOW = Date.parse("2026-12-20T12:00:00Z");

export interface PackFile {
  path: string;
  data: Buffer;
  preset?: string | null;
}

const PRESETS = ["performance", "balanced", "cinematic"] as const;

/** A complete, valid modpack release plus the bytes behind each file URL. */
export function buildRelease(opts: {
  version?: string;
  sequence?: number;
  channel?: "stable" | "beta";
  files?: PackFile[];
  expiresAt?: string;
  key: TestKey;
  mutate?: (m: Record<string, unknown>) => void;
}) {
  const channel = opts.channel ?? "stable";
  const files: PackFile[] = opts.files ?? [
    { path: "mods/fabric-api.jar", data: Buffer.from("fabric-api-bytes"), preset: null },
    { path: "mods/nightbeam-event-client.jar", data: Buffer.from("event-client-bytes"), preset: null },
    { path: "config/nightbeam-event-client.json", data: Buffer.from('{"a":1}'), preset: null },
    { path: "mods/sodium.jar", data: Buffer.from("sodium-bytes"), preset: "balanced" },
    { path: "shaderpacks/cinematic.zip", data: Buffer.from("shader-bytes"), preset: "cinematic" },
    ...PRESETS.map((p) => ({ path: `presets/${p}/options.txt`, data: Buffer.from(`preset=${p}\n`), preset: p })),
  ];
  const urls = new Map<string, Buffer>();
  const manifestFiles: ManifestFile[] = files.map((f) => {
    const url = `${RELEASES_BASE}modpack/${channel}/files/${f.path}`;
    urls.set(url, f.data);
    return { path: f.path, size: f.data.length, sha256: sha256(f.data), url, optional: false, preset: f.preset ?? null };
  });
  const manifest: Record<string, unknown> = {
    schema: "nightbeam.di2.manifest/1",
    kind: "modpack",
    channel,
    season: "season-2",
    version: opts.version ?? "2.0.0",
    sequence: opts.sequence ?? 1,
    issuedAt: "2026-12-01T00:00:00Z",
    expiresAt: opts.expiresAt ?? "2027-01-30T00:00:00Z",
    minLauncherVersion: "2.0.0",
    minecraft: MINECRAFT_VERSION,
    fabricLoader: "0.16.9",
    requiredJavaVersion: 21,
    protocolVersion: PROTOCOL_VERSION,
    presets: PRESETS.map((id) => ({
      id,
      label: id[0]!.toUpperCase() + id.slice(1),
      description: `${id} preset`,
      shaderPackEnabled: id === "cinematic",
      mods: files.filter((f) => f.path.startsWith("mods/") && (f.preset === null || f.preset === id || (id === "cinematic" && f.preset === "balanced"))).map((f) => f.path),
      shaderPacks: id === "cinematic" ? ["shaderpacks/cinematic.zip"] : [],
      configFiles: files.filter((f) => f.path.startsWith(`presets/${id}/`)).map((f) => f.path),
    })),
    releaseNotes: ["Initial release."],
    files: manifestFiles,
  };
  opts.mutate?.(manifest);
  const bytes = Buffer.from(JSON.stringify(manifest));
  const sig = signBytes(bytes, opts.key);
  return { manifest: manifest as unknown as Manifest, bytes, sig, urls, base: `${RELEASES_BASE}modpack/${channel}/` };
}

export type Release = ReturnType<typeof buildRelease>;

/** In-memory "nightbeam.dev": serves manifests, signatures and file bytes; supports Range; can be told to fail. */
export class FakeServer {
  readonly routes = new Map<string, Buffer>();
  readonly requests: Array<{ url: string; range: string | null }> = [];
  failFor: (url: string) => Response | Error | null = () => null;
  redirects = new Map<string, string>();

  publish(r: Release): void {
    this.routes.set(`${r.base}manifest.json`, r.bytes);
    this.routes.set(`${r.base}manifest.json.sig`, r.sig);
    for (const [u, d] of r.urls) this.routes.set(u, d);
  }

  fetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    this.requests.push({ url, range: headers.get("range") });
    const f = this.failFor(url);
    if (f instanceof Error) throw f;
    if (f) return f;
    const redirect = this.redirects.get(url);
    if (redirect) return new Response(null, { status: 302, headers: { location: redirect } });
    const body = this.routes.get(url);
    if (!body) return new Response("not found", { status: 404 });
    const range = headers.get("range");
    if (range) {
      const m = /^bytes=(\d+)-$/.exec(range);
      if (m) {
        const start = Number(m[1]);
        return new Response(new Uint8Array(body.subarray(start)), { status: 206, headers: { "content-range": `bytes ${start}-${body.length - 1}/${body.length}`, "content-length": String(body.length - start) } });
      }
    }
    return new Response(new Uint8Array(body), { status: 200, headers: { "content-length": String(body.length) } });
  };
}
