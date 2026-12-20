import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveJavaSource, javaExecutable } from "../src/main/minecraft/java-runtime";
import { HashMismatchError, NetworkPolicyError, SizeLimitError, downloadVerified, readBounded, runPool, secureFetch } from "../src/main/net/http";
import { ReleaseState } from "../src/main/updater/release-state";
import { RELEASES_BASE } from "../src/shared/constants";
import { FakeServer, NOW, makeKey, pinnedFor, rmrf, sha256, signBytes, tmpDir } from "./helpers";

let dir = "";
beforeEach(() => (dir = tmpDir()));
afterEach(() => rmrf(dir));

describe("secureFetch", () => {
  it("follows same-origin redirects", async () => {
    const s = new FakeServer();
    s.routes.set("https://nightbeam.dev/b", Buffer.from("ok"));
    s.redirects.set("https://nightbeam.dev/a", "/b");
    const res = await secureFetch(s.fetch, "https://nightbeam.dev/a");
    expect(await res.text()).toBe("ok");
  });
  it("rejects cross-origin redirects (rule 1), including look-alike hosts and http downgrades", async () => {
    for (const to of ["https://evil.example/x", "https://nightbeam.dev.evil.example/x", "http://nightbeam.dev/x", "https://nightbeam.dev:8443/x"]) {
      const s = new FakeServer();
      s.redirects.set("https://nightbeam.dev/a", to);
      await expect(secureFetch(s.fetch, "https://nightbeam.dev/a"), to).rejects.toBeInstanceOf(NetworkPolicyError);
    }
  });
  it("allows a redirect only to an explicitly listed host", async () => {
    const s = new FakeServer();
    s.redirects.set("https://github.com/a", "https://objects.githubusercontent.com/b");
    s.routes.set("https://objects.githubusercontent.com/b", Buffer.from("x"));
    await expect(secureFetch(s.fetch, "https://github.com/a")).rejects.toBeInstanceOf(NetworkPolicyError);
    expect((await secureFetch(s.fetch, "https://github.com/a", { redirectHosts: ["objects.githubusercontent.com"] })).status).toBe(200);
  });
  it("refuses plain http and redirect loops", async () => {
    const s = new FakeServer();
    await expect(secureFetch(s.fetch, "http://nightbeam.dev/a")).rejects.toBeInstanceOf(NetworkPolicyError);
    s.redirects.set("https://nightbeam.dev/a", "https://nightbeam.dev/b");
    s.redirects.set("https://nightbeam.dev/b", "https://nightbeam.dev/a");
    await expect(secureFetch(s.fetch, "https://nightbeam.dev/a")).rejects.toBeInstanceOf(NetworkPolicyError);
  });
});

describe("readBounded", () => {
  it("reads small bodies and aborts oversized ones", async () => {
    expect((await readBounded(new Response("hello"), 100)).toString()).toBe("hello");
    await expect(readBounded(new Response("x".repeat(500)), 100)).rejects.toThrow();
  });
});

describe("downloadVerified", () => {
  const url = "https://nightbeam.dev/di2-releases/f.bin";
  const body = Buffer.from("0123456789abcdef".repeat(50));
  const base = () => {
    const s = new FakeServer();
    s.routes.set(url, body);
    return s;
  };
  const opts = (s: FakeServer, over: Partial<Parameters<typeof downloadVerified>[0]> = {}) => ({ fetch: s.fetch, url, dest: path.join(dir, "f.bin"), expectedSize: body.length, sha256: sha256(body), sleep: async () => undefined, ...over });

  it("downloads, verifies size + sha256 and renames atomically", async () => {
    const seen: number[] = [];
    await downloadVerified(opts(base(), { onBytes: (n) => seen.push(n) }));
    expect(fs.readFileSync(path.join(dir, "f.bin"))).toEqual(body);
    expect(fs.existsSync(path.join(dir, "f.bin.part"))).toBe(false);
    expect(seen.reduce((a, b) => a + b, 0)).toBe(body.length);
  });
  it("rejects a hash mismatch, deletes the partial, and does not retry", async () => {
    const s = base();
    await expect(downloadVerified(opts(s, { sha256: "0".repeat(64) }))).rejects.toBeInstanceOf(HashMismatchError);
    expect(s.requests).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, "f.bin"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "f.bin.part"))).toBe(false);
  });
  it("rejects servers that announce or stream more than the manifest size", async () => {
    await expect(downloadVerified(opts(base(), { expectedSize: body.length - 10 }))).rejects.toBeInstanceOf(SizeLimitError);
    const s = base();
    s.fetch = async () => new Response(new ReadableStream({ start(c) { c.enqueue(body); c.enqueue(body); c.close(); } }), { status: 200 });
    await expect(downloadVerified(opts(s))).rejects.toBeInstanceOf(SizeLimitError);
    expect(fs.existsSync(path.join(dir, "f.bin"))).toBe(false);
  });
  it("retries transient failures with backoff", async () => {
    const s = base();
    let n = 0;
    const inner = s.fetch;
    s.fetch = async (i, init) => (n++ < 2 ? new Response("", { status: 503 }) : inner(i, init));
    await downloadVerified(opts(s));
    expect(n).toBe(3);
  });
  it("gives up after the configured attempts", async () => {
    const s = base();
    s.fetch = async () => new Response("", { status: 503 });
    await expect(downloadVerified(opts(s, { attempts: 2 }))).rejects.toThrow(/503/);
  });
  it("refuses a cross-origin redirect during a download", async () => {
    const s = base();
    s.redirects.set(url, "https://evil.example/f.bin");
    await expect(downloadVerified(opts(s))).rejects.toBeInstanceOf(NetworkPolicyError);
  });
  it("runPool runs with bounded concurrency and stops after the first failure", async () => {
    let active = 0;
    let peak = 0;
    await runPool([1, 2, 3, 4, 5, 6, 7, 8], 3, async () => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
    });
    expect(peak).toBe(3);
    const ran: number[] = [];
    await expect(runPool([1, 2, 3, 4, 5, 6], 1, async (n) => { ran.push(n); if (n === 2) throw new Error("x"); })).rejects.toThrow("x");
    expect(ran).toEqual([1, 2]);
  });
});

describe("Java runtime source (section 3.6.3 rule 6 / deliverable 4)", () => {
  const key = makeKey("nb-release-2026-a");
  const runtimeManifest = (files: Array<{ path: string; data: Buffer }>, over: Record<string, unknown> = {}) => {
    const m = {
      schema: "nightbeam.di2.manifest/1", kind: "runtime", channel: "stable", season: "season-2", version: "21.0.5", sequence: 1,
      issuedAt: "2026-12-01T00:00:00Z", expiresAt: "2027-06-01T00:00:00Z", minLauncherVersion: "2.0.0", minecraft: "1.21.4", fabricLoader: "0.16.9",
      requiredJavaVersion: 21, protocolVersion: 1, presets: [], releaseNotes: "Temurin 21.0.5 JRE",
      files: files.map((f) => ({ path: f.path, size: f.data.length, sha256: sha256(f.data), url: `${RELEASES_BASE}${f.path}`, optional: false, preset: null })),
      ...over,
    };
    const bytes = Buffer.from(JSON.stringify(m));
    return { bytes, sig: signBytes(bytes, key) };
  };
  const deps = (s: FakeServer, over: Record<string, unknown> = {}) => ({
    runtimeDir: path.join(dir, "runtime"), fetch: s.fetch, pinned: pinnedFor(key), releaseState: new ReleaseState(path.join(dir, "rs.json")), channel: "stable" as const,
    platform: "win32" as NodeJS.Platform, arch: "x64", now: () => NOW, ...over,
  });
  const publish = (s: FakeServer, m: { bytes: Buffer; sig: Buffer }) => {
    s.routes.set(`${RELEASES_BASE}runtime/stable/manifest.json`, m.bytes);
    s.routes.set(`${RELEASES_BASE}runtime/stable/manifest.json.sig`, m.sig);
  };
  const adoptium = (link: string, name: string, checksum = "a".repeat(64)) =>
    JSON.stringify([{ binary: { package: { link, checksum, size: 46_000_000, name } } }]);
  const adoptiumUrl = /^https:\/\/api\.adoptium\.net\/v3\/assets\/latest\/21\/hotspot\?architecture=x64&image_type=jre&os=windows&vendor=eclipse$/;

  it("prefers the Ed25519-signed runtime manifest and takes its SHA-256", async () => {
    const s = new FakeServer();
    const jre = Buffer.from("jre-zip-bytes");
    publish(s, runtimeManifest([{ path: "runtime/temurin-21-jre-windows-x64.zip", data: jre }, { path: "runtime/temurin-21-jre-linux-x64.tar.gz", data: Buffer.from("l") }]));
    const src = await resolveJavaSource(deps(s));
    expect(src).toMatchObject({ origin: "signed-manifest", sha256: sha256(jre), kind: "zip", name: "temurin-21-jre-windows-x64.zip" });
  });
  it("selects the tar.gz for Linux and macOS", async () => {
    const s = new FakeServer();
    publish(s, runtimeManifest([{ path: "runtime/temurin-21-jre-linux-x64.tar.gz", data: Buffer.from("l") }, { path: "runtime/temurin-21-jre-mac-aarch64.tar.gz", data: Buffer.from("m") }]));
    expect(await resolveJavaSource(deps(s, { platform: "linux" }))).toMatchObject({ kind: "tar.gz", name: "temurin-21-jre-linux-x64.tar.gz" });
    expect(await resolveJavaSource(deps(s, { platform: "darwin", arch: "arm64" }))).toMatchObject({ name: "temurin-21-jre-mac-aarch64.tar.gz" });
  });
  it("a tampered or wrongly signed runtime manifest is an error, never a silent fallback to the API", async () => {
    const s = new FakeServer();
    const m = runtimeManifest([{ path: "runtime/temurin-21-jre-windows-x64.zip", data: Buffer.from("x") }]);
    publish(s, { bytes: Buffer.concat([m.bytes, Buffer.from(" ")]), sig: m.sig });
    await expect(resolveJavaSource(deps(s))).rejects.toThrow(/runtime manifest rejected/);
    expect(s.requests.some((r) => r.url.includes("adoptium"))).toBe(false);
  });
  it("falls back to the Adoptium API (checksum from the API) when no runtime manifest is published", async () => {
    const s = new FakeServer();
    const link = "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.5%2B11/OpenJDK21U-jre_x64_windows_hotspot_21.0.5_11.zip";
    const inner = s.fetch;
    s.fetch = async (i, init) => {
      const u = typeof i === "string" ? i : (i as Request).url;
      return adoptiumUrl.test(u) ? new Response(adoptium(link, "OpenJDK21U-jre_x64_windows_hotspot_21.0.5_11.zip", "B".repeat(64))) : inner(i, init);
    };
    const src = await resolveJavaSource(deps(s));
    expect(src).toMatchObject({ origin: "adoptium-api", sha256: "b".repeat(64), kind: "zip", url: link });
  });
  it("rejects Adoptium packages from unexpected hosts or of the wrong archive type", async () => {
    for (const [link, name] of [["https://evil.example/jre.zip", "jre.zip"], ["https://github.com/a/b/jre.tar.gz", "jre.tar.gz"]] as const) {
      const s = new FakeServer();
      const inner = s.fetch;
      s.fetch = async (i, init) => {
        const u = typeof i === "string" ? i : (i as Request).url;
        return adoptiumUrl.test(u) ? new Response(adoptium(link, name)) : inner(i, init);
      };
      await expect(resolveJavaSource(deps(s)), link).rejects.toThrow(/unexpected/);
    }
  });
  it("installs into <userData>/runtime/java-21", () => {
    expect(javaExecutable(path.join(dir, "runtime"), "win32")).toBe(path.join(dir, "runtime", "java-21", "bin", "java.exe"));
    expect(javaExecutable("/r", "linux")).toBe(path.join("/r", "java-21", "bin", "java"));
  });
});
