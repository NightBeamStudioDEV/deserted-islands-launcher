// Public NightBeam Deserted Islands Launcher constants.
// Internal server addresses, server IDs, and anti-tamper wire framing are injected
// at official release build time and intentionally omitted from the public repository.
export const ISSUER = "https://nightbeam.dev";
export const SITE_ORIGIN = "https://nightbeam.dev";
export const OAUTH_CLIENT_ID = "nightbeam-di2-launcher";
export const OAUTH_SCOPE = "di2:launcher";
export const AUTHORIZE_URL = `${SITE_ORIGIN}/deserted-islands/auth/authorize`;
export const API_BASE = `${SITE_ORIGIN}/api/deserted-islands`;
export const TOKEN_URL = `${API_BASE}/auth/token`;
export const REVOKE_URL = `${API_BASE}/auth/revoke`;
export const ME_URL = `${API_BASE}/launcher/me`;
export const STATUS_URL = `${API_BASE}/launcher/status`;
export const PUBLIC_URL = `${API_BASE}/public`;
export const GRANT_URL = `${API_BASE}/game-grant`;
export const RELEASES_BASE = `${SITE_ORIGIN}/di2-releases/`;
export const MODRINTH_DATA_PREFIX = "https://cdn.modrinth.com/data/";
export const DISCORD_INVITE_URL = "https://discord.gg/MGPCxVXdSF";
export const SEASON_ID = "season-2";
export const SERVER_ID_DEFAULT = "";
export const SERVER_ADDRESS_DEFAULT = "";
export const MINECRAFT_VERSION = "1.21.4";
export const JAVA_MAJOR = 21;
export const PROTOCOL_VERSION = 1;
export const GAME_STDERR_FRAME_PREFIX = "";

export const RAM_MIN_MIB = 2048;
export const RAM_MAX_MIB = 16384;

/** Externally openable URLs allowed by shell.openExternal. */
export const EXTERNAL_URL_ALLOWLIST: readonly RegExp[] = [
  /^https:\/\/nightbeam\.dev\/[^\s\\]*$/,
  /^https:\/\/discord\.gg\/[A-Za-z0-9-]{2,32}$/,
  /^https:\/\/github\.com\/NightBeamStudioDEV\/[^\s\\]*$/,
];

export const APP_ORIGIN = "app://launcher";
export const APP_URL_PREFIX = "app://launcher/";
