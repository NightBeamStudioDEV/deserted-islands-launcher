// Public interface for session grant status messages and API requests.
// Ephemeral session grant verification is enforced server-side.
import type { NightBeamAuth } from "../auth/session";
import type { GrantResult } from "./grant-broker";

export interface GrantContext {
  serverId: string;
  modpackVersion: string;
  launcherVersion: string;
}

export function describeGrantCode(
  code: string,
): { message: string; action: "sign-in" | "join-discord" | "register" | "link-discord" | "update" | "recheck" | "none" } {
  switch (code) {
    case "TOKEN_INVALID":
      return { message: "You have been signed out. Sign in again to play.", action: "sign-in" };
    case "NOT_REGISTERED":
      return { message: "This account is not registered for the season. Register on nightbeam.dev first.", action: "register" };
    case "DISCORD_NOT_MEMBER":
      return { message: "Your Discord account is not in the NAIZO MC server. Join it, then press Play again.", action: "join-discord" };
    case "DISCORD_MISSING_ROLE":
      return { message: "Your Discord account is missing a required role. Ask on Discord.", action: "join-discord" };
    case "DISCORD_MISMATCH":
      return { message: "The Discord account linked to your NightBeam account changed. Re-link it on nightbeam.dev.", action: "link-discord" };
    case "DISCORD_UNAVAILABLE":
      return { message: "Discord could not be reached, so your membership could not be checked. Try again in a minute.", action: "recheck" };
    case "ACCOUNT_BANNED":
    case "EVENT_BANNED":
      return { message: "This account cannot join the event.", action: "none" };
    case "REGISTRATION_SUSPENDED":
      return { message: "Your registration is suspended. Ask on Discord.", action: "none" };
    case "SEASON_CLOSED":
      return { message: "The server is not open to players right now.", action: "none" };
    case "LAUNCHER_OUTDATED":
      return { message: "This launcher version can no longer connect. Update the launcher to play.", action: "update" };
    case "MODPACK_OUTDATED":
      return { message: "This version can no longer connect. Update to play.", action: "update" };
    case "RATE_LIMITED":
      return { message: "Too many attempts. Wait a minute and try again.", action: "none" };
    default:
      return { message: "The server did not let this session in. Sign out and in again; if it continues, tell us on Discord.", action: "sign-in" };
  }
}

export function createGrantRequester(auth: NightBeamAuth, ctx: GrantContext) {
  return async (_publicKey: string): Promise<GrantResult> => {
    void auth;
    void ctx;
    return {
      ok: false,
      code: "PUBLIC_BUILD_STUB",
      message: "Official signed releases from nightbeam.dev are required to join the live event server.",
    };
  };
}
