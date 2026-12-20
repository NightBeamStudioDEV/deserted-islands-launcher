// The one button, eleven states (design/LAUNCHER_ART_DIRECTION.md 9.2). Pure so it can be unit tested.
import type { LauncherState, PrimaryActionId } from "../shared/types";

type Primary = LauncherState["primary"];

export interface PrimaryInput {
  auth: LauncherState["auth"]["state"];
  account: LauncherState["account"];
  server: LauncherState["server"];
  modpack: LauncherState["modpack"];
  minecraftInstalled: boolean;
  javaInstalled: boolean;
  progress: LauncherState["progress"];
  game: LauncherState["game"];
  launching: boolean;
  launcherUpdate: LauncherState["launcherUpdate"];
  launcherUpdateRequired: boolean;
  offline: boolean;
  registrationOpen: boolean | null;
  hasStatus: boolean;
  deferredUpdate: boolean;
  blockedReason: { action: PrimaryActionId; line: string } | null;
}

const mk = (action: PrimaryActionId, label: string, enabled: boolean, line: string, textAction: Primary["textAction"] = null): Primary => ({ action, label, enabled, line, textAction });

export function computePrimary(i: PrimaryInput): Primary {
  if (i.launcherUpdateRequired && i.launcherUpdate.status === "ready") {
    return mk("restart-to-update", "Restart to update", true, `Launcher ${i.launcherUpdate.version ?? ""} is ready to install.`.replace("  ", " "));
  }
  if (i.game.running) return mk("playing", "Playing", false, "Minecraft is running.");
  if (i.launching) return mk("launching", "Starting…", false, i.progress.label || "Starting Minecraft 1.21.4");
  if (i.progress.kind === "verify") return mk("verifying", "Checking files…", false, i.progress.label);
  if (i.progress.kind === "java" || i.progress.kind === "minecraft" || i.progress.kind === "modpack") {
    return mk("downloading", "Updating…", false, i.progress.label, { id: "pause", label: "Pause" });
  }
  if (i.auth === "waiting_browser" || i.auth === "signing_in") {
    return mk("waiting-browser", "Waiting for browser…", false, "Finish signing in in your browser.", { id: "open-again", label: "Open it again" });
  }
  if (i.auth === "signed_out" || i.auth === "expired") {
    return mk("sign-in", "Sign in", true, i.auth === "expired" ? "You have been signed out. Sign in again to play." : "Sign in with your NightBeam account to play.");
  }
  if (i.blockedReason) return mk(i.blockedReason.action, labelFor(i.blockedReason.action), i.blockedReason.action !== "none", i.blockedReason.line);

  const acc = i.account;
  if (acc) {
    if (acc.registrationStatus === "BANNED" || acc.registrationStatus === "SUSPENDED") {
      return mk("none", "Play", false, "This account cannot join the event.", { id: "details", label: "Details ↗" });
    }
    if (!acc.registrationStatus) {
      return mk("register", "Register for the season", i.registrationOpen !== false, i.registrationOpen === false ? "Registration is not open yet." : "Registration is free and takes a minute.");
    }
    if (acc.discord === "NOT_MEMBER") return mk("join-discord", "Join the Discord", true, "Your Discord account is linked but is not in our server.");
    if (acc.discord === "MISSING_ROLE") return mk("join-discord", "Join the Discord", true, "Your Discord account is missing a required role. Ask on Discord.");
  }
  const s = i.server;
  if (s.seasonStatus === "ENDED" || s.seasonStatus === "ARCHIVED") return mk("none", "Play", false, "Season 2 has ended. Thank you for being here.");

  const mp = i.modpack;
  if (!i.javaInstalled || !i.minecraftInstalled || mp.status === "not-installed") {
    return mk("install", "Install", !i.offline, i.offline ? "You are offline. The launcher will keep trying." : "Installs Java, Minecraft 1.21.4 and the modpack. About 1 GB.");
  }
  if (mp.status === "update-available" && !i.offline) {
    return mk("update", "Update and play", true, `Modpack ${mp.available ?? ""} is available${mp.sizeBytes ? ` · ${Math.max(1, Math.round(mp.sizeBytes / 1048576))} MB` : ""}`.replace("  ", " "));
  }
  if (mp.status === "rejected") return mk("update", "Update and play", true, "The update could not be verified, so it was not installed. Try again later.");

  if (i.offline) return mk("play", "Play", false, "You are offline. The launcher will keep trying.");
  if (i.hasStatus && s.online === false) return mk("play", "Play", false, "The server is offline. This page will update when it is back.");
  if (i.hasStatus && s.joinOpen === false && s.seasonStatus !== "LIVE") {
    return mk("play", "Play", false, s.startsAt ? "The season is not open yet." : "The season is not open yet.");
  }
  if (i.hasStatus && s.joinOpen === false) return mk("play", "Play", false, "The server is not open to players right now.");
  const tail = mp.status === "offline" || mp.status === "expired" ? "offline" : "up to date";
  return mk("play", "Play", true, `Modpack ${mp.installed ?? ""} · ${tail}${i.deferredUpdate ? " · update waits for the game to close" : ""}`.replace("  ", " "));
}

function labelFor(a: PrimaryActionId): string {
  switch (a) {
    case "register": return "Register for the season";
    case "join-discord": return "Join the Discord";
    case "link-discord": return "Link Discord";
    case "sign-in": return "Sign in";
    case "update": return "Update and play";
    default: return "Play";
  }
}
