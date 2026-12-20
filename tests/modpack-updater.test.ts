import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InstanceLock, LockHeldError } from "../src/main/updater/instance-lock";
import { ModpackUpdater, wantsFile, type CheckStatus } from "../src/main/updater/modpack-updater";
import { ReleaseState } from "../src/main/updater/release-state";
import { FakeServer, NOW, buildRelease, makeKey, pinnedFor, rmrf, sha256, tmpDir } from "./helpers";

const key = makeKey("nb-release-2026-a");
let dir = "";
let inst = "";
let server: FakeServer;
let state: ReleaseState;

const logs: string[] = [];
const log = { info: (...a: unknown[]) => logs.push(a.join(" ")), warn: (...a: unknown[]) => logs.push(a.join(" ")) };

function make(overrides: Partial<ConstructorParameters<typeof ModpackUpdater>[0]> = {}) {
  return new ModpackUpdater({
    instanceDir: inst,
    releaseState: state,
    pinned: pinnedFor(key),
    fetch: server.fetch,
    now: () => NOW,
    sleep: async () => undefined,
    log,
    ...overrides,
  });
}
const read = (rel: string) => fs.readFileSync(path.join(inst, rel), "utf8");
const exists = (rel: string) => fs.existsSync(path.join(inst, rel));
async function checked(u: ModpackUpdater): Promise<Extract<CheckStatus, { manifest: unknown }>> {
  const c = await u.check("stable");
  if (!("manifest" in c)) throw new Error(`unexpected check status ${c.status}: ${JSON.stringify(c)}`);
  return c;
}

beforeEach(() => {
  dir = tmpDir();
  inst = path.join(dir, "instances", "season2");
  fs.mkdirSync(inst, { recursive: true });
  state = new ReleaseState(path.join(dir, "state", "release-state.json"));
  server = new FakeServer();
  logs.length = 0;
});
afterEach(() => rmrf(dir));

describe("check()", () => {
  it("reports not-installed for a verified manifest and commits its sequence", async () => {
    server.publish(buildRelease({ key, sequence: 7 }));
    const c = await make().check("stable");
    expect(c.status).toBe("not-installed");
    expect(state.get("modpack", "stable")?.sequence).toBe(7);
  });

  it("rejects a tampered manifest and installs nothing", async () => {
    const r = buildRelease({ key });
    const bad = Buffer.from(r.bytes);
    bad[bad.indexOf(Buffer.from("2.0.0"))] = "9".charCodeAt(0);
    server.publish({ ...r, bytes: bad });
    const c = await make().check("stable");
    expect(c.status).toBe("rejected");
    expect(state.get("modpack", "stable")).toBeNull();
  });

  it("rejects an unknown or revoked key", async () => {
    server.publish(buildRelease({ key: makeKey("rogue") }));
    expect((await make().check("stable")).status).toBe("rejected");
    server.publish(buildRelease({ key }));
    const revoked = make({ pinned: { ...pinnedFor(key), revoked: [key.keyId] } });
    expect((await revoked.check("stable")).status).toBe("rejected");
  });

  it("rejects a sequence downgrade after a newer release was accepted", async () => {
    server.publish(buildRelease({ key, version: "2.0.1", sequence: 5 }));
    expect((await make().check("stable")).status).toBe("not-installed");
    server.publish(buildRelease({ key, version: "2.0.0", sequence: 4 })); // replayed older, validly signed release
    const c = await make().check("stable");
    expect(c.status).toBe("rejected");
    expect(c.status === "rejected" && c.errors.join()).toMatch(/rollback rejected/);
    expect(state.get("modpack", "stable")?.sequence).toBe(5);
  });

  it("rejects the same sequence with different content", async () => {
    server.publish(buildRelease({ key, sequence: 5 }));
    await make().check("stable");
    server.publish(buildRelease({ key, sequence: 5, version: "2.0.9" }));
    expect((await make().check("stable")).status).toBe("rejected");
  });

  it("is offline when the manifest cannot be fetched and keeps the installed version launchable", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c0 = await checked(u);
    await u.apply(c0.manifest, c0.verify.manifestSha256, "stable", "balanced");
    server.failFor = () => new TypeError("fetch failed");
    const c = await u.check("stable");
    expect(c.status).toBe("offline");
    expect(c.status === "offline" && c.installed?.version).toBe("2.0.0");
  });

  it("an expired manifest is never installed but the installed version stays playable", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c0 = await checked(u);
    await u.apply(c0.manifest, c0.verify.manifestSha256, "stable", "balanced");
    const later = make({ now: () => Date.parse("2027-03-01T00:00:00Z") });
    const c = await later.check("stable");
    expect(c.status).toBe("expired");
    expect(c.status === "expired" && c.installed?.version).toBe("2.0.0");
  });

  it("refuses a cross-origin redirect of the manifest", async () => {
    const r = buildRelease({ key });
    server.publish(r);
    server.redirects.set(`${r.base}manifest.json`, "https://evil.example/manifest.json");
    expect((await make().check("stable")).status).toBe("offline");
  });
});

describe("apply()", () => {
  it("installs only the files wanted by the preset, hash verified, with state and no staging left over", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c = await checked(u);
    const res = await u.apply(c.manifest, c.verify.manifestSha256, "stable", "balanced");
    expect(res).toMatchObject({ status: "installed", version: "2.0.0" });
    expect(read("mods/fabric-api.jar")).toBe("fabric-api-bytes");
    expect(read("mods/sodium.jar")).toBe("sodium-bytes"); // balanced
    expect(exists("shaderpacks/cinematic.zip")).toBe(false); // cinematic only
    expect(exists("presets/balanced/options.txt")).toBe(true);
    expect(exists("presets/cinematic/options.txt")).toBe(false);
    const st = u.readInstalled()!;
    expect(st.version).toBe("2.0.0");
    expect(st.files["mods/fabric-api.jar"]!.sha256).toBe(sha256(Buffer.from("fabric-api-bytes")));
    expect(fs.readdirSync(path.join(inst, ".staging"))).toEqual([]);
    expect(exists(".nb-lock")).toBe(false);
  });

  it("the performance preset skips balanced-and-above files", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c = await checked(u);
    await u.apply(c.manifest, c.verify.manifestSha256, "stable", "performance");
    expect(exists("mods/sodium.jar")).toBe(false);
    expect(exists("mods/fabric-api.jar")).toBe(true);
  });

  it("wantsFile follows the preset ladder", () => {
    expect(wantsFile({ path: "mods/a.jar", preset: null }, "performance")).toBe(true);
    expect(wantsFile({ path: "mods/a.jar", preset: "balanced" }, "performance")).toBe(false);
    expect(wantsFile({ path: "mods/a.jar", preset: "balanced" }, "cinematic")).toBe(true);
    expect(wantsFile({ path: "presets/balanced/options.txt", preset: "balanced" }, "cinematic")).toBe(false);
    expect(wantsFile({ path: "presets/cinematic/options.txt", preset: "cinematic" }, "cinematic")).toBe(true);
  });

  it("aborts on a SHA-256 mismatch from the CDN and leaves the live instance untouched", async () => {
    const r = buildRelease({ key });
    server.publish(r);
    const u = make();
    const c1 = await checked(u);
    await u.apply(c1.manifest, c1.verify.manifestSha256, "stable", "balanced");
    const r2 = buildRelease({ key, version: "2.0.1", sequence: 2, files: [
      { path: "mods/fabric-api.jar", data: Buffer.from("fabric-api-v2"), preset: null },
      { path: "presets/performance/options.txt", data: Buffer.from("p"), preset: "performance" },
      { path: "presets/balanced/options.txt", data: Buffer.from("b"), preset: "balanced" },
      { path: "presets/cinematic/options.txt", data: Buffer.from("c"), preset: "cinematic" },
    ] });
    server.publish(r2);
    server.routes.set(`${r2.base}files/mods/fabric-api.jar`, Buffer.from("fabric-api-XX")); // same size as the manifest says, different bytes
    const c2 = await checked(u);
    await expect(u.apply(c2.manifest, c2.verify.manifestSha256, "stable", "balanced")).rejects.toThrow(/sha-?256|hash|mismatch/i);
    expect(read("mods/fabric-api.jar")).toBe("fabric-api-bytes");
    expect(u.readInstalled()!.version).toBe("2.0.0");
    expect(exists(".nb-lock")).toBe(false);
  });

  it("refuses a download larger than the manifest size (size cap)", async () => {
    const r = buildRelease({ key });
    server.publish(r);
    server.routes.set(`${r.base}files/mods/fabric-api.jar`, Buffer.alloc(5000, 1));
    const u = make();
    const c = await checked(u);
    await expect(u.apply(c.manifest, c.verify.manifestSha256, "stable", "balanced")).rejects.toThrow();
    expect(exists("mods/fabric-api.jar")).toBe(false);
  });

  it("defers the update when the game holds .nb-lock, and changes nothing", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c = await checked(u);
    const gameLock = new InstanceLock(inst).acquire("game");
    const res = await u.apply(c.manifest, c.verify.manifestSha256, "stable", "balanced");
    expect(res).toEqual({ status: "deferred", reason: "game-running" });
    expect(exists("mods")).toBe(false);
    expect(u.readInstalled()).toBeNull();
    gameLock.release();
    expect((await u.apply(c.manifest, c.verify.manifestSha256, "stable", "balanced")).status).toBe("installed");
  });

  it("does an atomic swap: a failure mid-swap rolls back to the previous version exactly", async () => {
    server.publish(buildRelease({ key }));
    const u0 = make();
    const c1 = await checked(u0);
    await u0.apply(c1.manifest, c1.verify.manifestSha256, "stable", "balanced");
    fs.writeFileSync(path.join(inst, "mods", "fabric-api.jar.marker"), "x"); // not managed, will be quarantined on update
    fs.unlinkSync(path.join(inst, "mods", "fabric-api.jar.marker"));

    const r2 = buildRelease({ key, version: "2.0.1", sequence: 2, files: [
      { path: "mods/fabric-api.jar", data: Buffer.from("fabric-api-NEW!"), preset: null },
      { path: "mods/sodium.jar", data: Buffer.from("sodium-NEW"), preset: "balanced" },
      { path: "config/nightbeam-event-client.json", data: Buffer.from('{"a":2}'), preset: null },
      { path: "presets/performance/options.txt", data: Buffer.from("p2"), preset: "performance" },
      { path: "presets/balanced/options.txt", data: Buffer.from("b2"), preset: "balanced" },
      { path: "presets/cinematic/options.txt", data: Buffer.from("c2"), preset: "cinematic" },
    ] });
    server.publish(r2);
    const before = { mods: read("mods/fabric-api.jar"), sodium: read("mods/sodium.jar"), cfg: read("config/nightbeam-event-client.json"), state: fs.readFileSync(path.join(inst, "instance-state.json"), "utf8") };
    let steps = 0;
    const u = make({ hooks: { afterSwapStep: () => { if (++steps === 2) throw new Error("disk exploded mid-swap"); } } });
    const c2 = await checked(u);
    await expect(u.apply(c2.manifest, c2.verify.manifestSha256, "stable", "balanced")).rejects.toThrow(/disk exploded/);
    expect(read("mods/fabric-api.jar")).toBe(before.mods);
    expect(read("mods/sodium.jar")).toBe(before.sodium);
    expect(read("config/nightbeam-event-client.json")).toBe(before.cfg);
    expect(fs.readFileSync(path.join(inst, "instance-state.json"), "utf8")).toBe(before.state);
    expect(u.readInstalled()!.version).toBe("2.0.0");
    expect(await u.verifyInstalled()).toEqual([]);
    expect(exists(".nb-lock")).toBe(false);
    expect(logs.join("\n")).toMatch(/rolling back/);
  });

  it("rolls back when the failure happens right before the state file is written", async () => {
    server.publish(buildRelease({ key }));
    const u0 = make();
    const c1 = await checked(u0);
    await u0.apply(c1.manifest, c1.verify.manifestSha256, "stable", "balanced");
    server.publish(buildRelease({ key, version: "2.0.1", sequence: 2 }));
    const u = make({ hooks: { beforeStateWrite: () => { throw new Error("power loss"); } } });
    const c2 = await checked(u);
    await expect(u.apply(c2.manifest, c2.verify.manifestSha256, "stable", "balanced")).rejects.toThrow(/power loss/);
    expect(u.readInstalled()!.version).toBe("2.0.0");
    expect(await u.verifyInstalled()).toEqual([]);
  });

  it("a successful update replaces mods wholesale, keeps one rollback and reports up-to-date", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c1 = await checked(u);
    await u.apply(c1.manifest, c1.verify.manifestSha256, "stable", "balanced");
    server.publish(buildRelease({ key, version: "2.0.1", sequence: 2, files: [
      { path: "mods/fabric-api.jar", data: Buffer.from("fabric-api-NEW!"), preset: null },
      { path: "presets/performance/options.txt", data: Buffer.from("p2"), preset: "performance" },
      { path: "presets/balanced/options.txt", data: Buffer.from("b2"), preset: "balanced" },
      { path: "presets/cinematic/options.txt", data: Buffer.from("c2"), preset: "cinematic" },
    ] }));
    const c2 = await checked(u);
    expect(c2.status).toBe("update-available");
    const res = await u.apply(c2.manifest, c2.verify.manifestSha256, "stable", "balanced");
    expect(res.status).toBe("installed");
    expect(read("mods/fabric-api.jar")).toBe("fabric-api-NEW!");
    expect(exists("mods/sodium.jar")).toBe(false); // dropped by the new release
    expect(fs.readdirSync(path.join(inst, ".rollback")).length).toBe(1);
    expect((await u.check("stable")).status).toBe("up-to-date");
  });

  it("moves unmanaged jars out of mods/ into mods.quarantine/", async () => {
    server.publish(buildRelease({ key }));
    fs.mkdirSync(path.join(inst, "mods"), { recursive: true });
    fs.writeFileSync(path.join(inst, "mods", "xray.jar"), "cheat");
    const u = make();
    const c = await checked(u);
    await u.apply(c.manifest, c.verify.manifestSha256, "stable", "balanced");
    expect(exists("mods/xray.jar")).toBe(false);
    expect(read("mods.quarantine/xray.jar")).toBe("cheat");
    // and a jar dropped in later is caught by the pre-launch sweep
    fs.writeFileSync(path.join(inst, "mods", "later.jar"), "x");
    expect(await u.quarantineUnmanagedMods()).toEqual(["later.jar"]);
  });

  it("preserves a config file the player edited, and Repair restores managed files", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c1 = await checked(u);
    await u.apply(c1.manifest, c1.verify.manifestSha256, "stable", "balanced");
    fs.writeFileSync(path.join(inst, "config", "nightbeam-event-client.json"), '{"mine":true}');
    server.publish(buildRelease({ key, version: "2.0.1", sequence: 2, files: [
      { path: "mods/fabric-api.jar", data: Buffer.from("fabric-api-bytes"), preset: null },
      { path: "config/nightbeam-event-client.json", data: Buffer.from('{"a":3}'), preset: null },
      { path: "presets/performance/options.txt", data: Buffer.from("p"), preset: "performance" },
      { path: "presets/balanced/options.txt", data: Buffer.from("b"), preset: "balanced" },
      { path: "presets/cinematic/options.txt", data: Buffer.from("c"), preset: "cinematic" },
    ] }));
    const c2 = await checked(u);
    await u.apply(c2.manifest, c2.verify.manifestSha256, "stable", "balanced");
    expect(read("config/nightbeam-event-client.json")).toBe('{"mine":true}');

    fs.writeFileSync(path.join(inst, "mods", "fabric-api.jar"), "CORRUPTED!!!!!!!");
    expect(await u.verifyInstalled()).toContain("mods/fabric-api.jar");
    const c3 = await checked(u);
    const res = await u.apply(c3.manifest, c3.verify.manifestSha256, "stable", "balanced", { repair: true });
    expect(res.status).toBe("installed");
    expect(read("mods/fabric-api.jar")).toBe("fabric-api-bytes");
    expect(read("config/nightbeam-event-client.json")).toBe('{"a":3}'); // repair restores managed config too
  });

  it("re-applying an identical verified install is a no-op", async () => {
    server.publish(buildRelease({ key }));
    const u = make();
    const c = await checked(u);
    await u.apply(c.manifest, c.verify.manifestSha256, "stable", "balanced");
    const again = await checked(u);
    expect(await u.apply(again.manifest, again.verify.manifestSha256, "stable", "balanced")).toEqual({ status: "unchanged", version: "2.0.0" });
  });

  it("resumes an interrupted download with a Range request", async () => {
    const big = Buffer.from("0123456789".repeat(200));
    const r = buildRelease({ key, files: [
      { path: "mods/big.jar", data: big, preset: null },
      { path: "presets/performance/options.txt", data: Buffer.from("p"), preset: "performance" },
      { path: "presets/balanced/options.txt", data: Buffer.from("b"), preset: "balanced" },
      { path: "presets/cinematic/options.txt", data: Buffer.from("c"), preset: "cinematic" },
    ] });
    server.publish(r);
    const url = `${r.base}files/mods/big.jar`;
    let first = true;
    const inner = server.fetch;
    server.fetch = async (input, init) => {
      const u = typeof input === "string" ? input : (input as Request).url;
      if (u === url && first) {
        first = false;
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(c) {
            if (pulls++ === 0) c.enqueue(big.subarray(0, 700));
            else return new Promise<void>((resolve) => setTimeout(() => { c.error(new TypeError("connection reset")); resolve(); }, 30));
          },
        });
        return new Response(body, { status: 200, headers: { "content-length": String(big.length) } });
      }
      return inner(input, init);
    };
    const u = make();
    const c = await checked(u);
    await u.apply(c.manifest, c.verify.manifestSha256, "stable", "balanced");
    expect(read("mods/big.jar")).toBe(big.toString());
    expect(server.requests.some((x) => x.url === url && x.range === "bytes=700-")).toBe(true);
  });
});

describe("InstanceLock (.nb-lock)", () => {
  it("is exclusive and releasable", () => {
    const l = new InstanceLock(inst);
    const h = l.acquire("game");
    expect(() => new InstanceLock(inst).acquire("update")).toThrow(LockHeldError);
    expect(l.isHeld()).toBe(true);
    h.release();
    expect(l.isHeld()).toBe(false);
    expect(() => new InstanceLock(inst).acquire("update")).not.toThrow();
  });
  it("reclaims a stale lock left by a dead process", () => {
    fs.writeFileSync(path.join(inst, ".nb-lock"), JSON.stringify({ pid: 2_147_000_000, purpose: "game" }));
    const l = new InstanceLock(inst);
    expect(l.isHeld()).toBe(false);
    expect(() => l.acquire("update")).not.toThrow();
  });
});

describe("ReleaseState", () => {
  it("only moves forward and survives corruption", () => {
    const f = path.join(dir, "rs.json");
    const rs = new ReleaseState(f);
    rs.commit("modpack", "stable", { sequence: 5, manifestSha256: "a", version: "1.0.0" });
    rs.commit("modpack", "stable", { sequence: 3, manifestSha256: "b", version: "0.9.0" });
    expect(rs.get("modpack", "stable")).toEqual({ sequence: 5, manifestSha256: "a" });
    expect(rs.get("modpack", "beta")).toBeNull();
    fs.writeFileSync(f, "{ corrupt");
    expect(rs.get("modpack", "stable")).toBeNull();
  });
});
