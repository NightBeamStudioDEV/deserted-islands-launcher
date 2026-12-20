// Automatic Adoptium Temurin JRE 21 installer into <userData>/runtime/java-21/.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { JAVA_MAJOR, RELEASES_BASE } from "../../shared/constants";
import { downloadVerified, readBounded, secureFetch, type FetchLike } from "../net/http";
import type { Channel, PinnedKeys } from "../updater/manifest";
import { verifySignedManifest } from "../updater/manifest";
import type { ReleaseState } from "../updater/release-state";
import { extractTarGz, extractZip } from "./archive";

export interface JavaProgress {
  receivedBytes: number;
  totalBytes: number;
  phase: "downloading" | "extracting" | "verifying";
}
export interface JavaDeps {
  runtimeDir: string; // <userData>/runtime
  fetch: FetchLike;
  pinned: PinnedKeys;
  releaseState: ReleaseState;
  channel: Channel;
  log?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
  onProgress?: (p: JavaProgress) => void;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
  arch?: string;
  now?: () => number;
}

export interface JavaSource {
  url: string;
  sha256: string;
  size: number;
  name: string;
  kind: "zip" | "tar.gz";
  origin: "signed-manifest" | "adoptium-api";
}

const ADOPTIUM_API = "https://api.adoptium.net/v3/assets/latest/21/hotspot";
// Release assets are served by GitHub's CDN after Adoptium's redirect.
const ADOPTIUM_REDIRECT_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "github-releases.githubusercontent.com"];

export const javaHome = (runtimeDir: string) => path.join(runtimeDir, "java-21");
export const javaExecutable = (runtimeDir: string, platform: NodeJS.Platform = process.platform) =>
  path.join(javaHome(runtimeDir), "bin", platform === "win32" ? "java.exe" : "java");

function osToken(p: NodeJS.Platform): "windows" | "linux" | "mac" {
  return p === "win32" ? "windows" : p === "darwin" ? "mac" : "linux";
}
function archToken(a: string): "x64" | "aarch64" {
  return a === "arm64" ? "aarch64" : "x64";
}

export function probeJavaMajor(javaPath: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(javaPath, ["-version"], { shell: false, windowsHide: true, timeout: 15_000 }, (err, _out, stderr) => {
      const text = String(stderr ?? "");
      const m = /version "(\d+)(?:\.(\d+))?/.exec(text);
      if (!m) return resolve(err ? null : null);
      resolve(Number(m[1]));
    });
  });
}

export async function existingJava(runtimeDir: string, platform = process.platform): Promise<string | null> {
  const exe = javaExecutable(runtimeDir, platform);
  if (!fs.existsSync(exe)) return null;
  return (await probeJavaMajor(exe)) === JAVA_MAJOR ? exe : null;
}

const adoptiumAsset = z.array(
  z.object({
    binary: z.object({
      package: z.object({ link: z.string().url(), checksum: z.string().regex(/^[0-9a-f]{64}$/i), size: z.number().int().positive(), name: z.string() }),
    }),
  }),
);

export async function resolveJavaSource(d: JavaDeps): Promise<JavaSource> {
  const platform = d.platform ?? process.platform;
  const os = osToken(platform);
  const arch = archToken(d.arch ?? process.arch);
  const kind: JavaSource["kind"] = platform === "win32" ? "zip" : "tar.gz";

  // 1. Signed `runtime` manifest (preferred): Ed25519 + sequence + path/url safety.
  const base = `${RELEASES_BASE}runtime/${d.channel}/`;
  let manifestBytes: Buffer | null = null;
  let sigBytes: Buffer | null = null;
  try {
    const [m, s] = await Promise.all([secureFetch(d.fetch, `${base}manifest.json`, { signal: d.signal }), secureFetch(d.fetch, `${base}manifest.json.sig`, { signal: d.signal })]);
    if (m.ok && s.ok) {
      manifestBytes = await readBounded(m, 1024 * 1024);
      sigBytes = await readBounded(s, 4096);
    } else {
      await m.body?.cancel().catch(() => undefined);
      await s.body?.cancel().catch(() => undefined);
    }
  } catch (e) {
    d.log?.warn("runtime manifest unreachable, will use the Adoptium API", (e as Error).message);
  }
  if (manifestBytes && sigBytes) {
    const res = verifySignedManifest({
      manifestBytes,
      sigBytes,
      pinned: d.pinned,
      expectedKind: "runtime",
      expectedChannel: d.channel,
      now: (d.now ?? Date.now)(),
      lastAccepted: d.releaseState.get("runtime", d.channel),
    });
    if (!res.valid || !res.manifest) throw new Error(`runtime manifest rejected: ${res.errors.join("; ")}`); // never silently downgrade to the fallback
    d.releaseState.commit("runtime", d.channel, { sequence: res.manifest.sequence, manifestSha256: res.manifestSha256, version: res.manifest.version });
    const match = res.manifest.files.find((f) => {
      const n = f.path.toLowerCase();
      return n.includes(os) && n.includes(arch) && (kind === "zip" ? n.endsWith(".zip") : n.endsWith(".tar.gz"));
    });
    if (match) return { url: match.url, sha256: match.sha256, size: match.size, name: path.posix.basename(match.path), kind, origin: "signed-manifest" };
    d.log?.warn("signed runtime manifest has no archive for this platform; using the Adoptium API");
  }

  // 2. Adoptium official API: SHA-256 comes straight from the API response over TLS.
  const q = `${ADOPTIUM_API}?architecture=${arch}&image_type=jre&os=${os}&vendor=eclipse`;
  const res = await secureFetch(d.fetch, q, { signal: d.signal });
  if (!res.ok) throw new Error(`Adoptium API HTTP ${res.status}`);
  const list = adoptiumAsset.parse(JSON.parse((await readBounded(res, 2 * 1024 * 1024)).toString("utf8")));
  const pkg = list[0]?.binary.package;
  if (!pkg) throw new Error("Adoptium API returned no JRE 21 package");
  const u = new URL(pkg.link);
  if (u.protocol !== "https:" || !ADOPTIUM_REDIRECT_HOSTS.includes(u.hostname)) throw new Error(`unexpected Adoptium download host ${u.hostname}`);
  if (!(kind === "zip" ? pkg.name.endsWith(".zip") : pkg.name.endsWith(".tar.gz"))) throw new Error(`unexpected archive type ${pkg.name}`);
  return { url: pkg.link, sha256: pkg.checksum.toLowerCase(), size: pkg.size, name: pkg.name, kind, origin: "adoptium-api" };
}

async function findJavaRoot(dir: string, exeRel: string): Promise<string | null> {
  if (fs.existsSync(path.join(dir, exeRel))) return dir;
  for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const sub = path.join(dir, e.name);
    if (fs.existsSync(path.join(sub, exeRel))) return sub;
    const mac = path.join(sub, "Contents", "Home");
    if (fs.existsSync(path.join(mac, exeRel))) return mac;
  }
  return null;
}

/** Idempotent: returns the managed java executable, installing Temurin JRE 21 first when needed. */
export async function ensureJava(d: JavaDeps): Promise<string> {
  const platform = d.platform ?? process.platform;
  const present = await existingJava(d.runtimeDir, platform);
  if (present) return present;

  const src = await resolveJavaSource(d);
  d.log?.info(`installing Temurin JRE 21 (${src.origin})`, src.name);
  const staging = path.join(d.runtimeDir, `.staging-${randomBytes(4).toString("hex")}`);
  await fs.promises.mkdir(staging, { recursive: true });
  try {
    const archive = path.join(staging, src.name.replace(/[^A-Za-z0-9._+-]/g, "_"));
    await downloadVerified({
      fetch: d.fetch,
      url: src.url,
      dest: archive,
      expectedSize: src.size,
      sha256: src.sha256,
      signal: d.signal,
      redirectHosts: src.origin === "adoptium-api" ? ADOPTIUM_REDIRECT_HOSTS : [],
      onBytes: (() => {
        let n = 0;
        return (b: number) => {
          n += b;
          d.onProgress?.({ phase: "downloading", receivedBytes: n, totalBytes: src.size });
        };
      })(),
    });
    d.onProgress?.({ phase: "extracting", receivedBytes: src.size, totalBytes: src.size });
    const out = path.join(staging, "x");
    await fs.promises.mkdir(out);
    if (src.kind === "zip") await extractZip(archive, out);
    else await extractTarGz(archive, out);
    d.onProgress?.({ phase: "verifying", receivedBytes: src.size, totalBytes: src.size });
    const exeRel = path.join("bin", platform === "win32" ? "java.exe" : "java");
    const root = await findJavaRoot(out, exeRel);
    if (!root) throw new Error("extracted archive does not contain bin/java");
    const home = javaHome(d.runtimeDir);
    const old = `${home}.old-${randomBytes(3).toString("hex")}`;
    if (fs.existsSync(home)) await fs.promises.rename(home, old);
    await fs.promises.rename(root, home);
    const exe = javaExecutable(d.runtimeDir, platform);
    if ((await probeJavaMajor(exe)) !== JAVA_MAJOR) {
      await fs.promises.rm(home, { recursive: true, force: true });
      if (fs.existsSync(old)) await fs.promises.rename(old, home);
      throw new Error("installed runtime did not report Java 21");
    }
    await fs.promises.rm(old, { recursive: true, force: true }).catch(() => undefined);
    return exe;
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}
