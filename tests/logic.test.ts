import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diagnoseExit } from "../src/main/minecraft/diagnostics";
import { FIXED_JVM_FLAGS, buildLaunchOption, sanitizedEnv, type LaunchParams } from "../src/main/minecraft/launch";
import { clampRam, effectiveRamMiB, recommendPreset, recommendedRamMiB } from "../src/main/minecraft/presets";
import { computePrimary, type PrimaryInput } from "../src/main/primary-action";
import { DAY_MS, buildEvents, buildHome, buildNews, classifyNews, type ScheduleInput } from "../src/main/season-view";
import { SettingsStore, settingsPatchSchema, settingsSchema } from "../src/main/settings";
import { chainMatches, checkLauncherUpdate, hexToBase64, parseLatestYml } from "../src/main/updater/launcher-updater";
import { ReleaseState } from "../src/main/updater/release-state";
import { DAYS } from "../src/shared/schedule-data";
import { RELEASES_BASE } from "../src/shared/constants";
import { FakeServer, NOW, buildRelease, makeKey, pinnedFor, rmrf, sha512, signBytes, tmpDir } from "./helpers";

const GiB = 1024 ** 3;
let dir = "";
beforeEach(() => (dir = tmpDir()));
afterEach(() => rmrf(dir));

describe("graphics presets and memory", () => {
  it("auto-selects performance below 12 GiB of RAM or with few cores", () => {
    expect(recommendPreset(8 * GiB, 16)).toBe("performance");
    expect(recommendPreset(11.9 * GiB, 16)).toBe("performance");
    expect(recommendPreset(32 * GiB, 2)).toBe("performance");
    expect(recommendPreset(16 * GiB, 8)).toBe("balanced");
    expect(recommendPreset(64 * GiB, 32)).not.toBe("cinematic"); // shaders are never automatic
  });
  it("RAM is validated to 2048..16384 MiB and never exceeds what the machine can give", () => {
    expect(clampRam(100)).toBe(2048);
    expect(clampRam(99999)).toBe(16384);
    expect(clampRam(Number.NaN)).toBe(2048);
    expect(recommendedRamMiB(8 * GiB)).toBeGreaterThanOrEqual(2048);
    expect(recommendedRamMiB(128 * GiB)).toBeLessThanOrEqual(8192);
    expect(effectiveRamMiB(16384, 8 * GiB)).toBeLessThanOrEqual(8 * 1024 - 1024);
  });
});

describe("settings", () => {
  it("rejects unknown keys and out-of-range memory (no arbitrary JVM flags can be stored)", () => {
    expect(settingsPatchSchema.safeParse({ jvmArgs: "-Dx=1" }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ ramMiB: 1024 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ ramMiB: 32768 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ ramMiB: 2048.5 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ preset: "ultra" }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ channel: "nightly" }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ ramMiB: 6144, preset: "balanced" }).success).toBe(true);
  });
  it("persists atomically and survives corruption", () => {
    const f = path.join(dir, "settings.json");
    const s = new SettingsStore(f);
    s.patch({ ramMiB: 6144, preset: "performance", reduceMotion: true });
    expect(new SettingsStore(f).get()).toMatchObject({ ramMiB: 6144, preset: "performance", reduceMotion: true });
    fs.writeFileSync(f, "{ not json");
    expect(settingsSchema.safeParse(new SettingsStore(f).get()).success).toBe(true);
    fs.writeFileSync(f, JSON.stringify({ ramMiB: 1, evil: true }));
    expect(new SettingsStore(f).get().ramMiB).toBeGreaterThanOrEqual(2048);
  });
});

describe("game launch (deliverable 4: zero secrets, zero arbitrary flags)", () => {
  const params = (over: Partial<LaunchParams> = {}): LaunchParams => ({
    root: path.join(dir, "inst"), versionId: "1.21.4-fabric0.16.9", javaPath: "java", ramMiB: 6144,
    profile: { name: "mira_k", uuid: "11111111-2222-3333-4444-555555555555" }, serverId: "season-2-main", serverAddress: "event-server.example",
    modpackVersion: "2.0.0", requestGrant: async () => ({ ok: false, code: "X", message: "x" }), onLog: () => undefined, onExit: () => undefined, ...over,
  });
  it("uses fixed JVM flags, a validated heap and quickPlayMultiplayer", () => {
    const o = buildLaunchOption(params());
    expect(o.extraJVMArgs).toEqual([...FIXED_JVM_FLAGS]);
    expect(o.extraMCArgs).toEqual([]);
    expect(o.maxMemory).toBe(6144);
    expect(o.quickPlayMultiplayer).toBe("event-server.example");
    expect(o.gamePath).toContain("inst");
    expect(buildLaunchOption(params({ ramMiB: 999_999 })).maxMemory).toBe(16384);
    expect(buildLaunchOption(params({ ramMiB: 1 })).maxMemory).toBe(2048);
    for (const f of FIXED_JVM_FLAGS) expect(f).toMatch(/^-XX:/);
  });
  it("puts no real token in argv: the access token is a constant placeholder", () => {
    const o = buildLaunchOption(params());
    expect(o.accessToken).toBe("0");
    expect(JSON.stringify(o)).not.toMatch(/nbdi_|eyJ|refresh/i);
  });
  it("strips secret-looking and injection-prone variables from the game environment", () => {
    const env = sanitizedEnv({
      PATH: "/bin", HOME: "/h", NIGHTBEAM_TOKEN: "x", MY_API_KEY: "x", GITHUB_TOKEN: "x", AWS_SECRET_ACCESS_KEY: "x", SESSION_COOKIE: "x", DB_PASSWORD: "x",
      NODE_OPTIONS: "--inspect", ELECTRON_RUN_AS_NODE: "1", JAVA_TOOL_OPTIONS: "-javaagent:evil.jar", _JAVA_OPTIONS: "-Dx", JDK_JAVA_OPTIONS: "-Dy",
    });
    expect(Object.keys(env).sort()).toEqual(["HOME", "PATH"]);
  });
});

describe("startup diagnostics", () => {
  it.each([
    ["OutOfMemoryError: Java heap space", 1, "oom"],
    ["", -805306369, "oom"],
    ["Error occurred during initialization of VM\nCould not reserve enough space", 1, "jvm-init"],
    ["GLFW error 65542: WGL: The driver does not appear to support OpenGL", 1, "opengl"],
    ["java.lang.UnsupportedClassVersionError: compiled by a more recent version", 1, "java-version"],
    ["", -1073741819, "native-crash"],
    ["net.fabricmc.loader.impl.FormattedException: Mod resolution failed", 1, "mods"],
    ["something else", 3, "crash"],
  ])("diagnoses %j (exit %s) as %s", (log, code, id) => {
    expect(diagnoseExit(code, null, log)?.id).toBe(id);
  });
  it("reports nothing for a clean exit", () => {
    expect(diagnoseExit(0, null, "bye")).toBeNull();
  });
});

describe("season view and the spoiler guard", () => {
  const start = Date.parse("2026-12-21T00:00:00+01:00");
  const input: ScheduleInput = { seasonStartsAt: new Date(start).toISOString(), seasonStatus: "LIVE", seasonEndsAt: null, seasonName: "Season 2", serverEvents: [] };
  const at = (day: number, hhmm: string) => Date.parse(`2026-12-${20 + day}T${hhmm}:00+01:00`);

  it("future days expose ONLY a title and a time", () => {
    const ev = buildEvents(input, at(3, "12:00"));
    const future = ev.filter((e) => e.state === "future");
    expect(future.map((e) => e.day)).toEqual([4, 5, 6, 7]);
    for (const e of future) {
      expect(e.subtitle).toBeNull();
      expect(e.description).toBeNull();
      expect(e.title).toBe(DAYS[e.day - 1]!.title);
      expect(e.startsAt).not.toBeNull();
      expect(Object.keys(e).sort()).toEqual(["day", "description", "startsAt", "state", "subtitle", "title"]);
    }
    expect(JSON.stringify(future)).not.toContain(DAYS[4]!.description.slice(0, 20));
    expect(JSON.stringify(future)).not.toContain(DAYS[4]!.subtitle);
  });
  it("past days show a subtitle, today shows the plain description", () => {
    const ev = buildEvents(input, at(3, "12:00"));
    expect(ev[0]).toMatchObject({ state: "ended", subtitle: DAYS[0]!.subtitle, description: null });
    expect(ev[2]).toMatchObject({ state: "today", subtitle: DAYS[2]!.subtitle, description: DAYS[2]!.description });
    expect(buildEvents(input, at(3, "20:30"))[2]!.state).toBe("live");
  });
  it("before the season every day is future, and no schedule is invented offline", () => {
    expect(buildEvents(input, start - DAY_MS).every((e) => e.state === "future" && e.description === null && e.subtitle === null)).toBe(true);
    const none = buildEvents({ ...input, seasonStartsAt: null }, NOW);
    expect(none.every((e) => e.startsAt === null && e.subtitle === null)).toBe(true);
  });
  it("the Line climbs from 0 to 1 and labels the day", () => {
    expect(buildHome(input, start - 1000, 0)).toMatchObject({ phase: "preseason", progress: 0, lineLabel: "THE LINE", lightsLit: 0 });
    const d3 = buildHome(input, at(3, "12:00"), 4);
    expect(d3).toMatchObject({ phase: "active", day: 3, lineLabel: "THE LINE · DAY 3 OF 7", lightsLit: 4 });
    expect(d3.progress).toBeGreaterThan(0.2);
    expect(d3.progress).toBeLessThan(0.6);
    expect(buildHome(input, at(7, "20:00") - 1, 4).progress).toBeGreaterThan(0.99);
    expect(buildHome(input, at(7, "23:00"), 4)).toMatchObject({ phase: "ended", progress: 1 });
  });
  it("shows LIVE NOW during an event and counts down to the sails on Day 3", () => {
    expect(buildHome(input, at(3, "20:30"), 4)).toMatchObject({ live: true, eyebrow: "DAY 3 OF 7 · LIVE NOW" });
    const h = buildHome(input, at(3, "10:00"), 4);
    expect(h.caption).toBe("until sails are sighted");
    expect(h.countdownTarget).toBe(new Date(at(3, "19:30")).toISOString());
  });
  it("classifies news into the Tally's four kinds, newest first", () => {
    expect(classifyNews("Registration is open")).toBe("ENTERED");
    expect(classifyNews("Read this before Day 1")).toBe("OWED");
    expect(classifyNews("Season recap and results")).toBe("PAID");
    expect(classifyNews("Day 4 postponed")).toBe("CARRIED FORWARD");
    const n = buildNews([{ id: "a", title: "A", bodyMd: "", publishedAt: "2026-12-01T00:00:00Z" }, { id: "b", title: "B", bodyMd: "", publishedAt: "2026-12-05T00:00:00Z" }]);
    expect(n.map((x) => x.id)).toEqual(["b", "a"]);
  });
});

describe("the one primary button", () => {
  const base = (): PrimaryInput => ({
    auth: "signed_in",
    account: { displayName: "Mira", eventUsername: "mira_k", eventUuid: "u", registrationStatus: "REGISTERED", role: null, discord: "VERIFIED" },
    server: { online: true, players: 41, serverAddress: "event-server.example", serverId: "s", seasonStatus: "LIVE", joinOpen: true, seasonName: "S2", startsAt: null },
    modpack: { installed: "2.0.0", available: "2.0.0", status: "up-to-date", sizeBytes: null },
    minecraftInstalled: true, javaInstalled: true,
    progress: { kind: "idle", label: "", received: 0, total: 0, speedBps: null, indeterminate: false },
    game: { running: false, ready: false }, launching: false,
    launcherUpdate: { status: "idle", version: null, percent: null, message: null }, launcherUpdateRequired: false,
    offline: false, registrationOpen: true, hasStatus: true, deferredUpdate: false, blockedReason: null,
  });
  const p = (over: Partial<PrimaryInput>) => computePrimary({ ...base(), ...over });

  it("walks through every state with the spec's words", () => {
    expect(p({})).toMatchObject({ action: "play", label: "Play", enabled: true });
    expect(p({ auth: "signed_out" })).toMatchObject({ action: "sign-in", label: "Sign in", enabled: true });
    expect(p({ auth: "waiting_browser" })).toMatchObject({ action: "waiting-browser", label: "Waiting for browser…", enabled: false, textAction: { id: "open-again" } });
    expect(p({ account: { ...base().account!, registrationStatus: null } })).toMatchObject({ action: "register", label: "Register for the season" });
    expect(p({ account: { ...base().account!, discord: "NOT_MEMBER" } })).toMatchObject({ action: "join-discord", label: "Join the Discord" });
    expect(p({ modpack: { ...base().modpack, status: "update-available", available: "2.0.1", sizeBytes: 84 * 1048576 } })).toMatchObject({ action: "update", label: "Update and play" });
    expect(p({ modpack: { ...base().modpack, status: "not-installed", installed: null } })).toMatchObject({ action: "install" });
    expect(p({ progress: { kind: "modpack", label: "Downloading modpack", received: 1, total: 2, speedBps: 1, indeterminate: false } })).toMatchObject({ action: "downloading", enabled: false, textAction: { id: "pause" } });
    expect(p({ progress: { kind: "verify", label: "Checking 1,204 files", received: 0, total: 0, speedBps: null, indeterminate: true } })).toMatchObject({ action: "verifying", label: "Checking files…" });
    expect(p({ launching: true })).toMatchObject({ action: "launching", enabled: false });
    expect(p({ game: { running: true, ready: true } })).toMatchObject({ action: "playing", label: "Playing", enabled: false });
  });
  it("never enables Play when the server is offline, the season is closed or the account is banned", () => {
    expect(p({ server: { ...base().server, online: false } })).toMatchObject({ action: "play", enabled: false });
    expect(p({ server: { ...base().server, joinOpen: false, seasonStatus: "SCHEDULED" } })).toMatchObject({ action: "play", enabled: false });
    expect(p({ offline: true })).toMatchObject({ enabled: false });
    expect(p({ account: { ...base().account!, registrationStatus: "BANNED" } })).toMatchObject({ action: "none", enabled: false });
    expect(p({ server: { ...base().server, seasonStatus: "ENDED" } })).toMatchObject({ action: "none", enabled: false });
  });
  it("requires sign-in, registration and Discord before anything else, even with a ready install", () => {
    for (const over of [{ auth: "signed_out" as const }, { account: { ...base().account!, registrationStatus: null } }, { account: { ...base().account!, discord: "MISSING_ROLE" as const } }]) {
      expect(p(over).action).not.toBe("play");
    }
  });
  it("a required launcher update takes priority", () => {
    expect(p({ launcherUpdateRequired: true, launcherUpdate: { status: "ready", version: "2.0.3", percent: 100, message: null } })).toMatchObject({ action: "restart-to-update", label: "Restart to update" });
  });
  it("no label contains an exclamation mark", () => {
    for (const i of [p({}), p({ auth: "signed_out" }), p({ launching: true })]) expect(i.label + i.line).not.toContain("!");
  });
});

describe("launcher self-update chain (section 3.6.4)", () => {
  const key = makeKey("nb-release-2026-a");
  const exe = Buffer.from("MZ-installer-bytes");
  const ymlFor = (version: string, sha512b64: string) => `version: ${version}\nfiles:\n  - url: NightBeam-DI2-Launcher-Setup-${version}.exe\n    sha512: ${sha512b64}\n    size: ${exe.length}\npath: NightBeam-DI2-Launcher-Setup-${version}.exe\nsha512: ${sha512b64}\nreleaseDate: '2026-12-20T00:00:00.000Z'\n`;
  const launcherRelease = (over: Record<string, unknown> = {}, seq = 1, version = "2.0.3") => {
    const m = {
      schema: "nightbeam.di2.manifest/1", kind: "launcher", channel: "stable", season: "season-2", version, sequence: seq,
      issuedAt: "2026-12-01T00:00:00Z", expiresAt: "2027-06-01T00:00:00Z", minLauncherVersion: "2.0.0", minecraft: "1.21.4", fabricLoader: "0.16.9",
      requiredJavaVersion: 21, protocolVersion: 1, presets: [], releaseNotes: "Fixes.",
      files: [{ path: `launcher/NightBeam-DI2-Launcher-Setup-${version}.exe`, size: exe.length, sha256: "a".repeat(64), sha512: sha512(exe), url: `${RELEASES_BASE}launcher/stable/NightBeam-DI2-Launcher-Setup-${version}.exe`, optional: false, preset: null }],
      ...over,
    };
    const bytes = Buffer.from(JSON.stringify(m));
    return { bytes, sig: signBytes(bytes, key) };
  };
  const serve = (m: { bytes: Buffer; sig: Buffer }, yml: string) => {
    const s = new FakeServer();
    s.routes.set(`${RELEASES_BASE}launcher/stable/manifest.json`, m.bytes);
    s.routes.set(`${RELEASES_BASE}launcher/stable/manifest.json.sig`, m.sig);
    s.routes.set(`${RELEASES_BASE}launcher/stable/latest.yml`, Buffer.from(yml));
    return s;
  };
  const run = (s: FakeServer, currentVersion = "2.0.0", rs = new ReleaseState(path.join(dir, "rs.json"))) =>
    checkLauncherUpdate({ fetch: s.fetch, pinned: pinnedFor(key), releaseState: rs, currentVersion, now: () => NOW }, "stable");

  it("parses latest.yml and converts hex sha512 to base64", () => {
    const y = parseLatestYml(ymlFor("2.0.3", "AAAA"));
    expect(y).toMatchObject({ version: "2.0.3", sha512: "AAAA" });
    expect(hexToBase64("00ff")).toBe("AP8=");
    expect(() => parseLatestYml("version: 1.0.0")).toThrow();
  });
  it("offers an update only when signature, version and installer sha512 all line up", async () => {
    const r = await run(serve(launcherRelease(), ymlFor("2.0.3", hexToBase64(sha512(exe)))));
    expect(r).toMatchObject({ status: "available", version: "2.0.3" });
  });
  it("rejects when latest.yml names a different installer hash than the signed manifest", async () => {
    const r = await run(serve(launcherRelease(), ymlFor("2.0.3", hexToBase64(sha512(Buffer.from("evil-installer"))))));
    expect(r.status).toBe("rejected");
  });
  it("rejects when latest.yml advertises a different version than the signed manifest", async () => {
    expect((await run(serve(launcherRelease(), ymlFor("2.0.9", hexToBase64(sha512(exe)))))).status).toBe("rejected");
  });
  it("rejects an unsigned/tampered manifest and a replayed older sequence", async () => {
    const m = launcherRelease();
    expect((await run(serve({ bytes: Buffer.concat([m.bytes, Buffer.from(" ")]), sig: m.sig }, ymlFor("2.0.3", hexToBase64(sha512(exe)))))).status).toBe("rejected");
    const rs = new ReleaseState(path.join(dir, "rs2.json"));
    await run(serve(launcherRelease({}, 9), ymlFor("2.0.3", hexToBase64(sha512(exe)))), "2.0.0", rs);
    expect((await run(serve(launcherRelease({}, 8), ymlFor("2.0.3", hexToBase64(sha512(exe)))), "2.0.0", rs)).status).toBe("rejected");
  });
  it("reports nothing when no release is published or the version is not newer", async () => {
    expect((await run(new FakeServer())).status).toBe("none");
    expect((await run(serve(launcherRelease({}, 1, "2.0.0"), ymlFor("2.0.0", hexToBase64(sha512(exe)))), "2.0.0")).status).toBe("none");
  });
  it("chainMatches is strict on both comparisons", () => {
    const m = buildRelease({ key }).manifest;
    expect(chainMatches(m, { version: "9.9.9", sha512: "x", path: "a.exe" }).ok).toBe(false);
  });
});
