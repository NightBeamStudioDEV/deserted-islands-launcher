// Launcher self-update: Ed25519-signed `launcher` manifest -> latest.yml (version + sha512) -> electron-updater.
// (NightBeam Launcher Security Spec)
import YAML from "yaml";
import { RELEASES_BASE } from "../../shared/constants";
import { readBounded, secureFetch, type FetchLike } from "../net/http";
import { compareSemver, verifySignedManifest, type Channel, type Manifest, type PinnedKeys } from "./manifest";
import type { ReleaseState } from "./release-state";

export type LauncherUpdateCheck =
  | { status: "none"; reason: string }
  | { status: "available"; version: string; manifest: Manifest }
  | { status: "rejected"; errors: string[] }
  | { status: "error"; message: string };

export interface LatestYml {
  version: string;
  sha512: string; // base64
  path: string;
}

/** Hex sha512 (manifest) <-> base64 sha512 (latest.yml). */
export function hexToBase64(hex: string): string {
  return Buffer.from(hex, "hex").toString("base64");
}

export function parseLatestYml(text: string): LatestYml {
  const doc = YAML.parse(text) as Record<string, unknown>;
  const version = String(doc.version ?? "");
  const files = Array.isArray(doc.files) ? (doc.files as Array<Record<string, unknown>>) : [];
  const exe = files.find((f) => typeof f.url === "string" && /\.exe$/i.test(f.url)) ?? files[0];
  const sha512 = String((exe?.sha512 ?? doc.sha512) ?? "");
  const p = String((exe?.url ?? doc.path) ?? "");
  if (!version || !sha512 || !p) throw new Error("latest.yml is missing version/sha512/path");
  return { version, sha512, path: p };
}

/**
 * Chain check: the signed manifest's version must equal latest.yml's, and the installer's sha512
 * listed in the signed manifest (files[].sha512) must equal latest.yml's. Only then may electron-updater
 * download (it re-verifies the download against that same sha512).
 */
export function chainMatches(manifest: Manifest, yml: LatestYml): { ok: boolean; reason?: string } {
  if (manifest.version !== yml.version) return { ok: false, reason: `latest.yml version ${yml.version} != signed manifest ${manifest.version}` };
  const installer = manifest.files.find((f) => f.path === `launcher/${yml.path}` || f.path.endsWith(`/${yml.path}`) || /\.exe$/i.test(f.path));
  if (!installer || !installer.sha512) return { ok: false, reason: "signed manifest does not list the installer sha512" };
  if (hexToBase64(installer.sha512) !== yml.sha512) return { ok: false, reason: "installer sha512 differs between the signed manifest and latest.yml" };
  return { ok: true };
}

export interface LauncherUpdaterDeps {
  fetch: FetchLike;
  pinned: PinnedKeys;
  releaseState: ReleaseState;
  currentVersion: string;
  now?: () => number;
}

export async function checkLauncherUpdate(d: LauncherUpdaterDeps, channel: Channel, signal?: AbortSignal): Promise<LauncherUpdateCheck & { yml?: LatestYml }> {
  const base = `${RELEASES_BASE}launcher/${channel}/`;
  try {
    const [m, s, y] = await Promise.all([
      secureFetch(d.fetch, `${base}manifest.json`, { signal }),
      secureFetch(d.fetch, `${base}manifest.json.sig`, { signal }),
      secureFetch(d.fetch, `${base}latest.yml`, { signal }),
    ]);
    if (!m.ok || !s.ok || !y.ok) {
      for (const r of [m, s, y]) await r.body?.cancel().catch(() => undefined);
      return { status: "none", reason: "no release published" };
    }
    const manifestBytes = await readBounded(m, 1024 * 1024);
    const sigBytes = await readBounded(s, 4096);
    const yml = parseLatestYml((await readBounded(y, 256 * 1024)).toString("utf8"));
    const res = verifySignedManifest({
      manifestBytes, sigBytes, pinned: d.pinned, expectedKind: "launcher", expectedChannel: channel, now: (d.now ?? Date.now)(),
      lastAccepted: d.releaseState.get("launcher", channel),
    });
    if (!res.valid || !res.manifest) return { status: "rejected", errors: res.errors };
    d.releaseState.commit("launcher", channel, { sequence: res.manifest.sequence, manifestSha256: res.manifestSha256, version: res.manifest.version });
    const chain = chainMatches(res.manifest, yml);
    if (!chain.ok) return { status: "rejected", errors: [chain.reason ?? "update chain mismatch"] };
    if (compareSemver(res.manifest.version, d.currentVersion) <= 0) return { status: "none", reason: "up to date" };
    return { status: "available", version: res.manifest.version, manifest: res.manifest, yml };
  } catch (e) {
    return { status: "error", message: (e as Error).message };
  }
}
