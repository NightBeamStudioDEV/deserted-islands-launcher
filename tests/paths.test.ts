import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PathSafetyError,
  assertAuthorizedReleaseUrl,
  assertNoCaseInsensitiveDuplicates,
  assertNoReparsePoints,
  assertSafeArchiveEntryPath,
  assertSafeManifestPath,
  resolveInside,
} from "../src/main/updater/paths";
import { rmrf, tmpDir } from "./helpers";

describe("manifest path contract (section 3.6.3 rule 5)", () => {
  it.each([
    "mods/fabric-api-0.119.jar",
    "config/nightbeam-event-client.json",
    "resourcepacks/pack.zip",
    "shaderpacks/BSL_v8.zip",
    "presets/performance/options.txt",
    "mods/a+b-1.0.jar",
  ])("accepts %s", (p) => {
    expect(assertSafeManifestPath(p)).toBe(p);
  });

  it.each([
    ["Windows device name CON.jar", "mods/CON.jar"],
    ["device name without extension", "mods/nul"],
    ["device name COM1", "mods/COM1.txt"],
    ["LPT9 in a middle segment", "config/LPT9/x.json"],
    ["parent traversal", "mods/../../evil.jar"],
    ["leading traversal", "../mods/a.jar"],
    ["current-dir segment", "mods/./a.jar"],
    ["absolute posix", "/etc/passwd"],
    ["drive letter", "C:/Windows/system32/a.dll"],
    ["backslash", "mods\\a.jar"],
    ["colon (ADS)", "mods/a.jar:stream"],
    ["trailing dot", "mods/a.jar."],
    ["trailing space", "mods/a.jar "],
    ["empty segment", "mods//a.jar"],
    ["NUL byte", "mods/a\u0000.jar"],
    ["control char", "mods/a\u0001.jar"],
    ["unmanaged root", "saves/world/level.dat"],
    ["unmanaged root options.txt", "options.txt"],
    ["root only", "mods/"],
    ["unicode lookalike", "mods/caf\u00e9.jar"],
    ["too long", `mods/${"a".repeat(200)}.jar`],
  ])("rejects %s", (_n, p) => {
    expect(() => assertSafeManifestPath(p)).toThrow(PathSafetyError);
  });

  it("launcher and runtime manifests have their own single root", () => {
    expect(assertSafeManifestPath("launcher/Setup-2.0.1.exe", "launcher")).toBeTruthy();
    expect(() => assertSafeManifestPath("mods/a.jar", "launcher")).toThrow(PathSafetyError);
    expect(assertSafeManifestPath("runtime/jre-21.zip", "runtime")).toBeTruthy();
    expect(() => assertSafeManifestPath("launcher/x.exe", "runtime")).toThrow(PathSafetyError);
  });

  it("rejects case-insensitive duplicates", () => {
    expect(() => assertNoCaseInsensitiveDuplicates(["mods/A.jar", "mods/a.JAR"])).toThrow(/duplicate/);
    expect(() => assertNoCaseInsensitiveDuplicates(["mods/a.jar", "mods/b.jar"])).not.toThrow();
  });

  it("resolveInside refuses anything that leaves the root", () => {
    const root = path.resolve("/tmp/nb-root");
    expect(resolveInside(root, "mods/a.jar")).toBe(path.join(root, "mods", "a.jar"));
    expect(() => resolveInside(root, "../x")).toThrow(PathSafetyError);
    expect(() => resolveInside(root, "mods/../../x")).toThrow(PathSafetyError);
  });
});

describe("release URL allowlist (rule 4)", () => {
  const ok = "https://nightbeam.dev/di2-releases/modpack/stable/files/mods/a.jar";
  it("accepts nightbeam.dev releases and the Modrinth CDN data prefix", () => {
    expect(assertAuthorizedReleaseUrl(ok).hostname).toBe("nightbeam.dev");
    expect(assertAuthorizedReleaseUrl("https://cdn.modrinth.com/data/AANobbMI/versions/x/sodium.jar").hostname).toBe("cdn.modrinth.com");
  });
  it.each([
    ["http scheme", "http://nightbeam.dev/di2-releases/a.jar"],
    ["other host", "https://evil.example/di2-releases/a.jar"],
    ["look-alike host", "https://nightbeam.dev.evil.example/di2-releases/a.jar"],
    ["userinfo", "https://user:pw@nightbeam.dev/di2-releases/a.jar"],
    ["non-default port", "https://nightbeam.dev:8443/di2-releases/a.jar"],
    ["outside the releases prefix", "https://nightbeam.dev/other/a.jar"],
    ["prefix only", "https://nightbeam.dev/di2-releases/"],
    ["dot-dot", "https://nightbeam.dev/di2-releases/../a.jar"],
    ["encoded dot-dot", "https://nightbeam.dev/di2-releases/%2e%2e/a.jar"],
    ["encoded backslash", "https://nightbeam.dev/di2-releases/a%5c..%5cb.jar"],
    ["whitespace", "https://nightbeam.dev/di2-releases/a b.jar"],
    ["backslash", "https://nightbeam.dev/di2-releases/a\\b.jar"],
    ["modrinth outside /data/", "https://cdn.modrinth.com/other/a.jar"],
    ["empty", ""],
  ])("rejects %s", (_n, u) => {
    expect(() => assertAuthorizedReleaseUrl(u)).toThrow(PathSafetyError);
  });
});

describe("archive entry names", () => {
  it.each(["jdk-21.0.5+11-jre/bin/java.exe", "a/b/c.txt", "legal/java.base/LICENSE"]) ("accepts %s", (n) => {
    expect(assertSafeArchiveEntryPath(n)).toBeTruthy();
  });
  it.each(["../x", "a/../../x", "/abs", "C:/x", "CON.jar", "a/b/NUL", "a\\b", "a b/c", "dir/ends.", "a/%2e%2e/b"])("rejects %s", (n) => {
    expect(() => assertSafeArchiveEntryPath(n)).toThrow(PathSafetyError);
  });
});

describe("reparse point / symlink ancestry", () => {
  let dir = "";
  afterEach(() => rmrf(dir));
  it("refuses a managed path that goes through a junction or symlink", async () => {
    dir = tmpDir();
    const target = path.join(dir, "outside");
    fs.mkdirSync(target);
    const inst = path.join(dir, "inst");
    fs.mkdirSync(inst);
    try {
      fs.symlinkSync(target, path.join(inst, "mods"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // cannot create links in this environment
    }
    await expect(assertNoReparsePoints(inst, "mods/a.jar")).rejects.toThrow(/symlink|reparse/);
  });
  it("accepts plain directories and missing components", async () => {
    dir = tmpDir();
    fs.mkdirSync(path.join(dir, "mods"));
    await expect(assertNoReparsePoints(dir, "mods/new/a.jar")).resolves.toBeUndefined();
  });
});
