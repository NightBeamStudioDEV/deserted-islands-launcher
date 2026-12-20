// Pure (electron-free) security policy helpers so they can be unit tested.
import path from "node:path";
import { APP_ORIGIN, APP_URL_PREFIX, EXTERNAL_URL_ALLOWLIST } from "../../shared/constants";

/** Section 5 item 3: exact CSP for every app:// response. No unsafe-inline / unsafe-eval. */
export const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const APP_RESPONSE_HEADERS: Record<string, string> = {
  "Content-Security-Policy": APP_CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export function mimeFor(file: string): string | null {
  return MIME[path.extname(file).toLowerCase()] ?? null;
}

/**
 * Maps an app://launcher/... URL to an absolute file below `rootDir`, or null.
 * Rejects: wrong scheme/host, userinfo/port, encoded separators, NUL, backslashes,
 * dot segments, anything that normalises outside the root, unknown extensions.
 */
export function resolveAppFile(rootDir: string, requestUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "app:" || url.hostname !== "launcher" || url.port !== "" || url.username || url.password) return null;
  const rawPath = url.pathname; // WHATWG already collapses "." and ".." in standard schemes, we still verify below.
  if (/%2f|%5c|%00|%2e%2e/i.test(rawPath) || rawPath.includes("\\") || rawPath.includes("\0")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  let rel = path.posix.normalize(decoded);
  if (rel === "/" || rel === ".") rel = "/index.html";
  if (!rel.startsWith("/")) return null;
  const segments = rel.split("/").filter(Boolean);
  if (segments.some((s) => s === ".." || s === "." || s.startsWith("."))) return null;
  const root = path.resolve(rootDir);
  const abs = path.resolve(root, ...segments);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  if (mimeFor(abs) === null) return null;
  return abs;
}

/** Section 5 item 5: URLs the main process may hand to shell.openExternal. */
export function isAllowedExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return false;
  if (/[\s\u0000-\u001f\u007f\\]/.test(raw)) return false;
  if (!EXTERNAL_URL_ALLOWLIST.some((re) => re.test(raw))) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && (u.port === "" || u.port === "443");
  } catch {
    return false;
  }
}

/** Section 5 item 7(a): IPC sender must be our own renderer. */
export function isTrustedSenderUrl(url: string | undefined | null): boolean {
  return typeof url === "string" && url.startsWith(APP_URL_PREFIX);
}

/** Navigation inside privileged windows may only stay on app://launcher. */
export function isAppNavigation(raw: string): boolean {
  try {
    return new URL(raw).origin === APP_ORIGIN || raw.startsWith(APP_URL_PREFIX);
  } catch {
    return false;
  }
}

/** Requests the renderer's session may issue. Everything remote is cancelled. */
export function isAllowedRendererRequest(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "app:" || u.protocol === "devtools:" || u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "chrome-extension:";
  } catch {
    return false;
  }
}
