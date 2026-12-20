import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_CSP, APP_RESPONSE_HEADERS, isAllowedExternalUrl, isAllowedRendererRequest, isAppNavigation, isTrustedSenderUrl, mimeFor, resolveAppFile } from "../src/main/security/policy";

describe("Content-Security-Policy (section 5 item 3)", () => {
  it("is exactly the contract string", () => {
    expect(APP_CSP).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
  });
  it("has no unsafe-inline, unsafe-eval, wildcard or remote origin", () => {
    expect(APP_CSP).not.toMatch(/unsafe-inline|unsafe-eval|\*|https?:/);
  });
  it("ships on every response with hardening headers", () => {
    expect(APP_RESPONSE_HEADERS["Content-Security-Policy"]).toBe(APP_CSP);
    expect(APP_RESPONSE_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    expect(APP_RESPONSE_HEADERS["Cross-Origin-Resource-Policy"]).toBe("same-origin");
  });
});

describe("shell.openExternal allowlist (section 5 item 5)", () => {
  it.each([
    "https://nightbeam.dev/",
    "https://nightbeam.dev/dashboard",
    "https://nightbeam.dev/deserted-islands/register?x=1",
    "https://discord.gg/MGPCxVXdSF",
  ])("allows %s", (u) => expect(isAllowedExternalUrl(u)).toBe(true));

  it.each([
    "http://nightbeam.dev/",
    "https://nightbeam.dev.evil.example/",
    "https://evil.example/https://nightbeam.dev/",
    "https://nightbeam.dev@evil.example/",
    "https://user:pw@nightbeam.dev/",
    "https://nightbeam.dev:8443/",
    "https://www.nightbeam.dev/",
    "https://discord.com/invite/x",
    "https://discord.gg/",
    "https://discord.gg/a/b",
    "https://discord.gg.evil.example/abc",
    "file:///C:/Windows/System32/calc.exe",
    "javascript:alert(1)",
    "ms-msdt:/id PCWDiagnostic",
    "smb://evil/share",
    "nightbeam://auth?code=1",
    "https://nightbeam.dev/ x",
    "https://nightbeam.dev/\\..\\x",
    "https://nightbeam.dev/\u0000",
    "",
    "   ",
    `https://nightbeam.dev/${"a".repeat(3000)}`,
  ])("denies %j", (u) => expect(isAllowedExternalUrl(u)).toBe(false));

  it("denies non-strings", () => {
    for (const v of [null, undefined, 42, {}, ["https://nightbeam.dev/"]]) expect(isAllowedExternalUrl(v)).toBe(false);
  });
});

describe("IPC sender and navigation checks", () => {
  it("trusts only app://launcher/", () => {
    expect(isTrustedSenderUrl("app://launcher/index.html")).toBe(true);
    expect(isTrustedSenderUrl("app://launcher/")).toBe(true);
    for (const u of ["https://nightbeam.dev/", "app://launcher.evil/", "app://evil/", "file:///index.html", "", undefined, null, "http://127.0.0.1:1234/", "app:launcher/x"]) {
      expect(isTrustedSenderUrl(u as string | undefined), String(u)).toBe(false);
    }
  });
  it("navigation stays on app://launcher", () => {
    expect(isAppNavigation("app://launcher/index.html")).toBe(true);
    expect(isAppNavigation("https://nightbeam.dev/")).toBe(false);
    expect(isAppNavigation("app://other/index.html")).toBe(false);
    expect(isAppNavigation("not a url")).toBe(false);
  });
  it("cancels every renderer request that is not app://, devtools or inline data/blob", () => {
    expect(isAllowedRendererRequest("app://launcher/assets/a.js")).toBe(true);
    expect(isAllowedRendererRequest("data:image/png;base64,AAAA")).toBe(true);
    for (const u of ["https://nightbeam.dev/x.png", "http://127.0.0.1/", "ws://localhost:3000/", "https://fonts.googleapis.com/css", "ftp://x/y", "file:///etc/passwd"]) {
      expect(isAllowedRendererRequest(u), u).toBe(false);
    }
  });
});

describe("app:// file resolution", () => {
  const root = path.resolve("C:/nb/dist/renderer");
  it("maps / and assets to files inside the root", () => {
    expect(resolveAppFile(root, "app://launcher/")).toBe(path.join(root, "index.html"));
    expect(resolveAppFile(root, "app://launcher/index.html")).toBe(path.join(root, "index.html"));
    expect(resolveAppFile(root, "app://launcher/assets/index-abc.js")).toBe(path.join(root, "assets", "index-abc.js"));
    expect(resolveAppFile(root, "app://launcher/assets/Monocraft-1.ttf")).toBe(path.join(root, "assets", "Monocraft-1.ttf"));
  });
  it.each([
    "app://launcher/../main/index.cjs",
    "app://launcher/%2e%2e/main/index.cjs",
    "app://launcher/assets/..%2f..%2fmain%2findex.cjs",
    "app://launcher/assets/%2e%2e%5cmain",
    "app://launcher/assets\\..\\x.js",
    "app://launcher/a.js%00.png",
    "app://launcher/.env",
    "app://launcher/assets/.hidden.js",
    "app://launcher/assets/x.exe",
    "app://launcher/assets/x.cjs",
    "app://evil/index.html",
    "app://launcher:8080/index.html",
    "app://user@launcher/index.html",
    "https://launcher/index.html",
    "not a url",
  ])("refuses %s", (u) => expect(resolveAppFile(root, u)).toBeNull());
  it("URL normalisation can never climb above the root", () => {
    const r = resolveAppFile(root, "app://launcher/index.html/../../../../etc/passwd.txt");
    expect(r === null || r.startsWith(root + path.sep)).toBe(true);
  });
  it("only serves known content types", () => {
    expect(mimeFor("a.js")).toContain("javascript");
    expect(mimeFor("a.woff2")).toBe("font/woff2");
    expect(mimeFor("a.exe")).toBeNull();
    expect(mimeFor("a.cjs")).toBeNull();
  });
});
