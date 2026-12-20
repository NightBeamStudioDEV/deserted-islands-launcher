import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startLoopback, LoopbackError } from "../src/main/auth/loopback";
import { buildAuthorizeUrl, challengeFor, generateState, generateVerifier, newPkce } from "../src/main/auth/pkce";
import { AuthError, NightBeamAuth } from "../src/main/auth/session";
import { SecretFile, type SafeStorageLike } from "../src/main/auth/token-store";
import { AUTHORIZE_URL, ISSUER, REVOKE_URL, TOKEN_URL } from "../src/shared/constants";
import { rmrf, tmpDir } from "./helpers";

const AT = (n: number) => `nbdi_at_${String(n).padStart(43, "A")}`;
const RT = (n: number) => `nbdi_rt_${String(n).padStart(43, "B")}`;

describe("PKCE (RFC 7636)", () => {
  it("matches the RFC 7636 appendix B test vector", () => {
    expect(challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("verifier and state are 32 random bytes as 43 base64url chars, never repeated", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const v = generateVerifier();
      const s = generateState();
      expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/);
      seen.add(v);
      seen.add(s);
    }
    expect(seen.size).toBe(100);
  });
  it("the authorize URL has exactly the section 3.2.1 parameters, S256, loopback redirect and no secrets", () => {
    const p = newPkce();
    const u = new URL(buildAuthorizeUrl(54321, p));
    expect(`${u.origin}${u.pathname}`).toBe(AUTHORIZE_URL);
    expect([...u.searchParams.keys()]).toEqual(["response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method"]);
    expect(u.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:54321/callback");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("code_challenge")).toBe(p.challenge);
    expect(u.toString()).not.toContain(p.verifier);
  });
});

function get(port: number, pathAndQuery: string, host?: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathAndQuery, method: "GET", headers: host ? { Host: host } : undefined }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("loopback listener (section 3.2.1 step 3 and 5)", () => {
  const state = generateState();
  const code = "C".repeat(43);
  const q = (o: Record<string, string>) => "/callback?" + new URLSearchParams(o).toString();

  it("accepts exactly one valid callback and serves a static CSP-locked close page", async () => {
    const lb = await startLoopback(state, 5000);
    const r = await get(lb.port, q({ code, state, iss: ISSUER }));
    expect(r.status).toBe(200);
    expect(r.body).toContain("You can close this tab");
    expect(r.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(r.body).not.toMatch(/<script|<style|http:\/\/|https:\/\//i);
    await expect(lb.result).resolves.toEqual({ code });
  });

  it("only listens on loopback and picks an ephemeral port", async () => {
    const lb = await startLoopback(state, 5000);
    expect(lb.port).toBeGreaterThan(1023);
    lb.cancel();
    await expect(lb.result).rejects.toBeInstanceOf(LoopbackError);
  });

  it("rejects a wrong Host header (DNS rebinding) and does not consume the slot", async () => {
    const lb = await startLoopback(state, 5000);
    expect((await get(lb.port, q({ code, state, iss: ISSUER }), "evil.example")).status).toBe(400);
    expect((await get(lb.port, q({ code, state, iss: ISSUER }), `localhost:${lb.port}`)).status).toBe(400);
    expect((await get(lb.port, q({ code, state, iss: ISSUER }))).status).toBe(200);
    await expect(lb.result).resolves.toEqual({ code });
  });

  it("rejects a wrong or missing state, and a forged callback cannot burn the single slot", async () => {
    const lb = await startLoopback(state, 5000);
    expect((await get(lb.port, q({ code, state: "x".repeat(43), iss: ISSUER }))).status).toBe(400);
    expect((await get(lb.port, q({ code, iss: ISSUER }))).status).toBe(400);
    expect((await get(lb.port, q({ code, state, iss: ISSUER }))).status).toBe(200);
    await expect(lb.result).resolves.toEqual({ code });
  });

  it("rejects a wrong or missing iss", async () => {
    const lb = await startLoopback(state, 5000);
    expect((await get(lb.port, q({ code, state, iss: "https://evil.example" }))).status).toBe(400);
    expect((await get(lb.port, q({ code, state }))).status).toBe(400);
    lb.cancel();
    await lb.result.catch(() => undefined);
  });

  it("rejects malformed codes, other paths and other methods", async () => {
    const lb = await startLoopback(state, 5000);
    expect((await get(lb.port, q({ code: "short", state, iss: ISSUER }))).status).toBe(400);
    expect((await get(lb.port, q({ code: "A".repeat(44), state, iss: ISSUER }))).status).toBe(400);
    expect((await get(lb.port, "/other?x=1")).status).toBe(404);
    lb.cancel();
    await lb.result.catch(() => undefined);
  });

  it("serves a second callback with nothing (single use) and then stops listening", async () => {
    const lb = await startLoopback(state, 5000);
    await get(lb.port, q({ code, state, iss: ISSUER }));
    await lb.result;
    await expect(get(lb.port, q({ code, state, iss: ISSUER }))).rejects.toThrow();
  });

  it("times out", async () => {
    const lb = await startLoopback(state, 60);
    await expect(lb.result).rejects.toMatchObject({ reason: "timeout" });
  });

  it("maps an authorization error to denied", async () => {
    const lb = await startLoopback(state, 5000);
    await get(lb.port, q({ error: "access_denied", state, iss: ISSUER }));
    await expect(lb.result).rejects.toMatchObject({ reason: "denied" });
  });
});

describe("SecretFile / safeStorage policy (section 3.2.6)", () => {
  let dir = "";
  beforeEach(() => (dir = tmpDir()));
  afterEach(() => rmrf(dir));
  const fake = (over: Partial<SafeStorageLike> = {}): SafeStorageLike => ({
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${s}`),
    decryptString: (b) => b.toString().replace(/^enc:/, ""),
    ...over,
  });

  it("persists only ciphertext and round-trips", () => {
    const f = path.join(dir, "auth", "di2-refresh.bin");
    const sf = new SecretFile(f, fake());
    expect(sf.save(RT(1))).toBe(true);
    expect(fs.readFileSync(f, "utf8")).not.toBe(RT(1));
    expect(new SecretFile(f, fake()).load()).toBe(RT(1));
  });
  it("refuses to persist when encryption is unavailable", () => {
    const f = path.join(dir, "rt.bin");
    expect(new SecretFile(f, fake({ isEncryptionAvailable: () => false })).save(RT(1))).toBe(false);
    expect(fs.existsSync(f)).toBe(false);
  });
  it("refuses the Linux basic_text backend (hard-coded key)", () => {
    const f = path.join(dir, "rt.bin");
    expect(new SecretFile(f, fake({ getSelectedStorageBackend: () => "basic_text" })).save(RT(1))).toBe(false);
    expect(fs.existsSync(f)).toBe(false);
  });
  it("accepts real keyrings and removes a previously stored secret when persistence becomes impossible", () => {
    const f = path.join(dir, "rt.bin");
    expect(new SecretFile(f, fake({ getSelectedStorageBackend: () => "gnome_libsecret" })).save(RT(1))).toBe(true);
    expect(new SecretFile(f, fake({ isEncryptionAvailable: () => false })).save(RT(2))).toBe(false);
    expect(fs.existsSync(f)).toBe(false);
  });
  it("treats a throwing safeStorage as unavailable", () => {
    const sf = new SecretFile(path.join(dir, "x"), fake({ isEncryptionAvailable: () => { throw new Error("boom"); } }));
    expect(sf.canPersist()).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------- session

interface Call { url: string; method: string; body: URLSearchParams | null; auth: string | null }
function tokenServer(opts: { onToken?: (c: Call, n: number) => Response | null } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? new URLSearchParams(init.body) : null;
    const call = { url, method: init?.method ?? "GET", body, auth: headers.get("authorization") };
    calls.push(call);
    if (url === TOKEN_URL) {
      await new Promise((r) => setTimeout(r, 15));
      const custom = opts.onToken?.(call, n + 1);
      if (custom) return custom;
      n++;
      return Response.json({ access_token: AT(n), token_type: "Bearer", expires_in: 900, refresh_token: RT(n), refresh_token_expires_in: 2592000, scope: "event" });
    }
    if (url === REVOKE_URL) return new Response("", { status: 200 });
    if (url === "https://nightbeam.dev/api/echo") return Response.json({ ok: true, auth: headers.get("authorization") });
    return new Response("nope", { status: 404 });
  };
  return { calls, fetchImpl, tokenCalls: () => calls.filter((c) => c.url === TOKEN_URL) };
}

describe("NightBeamAuth", () => {
  let dir = "";
  let file: SecretFile;
  const safe: SafeStorageLike = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().replace(/^enc:/, "") };
  beforeEach(() => {
    dir = tmpDir();
    file = new SecretFile(path.join(dir, "auth", "di2-refresh.bin"), safe);
  });
  afterEach(() => rmrf(dir));

  /** Plays the browser: opens the authorize URL by calling the loopback with the right state. */
  function browser(srv: ReturnType<typeof tokenServer>, opts: { tamper?: "state" | "iss" } = {}) {
    const opened: string[] = [];
    const openExternal = async (url: string) => {
      opened.push(url);
      const u = new URL(url);
      const redirect = new URL(u.searchParams.get("redirect_uri")!);
      const q = new URLSearchParams({ code: "K".repeat(43), state: opts.tamper === "state" ? "z".repeat(43) : u.searchParams.get("state")!, iss: opts.tamper === "iss" ? "https://evil.example" : ISSUER });
      setTimeout(() => void get(Number(redirect.port), `/callback?${q}`).catch(() => undefined), 5);
    };
    return { opened, openExternal, srv };
  }

  it("completes the full authorization-code + PKCE flow and stores only an encrypted refresh token", async () => {
    const srv = tokenServer();
    const b = browser(srv);
    const states: string[] = [];
    const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: b.openExternal, onChange: (s) => states.push(s) });
    await auth.signIn();
    expect(auth.isSignedIn).toBe(true);
    expect(states).toContain("waiting_browser");
    const body = srv.tokenCalls()[0]!.body!;
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("client_id")).toBe("nightbeam-di2-launcher");
    expect(body.get("code")).toBe("K".repeat(43));
    const authorize = new URL(b.opened[0]!);
    expect(challengeFor(body.get("code_verifier")!)).toBe(authorize.searchParams.get("code_challenge"));
    expect(body.get("redirect_uri")).toBe(authorize.searchParams.get("redirect_uri"));
    // refresh token on disk is ciphertext, access token is nowhere on disk
    const onDisk = fs.readFileSync(path.join(dir, "auth", "di2-refresh.bin"), "utf8");
    expect(onDisk.startsWith("enc:")).toBe(true);
    expect(JSON.stringify(fs.readdirSync(dir, { recursive: true }))).not.toContain("access");
    for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (f.isFile()) expect(fs.readFileSync(path.join(f.parentPath, f.name), "utf8")).not.toContain(AT(1));
    }
    expect(auth.ephemeralOnly).toBe(false);
  });

  it("does not exchange a code when the callback carries a wrong state or iss", async () => {
    for (const tamper of ["state", "iss"] as const) {
      const srv = tokenServer();
      const b = browser(srv, { tamper });
      const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: b.openExternal, loopbackTimeoutMs: 400 });
      await expect(auth.signIn()).rejects.toMatchObject({ code: "timeout" });
      expect(srv.tokenCalls()).toHaveLength(0);
      expect(auth.isSignedIn).toBe(false);
    }
  });

  it("keeps the refresh token in RAM only when OS encryption is unavailable", async () => {
    const srv = tokenServer();
    const noCrypto = new SecretFile(path.join(dir, "x.bin"), { ...safe, isEncryptionAvailable: () => false });
    const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: noCrypto, openExternal: browser(srv).openExternal });
    await auth.signIn();
    expect(auth.isSignedIn).toBe(true);
    expect(auth.ephemeralOnly).toBe(true);
    expect(fs.existsSync(path.join(dir, "x.bin"))).toBe(false);
  });

  it("serialises refreshes: 20 parallel getAccessToken calls make exactly ONE token request (rotation has no grace window)", async () => {
    const srv = tokenServer();
    const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: browser(srv).openExternal });
    await auth.signIn();
    const before = srv.tokenCalls().length;
    // force expiry
    let t = Date.now();
    const auth2 = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: async () => undefined, now: () => t });
    await auth2.restore(); // restore uses the stored RT: 1 token call
    expect(srv.tokenCalls().length).toBe(before + 1);
    t += 20 * 60 * 1000; // access token now expired
    const tokens = await Promise.all(Array.from({ length: 20 }, () => auth2.getAccessToken()));
    expect(srv.tokenCalls().length).toBe(before + 2);
    expect(new Set(tokens).size).toBe(1);
    // and the refresh used the ROTATED token each time, never an older one
    const used = srv.tokenCalls().filter((c) => c.body?.get("grant_type") === "refresh_token").map((c) => c.body!.get("refresh_token"));
    expect(new Set(used).size).toBe(used.length);
  });

  it("persists the rotated refresh token after every refresh", async () => {
    const srv = tokenServer();
    const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: browser(srv).openExternal });
    await auth.signIn();
    const first = file.load();
    await auth.refresh();
    expect(file.load()).not.toBe(first);
    expect(file.load()).toMatch(/^nbdi_rt_/);
  });

  it("authedFetch retries exactly once after a 401 with a refreshed token", async () => {
    const srv = tokenServer();
    let hits = 0;
    const wrapped: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://nightbeam.dev/api/echo" && hits++ === 0) return new Response("", { status: 401 });
      return srv.fetchImpl(input, init);
    };
    const auth = new NightBeamAuth({ fetch: wrapped, refreshFile: file, openExternal: browser(srv).openExternal });
    await auth.signIn();
    const res = await auth.authedFetch("https://nightbeam.dev/api/echo");
    expect(res.status).toBe(200);
    expect(hits).toBe(2);
    expect(((await res.json()) as { auth: string }).auth).toBe(`Bearer ${AT(2)}`);
  });

  it("invalid_grant wipes tokens (RAM and disk) and moves to expired", async () => {
    const srv = tokenServer({ onToken: (c) => (c.body?.get("grant_type") === "refresh_token" ? new Response('{"error":"invalid_grant"}', { status: 400 }) : null) });
    const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: browser(srv).openExternal });
    await auth.signIn();
    await expect(auth.refresh()).rejects.toMatchObject({ code: "invalid_grant" });
    expect(auth.current).toBe("expired");
    expect(file.load()).toBeNull();
    await expect(auth.getAccessToken()).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects a token response with the wrong token shape", async () => {
    const srv = tokenServer({ onToken: () => Response.json({ access_token: "nbdi_at_short", token_type: "Bearer", expires_in: 900, refresh_token: RT(1) }) });
    const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: browser(srv).openExternal });
    await expect(auth.signIn()).rejects.toMatchObject({ code: "server" });
    expect(auth.isSignedIn).toBe(false);
  });

  it("sign-out calls /auth/revoke with the refresh token and forgets everything", async () => {
    const srv = tokenServer();
    const auth = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: browser(srv).openExternal });
    await auth.signIn();
    await auth.logout();
    const revoke = srv.calls.find((c) => c.url === REVOKE_URL)!;
    expect(revoke.method).toBe("POST");
    expect(revoke.body?.get("token")).toBe(RT(1));
    expect(auth.current).toBe("signed_out");
    expect(file.load()).toBeNull();
    await expect(auth.getAccessToken()).rejects.toMatchObject({ code: "not_signed_in" });
  });

  it("sign-out still clears local tokens when the revoke request fails", async () => {
    const srv = tokenServer();
    const failing: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === REVOKE_URL) throw new TypeError("offline");
      return srv.fetchImpl(input, init);
    };
    const auth = new NightBeamAuth({ fetch: failing, refreshFile: file, openExternal: browser(srv).openExternal });
    await auth.signIn();
    await auth.logout();
    expect(auth.isSignedIn).toBe(false);
    expect(file.load()).toBeNull();
  });

  it("restore() brings a persisted session back without opening a browser", async () => {
    const srv = tokenServer();
    const a1 = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: browser(srv).openExternal });
    await a1.signIn();
    let opened = 0;
    const a2 = new NightBeamAuth({ fetch: srv.fetchImpl, refreshFile: file, openExternal: async () => { opened++; } });
    await a2.restore();
    expect(a2.isSignedIn).toBe(true);
    expect(opened).toBe(0);
  });

  it("never sends redirects through: requests use redirect:error", async () => {
    const seen: Array<RequestRedirect | undefined> = [];
    const srv = tokenServer();
    const spy: typeof fetch = async (i, init) => { seen.push(init?.redirect); return srv.fetchImpl(i, init); };
    const auth = new NightBeamAuth({ fetch: spy, refreshFile: file, openExternal: browser(srv).openExternal });
    await auth.signIn();
    expect(seen.every((r) => r === "error")).toBe(true);
  });
});
