// Path / URL safety for manifests and archives (NightBeam Launcher Security Spec).
import fs from "node:fs";
import path from "node:path";
import { MODRINTH_DATA_PREFIX, RELEASES_BASE } from "../../shared/constants";

export type ManifestKind = "modpack" | "launcher" | "runtime";

export const MODPACK_PATH_RE = /^(mods|config|resourcepacks|shaderpacks|presets)\/[A-Za-z0-9._+\-/]{1,180}$/;
export const MANIFEST_PATH_RE: Record<ManifestKind, RegExp> = {
  modpack: MODPACK_PATH_RE,
  runtime: /^runtime\/[A-Za-z0-9._+\-/]{1,180}$/,
  launcher: /^launcher\/[A-Za-z0-9._+\-/]{1,180}$/,
};
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class PathSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathSafetyError";
  }
}

/** Segment-level rules shared by manifest paths and archive entries. */
export function assertSafeSegments(raw: string, label = "path"): string[] {
  if (typeof raw !== "string" || raw.length === 0) throw new PathSafetyError(`${label}: must be a non-empty string`);
  if (raw.length > 2048) throw new PathSafetyError(`${label}: too long`);
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new PathSafetyError(`${label}: control characters are not allowed`);
  if (raw.includes("\\")) throw new PathSafetyError(`${label}: backslashes are not allowed (${raw})`);
  if (raw.includes(":")) throw new PathSafetyError(`${label}: colons are not allowed (${raw})`);
  if (raw.startsWith("/")) throw new PathSafetyError(`${label}: absolute paths are not allowed (${raw})`);
  if (/^[A-Za-z]:/.test(raw)) throw new PathSafetyError(`${label}: drive-letter paths are not allowed (${raw})`);
  const segments = raw.split("/");
  for (const seg of segments) {
    if (seg === "") throw new PathSafetyError(`${label}: empty segment (${raw})`);
    if (seg === "." || seg === "..") throw new PathSafetyError(`${label}: traversal segment "${seg}" (${raw})`);
    if (seg.endsWith(".") || seg.endsWith(" ")) throw new PathSafetyError(`${label}: segment ends with dot or space (${raw})`);
    if (WINDOWS_RESERVED.test(seg)) throw new PathSafetyError(`${label}: reserved Windows device name "${seg}" (${raw})`);
  }
  return segments;
}

/** Rule 5 for `files[].path`. */
export function assertSafeManifestPath(raw: string, kind: ManifestKind = "modpack", label = "path"): string {
  assertSafeSegments(raw, label);
  if (!MANIFEST_PATH_RE[kind].test(raw)) throw new PathSafetyError(`${label}: does not match the ${kind} path contract (${raw})`);
  return raw;
}

/** Rule 5 post-condition: resolved path must start with root + sep. */
export function resolveInside(root: string, rel: string): string {
  const base = path.resolve(root);
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new PathSafetyError(`path escapes root: ${rel}`);
  return abs;
}

/** Throws on the first case-insensitive collision. */
export function assertNoCaseInsensitiveDuplicates(paths: readonly string[]): void {
  const seen = new Map<string, string>();
  for (const p of paths) {
    const k = p.toLowerCase();
    const prev = seen.get(k);
    if (prev !== undefined) throw new PathSafetyError(`duplicate path under case-insensitive comparison: "${p}" vs "${prev}"`);
    seen.set(k, p);
  }
}

/** Rule 4: URL origin + path prefix for downloadable files. */
export function assertAuthorizedReleaseUrl(raw: string, label = "url"): URL {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) throw new PathSafetyError(`${label}: invalid`);
  if (/[\s\\\u0000-\u001f\u007f]/.test(raw)) throw new PathSafetyError(`${label}: whitespace/backslash/control characters`);
  const prefix = [RELEASES_BASE, MODRINTH_DATA_PREFIX].find((p) => raw.startsWith(p));
  if (!prefix) throw new PathSafetyError(`${label}: origin not allowed (${raw})`);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new PathSafetyError(`${label}: unparsable URL`);
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port !== "" && u.port !== "443")) {
    throw new PathSafetyError(`${label}: must be plain https on the default port`);
  }
  const base = new URL(prefix);
  if (u.hostname !== base.hostname || !u.pathname.startsWith(base.pathname) || u.pathname === base.pathname) {
    throw new PathSafetyError(`${label}: outside ${prefix}`);
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(u.pathname);
  } catch {
    throw new PathSafetyError(`${label}: bad percent-encoding`);
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.split("/").some((s) => s === "." || s === "..")) {
    throw new PathSafetyError(`${label}: traversal in URL path`);
  }
  if (/(^|\/)(\.|%2e){1,2}(\/|$)/i.test(raw.slice(raw.indexOf("/", 8)).split(/[?#]/)[0] ?? "")) {
    throw new PathSafetyError(`${label}: traversal in URL path`);
  }
  return u;
}

/**
 * Rule 5 last sentence: lstat every existing ancestor (and the target itself) inside `root` and
 * refuse symlinks / junctions / reparse points. Missing components are fine (they will be created).
 */
export async function assertNoReparsePoints(root: string, rel: string): Promise<void> {
  const segs = rel.split("/").filter(Boolean);
  let cur = path.resolve(root);
  try {
    const st = await fs.promises.lstat(cur);
    if (st.isSymbolicLink()) throw new PathSafetyError(`instance root is a symlink/junction: ${cur}`);
  } catch (e) {
    if (e instanceof PathSafetyError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return;
  }
  for (const seg of segs) {
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = await fs.promises.lstat(cur);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    if (st.isSymbolicLink()) throw new PathSafetyError(`refusing symlink/junction/reparse point: ${cur}`);
  }
}

/** Archive entries use the same segment rules plus a conservative character set. */
export function assertSafeArchiveEntryPath(raw: string): string {
  const clean = raw.endsWith("/") ? raw.slice(0, -1) : raw;
  assertSafeSegments(clean, "archive entry");
  if (!/^[A-Za-z0-9._+\-@~]+(\/[A-Za-z0-9._+\-@~]+)*$/.test(clean)) throw new PathSafetyError(`archive entry: unsupported characters (${raw})`);
  return clean;
}
