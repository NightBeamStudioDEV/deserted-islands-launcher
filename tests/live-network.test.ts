// Opt-in tests that talk to the real internet (Adoptium, GitHub CDN, Mojang, Fabric). Run with:  NB_LIVE=1 npx vitest run tests/live-network.test.ts
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ensureJava, existingJava } from "../src/main/minecraft/java-runtime";
import { ReleaseState } from "../src/main/updater/release-state";
import { rmrf, tmpDir } from "./helpers";

const live = process.env.NB_LIVE === "1";
const dir = live ? tmpDir("nb-live-") : "";
afterAll(() => dir && rmrf(dir));

describe.skipIf(!live)("live: Temurin JRE 21 install through the real Adoptium API", () => {
  it("downloads, SHA-256 verifies, safely extracts and runs java -version", { timeout: 300_000 }, async () => {
    const runtimeDir = path.join(dir, "runtime");
    const progress: string[] = [];
    // nightbeam.dev has no runtime manifest yet: answer 404 so the Adoptium path is exercised deterministically.
    const f: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return url.startsWith("https://nightbeam.dev/") ? Promise.resolve(new Response("", { status: 404 })) : fetch(input, init);
    };
    const exe = await ensureJava({
      runtimeDir, fetch: f, pinned: { keys: {}, revoked: [] }, releaseState: new ReleaseState(path.join(dir, "rs.json")), channel: "stable",
      onProgress: (p) => { if (!progress.includes(p.phase)) progress.push(p.phase); },
      log: { info: console.log, warn: console.warn },
    });
    expect(exe).toBe(path.join(runtimeDir, "java-21", "bin", process.platform === "win32" ? "java.exe" : "java"));
    expect(await existingJava(runtimeDir)).toBe(exe);
    expect(progress).toEqual(["downloading", "extracting", "verifying"]);
  });
});

describe.skipIf(!live)("live: Minecraft 1.21.4 + Fabric through @xmcl/installer", () => {
  it("installs the game, libraries, assets and the Fabric profile, and resolves a launch command", { timeout: 900_000 }, async () => {
    const { installMinecraft, isMinecraftInstalled, resolveLaunchVersion, fabricVersionId } = await import("../src/main/minecraft/installer");
    const { buildLaunchOption } = await import("../src/main/minecraft/launch");
    const root = path.join(dir, "instances", "season2");
    const phases = new Set<string>();
    const id = await installMinecraft({ root, minecraft: "1.21.4", fabricLoader: "0.16.9", onProgress: (p) => phases.add(p.phase), log: { info: console.log, warn: console.warn } });
    expect(id).toBe(fabricVersionId("1.21.4", "0.16.9"));
    expect(isMinecraftInstalled(root, "1.21.4", "0.16.9")).toBe(true);
    expect([...phases]).toEqual(expect.arrayContaining(["metadata", "libraries", "assets"]));
    const resolved = await resolveLaunchVersion(root, id);
    expect(resolved.mainClass).toContain("fabricmc");
    expect(resolved.minecraftVersion).toBe("1.21.4");
    const opt = buildLaunchOption({
      root, versionId: id, javaPath: "java", ramMiB: 4096, profile: { name: "mira_k", uuid: "11111111-2222-3333-4444-555555555555" }, serverId: "s", serverAddress: "event-server.example",
      modpackVersion: "2.0.0", requestGrant: async () => ({ ok: false, code: "x", message: "x" }), onLog: () => undefined, onExit: () => undefined,
    });
    expect(opt.quickPlayMultiplayer).toBe("event-server.example");
  });
});
