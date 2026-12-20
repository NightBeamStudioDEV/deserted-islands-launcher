// Zero-disk game launch + stdio grant broker host (NightBeam Launcher Security Spec).
import { launch, type LaunchOption } from "@xmcl/core";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { diagnoseExit, type Diagnosis } from "./diagnostics";
import { GrantBroker, type GrantResult } from "./grant-broker";
import { clampRam } from "./presets";

/** Fixed by the launcher. The player can never add JVM flags; only the validated heap size varies. */
export const FIXED_JVM_FLAGS: readonly string[] = [
  "-XX:+UnlockExperimentalVMOptions",
  "-XX:+UseG1GC",
  "-XX:G1NewSizePercent=20",
  "-XX:G1ReservePercent=20",
  "-XX:MaxGCPauseMillis=50",
  "-XX:G1HeapRegionSize=32M",
];

const SECRETISH_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_?KEY|COOKIE|SESSION)/i;
export function sanitizedEnv(src: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined) continue;
    if (SECRETISH_ENV.test(k) || /^(NODE_OPTIONS|ELECTRON_|NIGHTBEAM_)/i.test(k) || k === "JAVA_TOOL_OPTIONS" || k === "_JAVA_OPTIONS" || k === "JDK_JAVA_OPTIONS") continue;
    out[k] = v;
  }
  return out;
}

export interface LaunchParams {
  root: string;
  versionId: string;
  javaPath: string;
  ramMiB: number;
  profile: { name: string; uuid: string };
  serverId: string;
  serverAddress: string;
  modpackVersion: string;
  fullscreen?: boolean;
  requestGrant: (publicKeyB64Url: string) => Promise<GrantResult>;
  onGrantResult?: (r: GrantResult) => void;
  onLog: (text: string) => void;
  onReady?: () => void;
  onExit: (e: { code: number | null; signal: string | null; diagnosis: Diagnosis | null; recentLog: string }) => void;
  log?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
}

export interface RunningGame {
  pid: number | undefined;
  sessionId: string;
  kill(): void;
  child: ChildProcess;
}

/** Builds the argument vector without executing anything (also used by tests). */
export function buildLaunchOption(p: LaunchParams, spawnImpl?: LaunchOption["spawn"]): LaunchOption {
  return {
    gamePath: p.root,
    resourcePath: p.root,
    javaPath: p.javaPath,
    version: p.versionId,
    launcherName: "NightBeam",
    launcherBrand: "NightBeam",
    versionType: "NightBeam DI2",
    gameProfile: { name: p.profile.name, id: p.profile.uuid.replace(/-/g, "") },
    // The event server never uses Mojang authentication (Velocity identity comes from the signed grant),
    // so NO real session token is ever placed in argv.
    accessToken: "0",
    userType: "legacy",
    maxMemory: clampRam(p.ramMiB),
    minMemory: Math.min(1024, clampRam(p.ramMiB)),
    extraJVMArgs: [...FIXED_JVM_FLAGS],
    extraMCArgs: [],
    quickPlayMultiplayer: p.serverAddress,
    resolution: p.fullscreen ? { fullscreen: true } : undefined,
    extraExecOption: { cwd: p.root, env: sanitizedEnv() },
    spawn: spawnImpl,
  };
}

export async function launchGame(p: LaunchParams): Promise<RunningGame> {
  const sessionId = randomBytes(16).toString("base64url");
  let broker: GrantBroker | null = null;

  const spawnLocked = (cmd: string, args: ReadonlyArray<string> = [], options: SpawnOptions = {}): ChildProcess =>
    spawn(cmd, args, { ...options, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: false });

  const child = await launch(buildLaunchOption(p, spawnLocked as LaunchOption["spawn"]));
  const stdin = child.stdin;
  const tail: string[] = [];
  const keep = (text: string) => {
    for (const l of text.split(/\r?\n/)) if (l) tail.push(l);
    if (tail.length > 400) tail.splice(0, tail.length - 400);
  };

  broker = new GrantBroker({
    sessionId,
    serverId: p.serverId,
    serverAddress: p.serverAddress,
    modpackVersion: p.modpackVersion,
    writeStdin: (line) => {
      if (stdin && stdin.writable) stdin.write(line, "utf8");
    },
    requestGrant: p.requestGrant,
    onGrantResult: p.onGrantResult,
    log: p.log,
  });
  stdin?.on("error", () => undefined);
  broker.sendHello(); // immediately on spawn

  let readySignalled = false;
  const maybeReady = (t: string) => {
    if (!readySignalled && /\[Render thread\/INFO\]|Backend library|Narrator library/.test(t)) {
      readySignalled = true;
      p.onReady?.();
    }
  };
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (d: string) => {
    keep(d);
    maybeReady(d);
    p.onLog(d);
  });
  child.stderr?.on("data", (d: Buffer) => {
    const clean = broker!.feedStderr(d); // NB_HANDOFF frames are stripped here, never logged
    if (clean) {
      keep(clean);
      maybeReady(clean);
      p.onLog(clean);
    }
  });

  child.once("error", (e) => {
    p.onExit({ code: null, signal: null, diagnosis: { id: "spawn", message: "Java could not be started. The launcher can reinstall it.", action: "reinstall-java" }, recentLog: String(e.message) });
  });
  child.once("exit", (code, signal) => {
    try {
      stdin?.end();
    } catch {
      /* ignore */
    }
    const recent = tail.slice(-120).join("\n");
    p.onExit({ code, signal, diagnosis: diagnoseExit(code, signal, recent), recentLog: recent });
  });

  return { pid: child.pid, sessionId, child, kill: () => child.kill() };
}
