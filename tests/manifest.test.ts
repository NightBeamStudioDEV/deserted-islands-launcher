import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { compareSemver, sha256Hex, verifySignature, verifySignedManifest } from "../src/main/updater/manifest";
import { NOW, buildRelease, makeKey, pinnedFor, signBytes } from "./helpers";

const key = makeKey("nb-release-2026-a");
const pinned = pinnedFor(key);
const verify = (r: ReturnType<typeof buildRelease>, extra: Record<string, unknown> = {}) =>
  verifySignedManifest({ manifestBytes: r.bytes, sigBytes: r.sig, pinned, expectedKind: "modpack", expectedChannel: "stable", now: NOW, ...extra });

describe("signed manifest verification (section 3.6)", () => {
  it("accepts a correctly signed, well-formed modpack manifest", () => {
    const r = buildRelease({ key });
    const v = verify(r);
    expect(v.errors).toEqual([]);
    expect(v.valid).toBe(true);
    expect(v.keyId).toBe(key.keyId);
    expect(v.manifest?.version).toBe("2.0.0");
    expect(v.manifestSha256).toBe(sha256Hex(r.bytes));
  });

  it("rejects a tampered manifest (one byte flipped)", () => {
    const r = buildRelease({ key });
    const bad = Buffer.from(r.bytes);
    bad[bad.indexOf(Buffer.from("2.0.0"))] = "3".charCodeAt(0);
    const v = verify({ ...r, bytes: bad });
    expect(v.valid).toBe(false);
    expect(v.manifest).toBeNull();
    expect(v.errors.join()).toMatch(/signature verification failed/);
  });

  it("rejects a manifest signed by the right key over different bytes (appended whitespace)", () => {
    const r = buildRelease({ key });
    expect(verify({ ...r, bytes: Buffer.concat([r.bytes, Buffer.from(" ")]) }).valid).toBe(false);
  });

  it("verifies the signature BEFORE parsing: garbage bytes with a bad signature report a signature error, not a JSON error", () => {
    const garbage = Buffer.from("{ this is not json");
    const v = verifySignedManifest({ manifestBytes: garbage, sigBytes: signBytes(Buffer.from("other"), key), pinned, expectedKind: "modpack", expectedChannel: "stable", now: NOW });
    expect(v.valid).toBe(false);
    expect(v.errors.join()).toMatch(/signature/i);
    expect(v.errors.join()).not.toMatch(/JSON/);
  });

  it("only reaches the JSON parser after a valid signature (validly signed garbage reports a JSON error)", () => {
    const garbage = Buffer.from("{ this is not json");
    const v = verifySignedManifest({ manifestBytes: garbage, sigBytes: signBytes(garbage, key), pinned, expectedKind: "modpack", expectedChannel: "stable", now: NOW });
    expect(v.valid).toBe(false);
    expect(v.errors.join()).toMatch(/not valid JSON/);
  });

  it("rejects an unknown keyId", () => {
    const r = buildRelease({ key: makeKey("someone-else") });
    const v = verify(r);
    expect(v.valid).toBe(false);
    expect(v.errors.join()).toMatch(/not a pinned release key/);
  });

  it("rejects a revoked keyId even though it is pinned and the signature is valid", () => {
    const r = buildRelease({ key });
    const v = verify(r, { pinned: { keys: pinned.keys, revoked: [key.keyId] } });
    expect(v.valid).toBe(false);
    expect(v.errors.join()).toMatch(/revoked/);
  });

  it("rejects a signature made by a different key that claims a pinned keyId", () => {
    const impostor = { ...makeKey(key.keyId) };
    const r = buildRelease({ key: impostor });
    expect(verify(r).valid).toBe(false);
  });

  it("rejects malformed signature envelopes", () => {
    const r = buildRelease({ key });
    for (const sig of ["not json", "[]", JSON.stringify({ alg: "Ed25519", keyId: key.keyId }), JSON.stringify({ alg: "RS256", keyId: key.keyId, sig: "A".repeat(86) }), JSON.stringify({ alg: "Ed25519", keyId: key.keyId, sig: "short" }), JSON.stringify({ alg: "Ed25519", keyId: key.keyId, sig: "A".repeat(86), extra: 1 })]) {
      expect(verify({ ...r, sig: Buffer.from(sig) }).valid, sig).toBe(false);
    }
  });

  it("is domain separated: a signature over the raw bytes without the prefix is rejected", () => {
    const r = buildRelease({ key });
    const { sign } = require("node:crypto") as typeof import("node:crypto");
    const sig = sign(null, r.bytes, key.privateKey).toString("base64url");
    expect(verify({ ...r, sig: Buffer.from(JSON.stringify({ alg: "Ed25519", keyId: key.keyId, sig })) }).valid).toBe(false);
  });

  it("rejects when no key is pinned at all (fresh build before release maintainer pins a key)", () => {
    const r = buildRelease({ key });
    expect(() => verifySignature(r.bytes, r.sig, { keys: {}, revoked: [] })).toThrow(/not a pinned release key/);
  });

  describe("sequence (rollback / freeze protection)", () => {
    it("rejects a lower sequence than last accepted", () => {
      const r = buildRelease({ key, sequence: 4 });
      const v = verify(r, { lastAccepted: { sequence: 5, manifestSha256: "0".repeat(64) } });
      expect(v.valid).toBe(false);
      expect(v.errors.join()).toMatch(/rollback rejected/);
    });
    it("rejects the same sequence with different bytes (freeze attack)", () => {
      const r = buildRelease({ key, sequence: 5 });
      const v = verify(r, { lastAccepted: { sequence: 5, manifestSha256: "f".repeat(64) } });
      expect(v.valid).toBe(false);
      expect(v.errors.join()).toMatch(/freeze\/rollback/);
    });
    it("accepts the same sequence with identical bytes, and any higher sequence", () => {
      const r = buildRelease({ key, sequence: 5 });
      expect(verify(r, { lastAccepted: { sequence: 5, manifestSha256: sha256Hex(r.bytes) } }).valid).toBe(true);
      expect(verify(buildRelease({ key, sequence: 6 }), { lastAccepted: { sequence: 5, manifestSha256: "f".repeat(64) } }).valid).toBe(true);
    });
  });

  describe("expiry", () => {
    it("rejects an expired manifest", () => {
      const r = buildRelease({ key, expiresAt: "2026-12-10T00:00:00Z" });
      const v = verify(r);
      expect(v.valid).toBe(false);
      expect(v.errors.join()).toMatch(/expired/);
    });
    it("allowExpired lets an installed version be validated offline", () => {
      expect(verify(buildRelease({ key, expiresAt: "2026-12-10T00:00:00Z" }), { allowExpired: true }).valid).toBe(true);
    });
  });

  describe("shape and path rules inside a validly signed manifest", () => {
    const bad = (mutate: (m: Record<string, unknown>) => void) => verify(buildRelease({ key, mutate }));
    const files = (m: Record<string, unknown>) => m.files as Array<Record<string, unknown>>;

    it("rejects CON.jar, traversal, absolute, backslash and unmanaged-root paths", () => {
      for (const p of ["mods/CON.jar", "mods/../../x.jar", "/mods/x.jar", "mods\\x.jar", "saves/x.dat"]) {
        const v = bad((m) => { files(m)[0]!.path = p; });
        expect(v.valid, p).toBe(false);
      }
    });
    it("rejects case-insensitive duplicate paths", () => {
      const v = bad((m) => { files(m)[1]!.path = String(files(m)[0]!.path).toUpperCase().replace("MODS/", "mods/"); });
      expect(v.valid).toBe(false);
      expect(v.errors.join()).toMatch(/duplicate/);
    });
    it("rejects file URLs outside the authorized origins", () => {
      expect(bad((m) => { files(m)[0]!.url = "https://evil.example/x.jar"; }).valid).toBe(false);
      expect(bad((m) => { files(m)[0]!.url = "http://nightbeam.dev/di2-releases/x.jar"; }).valid).toBe(false);
    });
    it("rejects unknown fields, wrong kind/channel/season/minecraft/java/protocol", () => {
      expect(bad((m) => { m.extra = 1; }).valid).toBe(false);
      expect(bad((m) => { m.kind = "launcher"; }).valid).toBe(false);
      expect(bad((m) => { m.channel = "beta"; }).valid).toBe(false);
      expect(bad((m) => { m.season = "season-1"; }).valid).toBe(false);
      expect(bad((m) => { m.minecraft = "1.20.1"; }).valid).toBe(false);
      expect(bad((m) => { m.requiredJavaVersion = 17; }).valid).toBe(false);
      expect(bad((m) => { m.protocolVersion = 99; }).valid).toBe(false);
      expect(bad((m) => { files(m)[0]!.extra = true; }).valid).toBe(false);
    });
    it("rejects bad hashes, sizes and unknown presets", () => {
      expect(bad((m) => { files(m)[0]!.sha256 = "ABC"; }).valid).toBe(false);
      expect(bad((m) => { files(m)[0]!.size = 0; }).valid).toBe(false);
      expect(bad((m) => { files(m)[0]!.preset = "ultra"; }).valid).toBe(false);
    });
    it("enforces the preset rules of the normative verifier (shader flags, exactly three presets)", () => {
      expect(bad((m) => { (m.presets as Array<Record<string, unknown>>)[0]!.shaderPackEnabled = true; }).valid).toBe(false);
      expect(bad((m) => { (m.presets as unknown[]).pop(); }).valid).toBe(false);
    });
    it("requires non-empty release notes", () => {
      expect(bad((m) => { m.releaseNotes = []; }).valid).toBe(false);
    });
  });

  it("compareSemver orders versions", () => {
    expect(compareSemver("2.0.1", "2.0.0")).toBeGreaterThan(0);
    expect(compareSemver("2.0.0", "2.0.0")).toBe(0);
    expect(compareSemver("1.9.9", "2.0.0")).toBeLessThan(0);
    expect(compareSemver("2.10.0", "2.9.0")).toBeGreaterThan(0);
  });
});

// The normative verifier lives in modpack/. When it is present, both implementations must agree.
const normative = path.resolve(__dirname, "../../modpack/scripts/verify-manifest.mjs");
describe.skipIf(!fs.existsSync(normative))("agrees with modpack/scripts/verify-manifest.mjs", () => {
  it("accepts and rejects the same manifests", async () => {
    const ref = (await import(pathToFileURL(normative).href)) as { verifySignedManifest: (o: Record<string, unknown>) => { valid: boolean; errors: string[] } };
    const cases: Array<[string, ReturnType<typeof buildRelease>, Record<string, unknown>]> = [
      ["valid", buildRelease({ key }), {}],
      ["expired", buildRelease({ key, expiresAt: "2026-12-10T00:00:00Z" }), {}],
      ["traversal", buildRelease({ key, mutate: (m) => { (m.files as Array<Record<string, unknown>>)[0]!.path = "mods/../x.jar"; } }), {}],
      ["CON", buildRelease({ key, mutate: (m) => { (m.files as Array<Record<string, unknown>>)[0]!.path = "mods/CON.jar"; } }), {}],
      ["shader flag", buildRelease({ key, mutate: (m) => { (m.presets as Array<Record<string, unknown>>)[0]!.shaderPackEnabled = true; } }), {}],
      ["downgrade", buildRelease({ key, sequence: 2 }), { lastAccepted: { sequence: 3, manifestSha256: "0".repeat(64) } }],
    ];
    for (const [name, r, extra] of cases) {
      const mine = verify(r, extra);
      const theirs = ref.verifySignedManifest({
        manifestBytes: r.bytes, sigBytes: r.sig, pinnedKeys: pinned.keys, revokedKeyIds: [], expectedKind: "modpack", expectedChannel: "stable", now: NOW, ...extra,
      });
      expect(mine.valid, `${name}: mine=${mine.errors.join(" | ")} theirs=${theirs.errors.join(" | ")}`).toBe(theirs.valid);
    }
  });
});
