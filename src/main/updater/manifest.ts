// Ed25519 signed manifest verification. Port of modpack/scripts/verify-manifest.mjs (the normative
// verifier). Signature is verified over the EXACT downloaded bytes BEFORE any JSON parsing.
import { createHash, createPublicKey, verify as cryptoVerify, type KeyObject } from "node:crypto";
import {
  assertAuthorizedReleaseUrl,
  assertNoCaseInsensitiveDuplicates,
  assertSafeManifestPath,
  type ManifestKind,
} from "./paths";
import { SEASON_ID, MINECRAFT_VERSION, JAVA_MAJOR, PROTOCOL_VERSION } from "../../shared/constants";

export const MANIFEST_SCHEMA = "nightbeam.di2.manifest/1";
export const SIGNING_PREFIX = Buffer.from("NB-DI2-MANIFEST-V1\0", "ascii");
export const KINDS: readonly ManifestKind[] = ["modpack", "launcher", "runtime"];
export const CHANNELS = ["stable", "beta"] as const;
export type Channel = (typeof CHANNELS)[number];

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SHA512_RE = /^[0-9a-f]{128}$/;
const KEY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const PRESET_IDS = ["performance", "balanced", "cinematic"] as const;
const PRESET_KEYS = ["id", "label", "description", "shaderPackEnabled", "mods", "shaderPacks", "configFiles"];

export interface ManifestFile {
  path: string;
  size: number;
  sha256: string;
  sha512?: string;
  url: string;
  optional: boolean;
  preset: string | null;
}
export interface ManifestPreset {
  id: string;
  label: string;
  description: string;
  shaderPackEnabled: boolean;
  mods: string[];
  shaderPacks: string[];
  configFiles: string[];
}
export interface Manifest {
  schema: string;
  kind: ManifestKind;
  channel: Channel;
  season: string;
  version: string;
  sequence: number;
  issuedAt: string;
  expiresAt: string;
  minLauncherVersion: string;
  minecraft: string;
  fabricLoader: string;
  requiredJavaVersion: number;
  protocolVersion: number;
  presets: ManifestPreset[];
  releaseNotes: string | string[];
  files: ManifestFile[];
}

export interface PinnedKeys {
  keys: Record<string, string>; // keyId -> raw 32-byte public key (base64url)
  revoked: readonly string[];
}

export interface LastAccepted {
  sequence: number;
  manifestSha256: string;
}

export interface VerifyOptions {
  manifestBytes: Buffer;
  sigBytes: Buffer | string;
  pinned: PinnedKeys;
  expectedKind: ManifestKind;
  expectedChannel: Channel;
  now?: number;
  allowExpired?: boolean;
  lastAccepted?: LastAccepted | null;
}

export interface VerifyResult {
  valid: boolean;
  errors: string[];
  keyId: string | null;
  manifest: Manifest | null;
  manifestSha256: string;
  expired: boolean | null;
}

export const sha256Hex = (d: Buffer | string) => createHash("sha256").update(d).digest("hex");

export function manifestSigningInput(raw: Buffer): Buffer {
  return Buffer.concat([SIGNING_PREFIX, raw]);
}

export function loadRawPublicKey(rawB64Url: string): KeyObject {
  const raw = Buffer.from(rawB64Url, "base64url");
  if (raw.length !== 32 || raw.toString("base64url") !== rawB64Url) throw new Error("pinned key must be raw 32-byte base64url");
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Step 1 (pre-parse): envelope shape, key pinning, revocation, Ed25519 over domain || bytes. */
export function verifySignature(raw: Buffer, sigBytes: Buffer | string, pinned: PinnedKeys): { keyId: string } {
  let env: unknown;
  try {
    env = JSON.parse(Buffer.isBuffer(sigBytes) ? sigBytes.toString("utf8") : sigBytes);
  } catch {
    throw new Error("manifest.json.sig is not valid JSON");
  }
  if (!isObj(env)) throw new Error("manifest.json.sig must be a JSON object");
  const keys = Object.keys(env).sort().join(",");
  if (keys !== "alg,keyId,sig") throw new Error('manifest.json.sig must contain exactly "alg", "keyId" and "sig"');
  if (env.alg !== "Ed25519") throw new Error("unsupported signature algorithm");
  if (typeof env.keyId !== "string" || !KEY_ID_RE.test(env.keyId)) throw new Error("malformed keyId");
  if (typeof env.sig !== "string" || !SIG_RE.test(env.sig)) throw new Error("malformed signature");
  const sig = Buffer.from(env.sig, "base64url");
  if (sig.length !== 64 || sig.toString("base64url") !== env.sig) throw new Error("signature must be exactly 64 canonical bytes");
  if (pinned.revoked.includes(env.keyId)) throw new Error(`keyId "${env.keyId}" is revoked`);
  const entry = Object.prototype.hasOwnProperty.call(pinned.keys, env.keyId) ? pinned.keys[env.keyId] : undefined;
  if (!entry) throw new Error(`keyId "${env.keyId}" is not a pinned release key`);
  const key = loadRawPublicKey(entry);
  if (!cryptoVerify(null, manifestSigningInput(raw), key, sig)) {
    throw new Error("Ed25519 signature verification failed");
  }
  return { keyId: env.keyId };
}

function isPosInt(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) > 0;
}
const isIso = (v: unknown): v is string => typeof v === "string" && ISO_UTC_RE.test(v) && !Number.isNaN(Date.parse(v));

const MANIFEST_KEYS = [
  "schema", "kind", "channel", "season", "version", "sequence", "issuedAt", "expiresAt", "minLauncherVersion",
  "minecraft", "fabricLoader", "requiredJavaVersion", "protocolVersion", "presets", "releaseNotes", "files",
];
const FILE_KEYS = ["path", "size", "sha256", "url", "optional", "preset", "sha512"];

export function validateManifestShape(
  m: unknown,
  o: { expectedKind: ManifestKind; expectedChannel: Channel; now: number; allowExpired: boolean; lastAccepted?: LastAccepted | null; manifestSha256: string },
): string[] {
  const errors: string[] = [];
  if (!isObj(m)) return ["manifest must be a JSON object"];
  for (const k of Object.keys(m)) if (!MANIFEST_KEYS.includes(k)) errors.push(`unknown top-level field "${k}"`);
  for (const k of MANIFEST_KEYS) if (!(k in m)) errors.push(`missing required field "${k}"`);

  if (m.schema !== MANIFEST_SCHEMA) errors.push(`schema must be "${MANIFEST_SCHEMA}"`);
  if (m.kind !== o.expectedKind) errors.push(`kind must be "${o.expectedKind}"`);
  if (m.channel !== o.expectedChannel) errors.push(`channel must be "${o.expectedChannel}"`);
  if (m.season !== SEASON_ID) errors.push(`season must be "${SEASON_ID}"`);
  if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) errors.push("version must be semver");
  if (!isPosInt(m.sequence)) errors.push("sequence must be a positive integer");
  if (!isIso(m.issuedAt)) errors.push("issuedAt must be ISO-8601 UTC");
  if (!isIso(m.expiresAt)) errors.push("expiresAt must be ISO-8601 UTC");
  if (isIso(m.issuedAt) && isIso(m.expiresAt) && Date.parse(m.expiresAt) <= Date.parse(m.issuedAt)) errors.push("expiresAt must be after issuedAt");
  if (typeof m.minLauncherVersion !== "string" || !SEMVER_RE.test(m.minLauncherVersion)) errors.push("minLauncherVersion must be semver");
  if (m.minecraft !== MINECRAFT_VERSION) errors.push(`minecraft must be "${MINECRAFT_VERSION}"`);
  if (typeof m.fabricLoader !== "string" || !SEMVER_RE.test(m.fabricLoader)) errors.push("fabricLoader must be semver");
  if (m.requiredJavaVersion !== JAVA_MAJOR) errors.push(`requiredJavaVersion must be ${JAVA_MAJOR}`);
  if (m.protocolVersion !== PROTOCOL_VERSION) errors.push(`protocolVersion must be ${PROTOCOL_VERSION}`);
  if (Array.isArray(m.releaseNotes) ? m.releaseNotes.length === 0 || m.releaseNotes.some((n: unknown) => typeof n !== "string" || n.trim() === "") : typeof m.releaseNotes !== "string" || m.releaseNotes.trim() === "") errors.push("releaseNotes must be a non-empty string or array of strings");

  if (isIso(m.expiresAt) && Date.parse(m.expiresAt) <= o.now && !o.allowExpired) errors.push(`manifest has expired (${m.expiresAt})`);

  if (isPosInt(m.sequence) && o.lastAccepted) {
    if (m.sequence < o.lastAccepted.sequence) errors.push(`sequence ${m.sequence} is lower than last accepted ${o.lastAccepted.sequence} (rollback rejected)`);
    else if (m.sequence === o.lastAccepted.sequence && o.lastAccepted.manifestSha256 !== o.manifestSha256) {
      errors.push(`sequence ${m.sequence} equals last accepted but the manifest differs (freeze/rollback rejected)`);
    }
  }

  const presetIds = new Set<string>();
  const filePaths = new Set<string>();
  if (Array.isArray(m.files)) for (const f of m.files) if (isObj(f) && typeof f.path === "string") filePaths.add(f.path);
  const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
  if (!Array.isArray(m.presets)) errors.push("presets must be an array");
  else {
    // Same preset rules as modpack/scripts/verify-manifest.mjs (validatePresetEntry + shader rules).
    m.presets.forEach((p: unknown, i: number) => {
      const L = `presets[${i}]`;
      if (!isObj(p)) { errors.push(`${L}: must be an object`); return; }
      for (const k of Object.keys(p)) if (!PRESET_KEYS.includes(k)) errors.push(`${L}: unknown field "${k}"`);
      for (const k of PRESET_KEYS) if (!(k in p)) errors.push(`${L}: missing required field "${k}"`);
      if (!nonEmpty(p.id)) errors.push(`${L}: id must be a non-empty string`);
      else if (presetIds.has(p.id)) errors.push(`duplicate preset id "${p.id}"`);
      else presetIds.add(p.id);
      if (!nonEmpty(p.label)) errors.push(`${L}: label must be a non-empty string`);
      if (!nonEmpty(p.description)) errors.push(`${L}: description must be a non-empty string`);
      if (typeof p.shaderPackEnabled !== "boolean") errors.push(`${L}: shaderPackEnabled must be a boolean`);
      for (const field of ["mods", "shaderPacks", "configFiles"]) {
        const arr = p[field];
        if (!Array.isArray(arr) || arr.some((x) => typeof x !== "string")) { errors.push(`${L}: ${field} must be an array of strings`); continue; }
        if (new Set(arr).size !== arr.length) errors.push(`${L}: ${field} must not contain duplicates`);
      }
      if (o.expectedKind === "modpack" && Array.isArray(p.configFiles) && p.configFiles.every((x) => typeof x === "string") && typeof p.id === "string") {
        for (const cfg of p.configFiles as string[]) {
          if (!cfg.startsWith(`presets/${p.id}/`)) errors.push(`${L}: config file "${cfg}" must be under presets/${p.id}/`);
          if (!filePaths.has(cfg)) errors.push(`${L}: config file "${cfg}" is not listed in files[]`);
        }
        for (const fp of filePaths) if (fp.startsWith(`presets/${p.id}/`) && !(p.configFiles as string[]).includes(fp)) errors.push(`${L}: files[] contains "${fp}" but it is not listed in configFiles`);
      }
      if (p.shaderPackEnabled === true && Array.isArray(p.shaderPacks) && p.shaderPacks.length === 0) errors.push(`${L}: shaders are enabled but no shader pack is assigned`);
      if (p.shaderPackEnabled === false && Array.isArray(p.shaderPacks) && p.shaderPacks.length > 0) errors.push(`${L}: shaders are disabled but shader packs are assigned`);
    });
    if (o.expectedKind === "modpack") {
      for (const id of PRESET_IDS) if (!presetIds.has(id)) errors.push(`presets must include "${id}"`);
      if (m.presets.length !== PRESET_IDS.length) errors.push("presets must define exactly performance, balanced, cinematic");
      const byId = new Map<string, Record<string, unknown>>();
      for (const p of m.presets) if (isObj(p) && typeof p.id === "string") byId.set(p.id, p);
      if (byId.get("performance") && byId.get("performance")!.shaderPackEnabled !== false) errors.push("performance preset must disable shaders");
      if (byId.get("balanced") && byId.get("balanced")!.shaderPackEnabled !== false) errors.push("balanced preset must disable shaders");
      if (byId.get("cinematic") && byId.get("cinematic")!.shaderPackEnabled !== true) errors.push("cinematic preset must enable shaders");
    }
  }

  if (!Array.isArray(m.files) || m.files.length === 0) {
    errors.push("files must be a non-empty array");
  } else {
    const paths: string[] = [];
    m.files.forEach((f: unknown, i: number) => {
      const L = `files[${i}]`;
      if (!isObj(f)) { errors.push(`${L}: must be an object`); return; }
      for (const k of Object.keys(f)) if (!FILE_KEYS.includes(k)) errors.push(`${L}: unknown field "${k}"`);
      for (const k of ["path", "size", "sha256", "url", "optional", "preset"]) if (!(k in f)) errors.push(`${L}: missing "${k}"`);
      if (typeof f.path !== "string") errors.push(`${L}: path must be a string`);
      else {
        try {
          assertSafeManifestPath(f.path, o.expectedKind, `${L}.path`);
          paths.push(f.path);
        } catch (e) {
          errors.push((e as Error).message);
        }
      }
      if (!isPosInt(f.size)) errors.push(`${L}: size must be a positive integer`);
      if (typeof f.sha256 !== "string" || !SHA256_RE.test(f.sha256)) errors.push(`${L}: sha256 must be 64 lowercase hex`);
      if (f.sha512 !== undefined && (typeof f.sha512 !== "string" || !SHA512_RE.test(f.sha512))) errors.push(`${L}: sha512 must be 128 lowercase hex`);
      if (typeof f.url !== "string") errors.push(`${L}: url must be a string`);
      else {
        try {
          assertAuthorizedReleaseUrl(f.url, `${L}.url`);
        } catch (e) {
          errors.push((e as Error).message);
        }
      }
      if (typeof f.optional !== "boolean") errors.push(`${L}: optional must be boolean`);
      if (f.preset !== null && typeof f.preset !== "string") errors.push(`${L}: preset must be null or string`);
      else if (typeof f.preset === "string" && (o.expectedKind !== "modpack" || !presetIds.has(f.preset))) errors.push(`${L}: unknown preset "${f.preset}"`);
    });
    try {
      assertNoCaseInsensitiveDuplicates(paths);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return errors;
}

export function verifySignedManifest(opts: VerifyOptions): VerifyResult {
  const manifestSha256 = sha256Hex(opts.manifestBytes);
  const fail = (errors: string[], keyId: string | null = null, manifest: Manifest | null = null, expired: boolean | null = null): VerifyResult => ({
    valid: false, errors, keyId, manifest, manifestSha256, expired,
  });
  let keyId: string;
  try {
    keyId = verifySignature(opts.manifestBytes, opts.sigBytes, opts.pinned).keyId;
  } catch (e) {
    return fail([(e as Error).message]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(opts.manifestBytes.toString("utf8"));
  } catch (e) {
    return fail([`manifest.json is not valid JSON: ${(e as Error).message}`], keyId);
  }
  const now = opts.now ?? Date.now();
  const errors = validateManifestShape(parsed, {
    expectedKind: opts.expectedKind,
    expectedChannel: opts.expectedChannel,
    now,
    allowExpired: opts.allowExpired ?? false,
    lastAccepted: opts.lastAccepted,
    manifestSha256,
  });
  const m = parsed as Manifest;
  const expired = isObj(parsed) && isIso(m.expiresAt) ? Date.parse(m.expiresAt) <= now : null;
  return { valid: errors.length === 0, errors, keyId, manifest: errors.length === 0 ? m : null, manifestSha256, expired };
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(/[-+]/)[0]!.split(".").map(Number);
  const pb = b.split(/[-+]/)[0]!.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}
