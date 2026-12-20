import { z } from "zod";
import { OAUTH_CLIENT_ID, REVOKE_URL, TOKEN_URL } from "../../shared/constants";
import { LoopbackError, startLoopback, type LoopbackListener } from "./loopback";
import { buildAuthorizeUrl, newPkce } from "./pkce";
import type { SecretFile } from "./token-store";

export type FetchLike = typeof fetch;
export type AuthState = "signed_out" | "waiting_browser" | "signing_in" | "signed_in" | "expired";

const tokenResponse = z.object({
  access_token: z.string().regex(/^nbdi_at_[A-Za-z0-9_-]{43}$/),
  token_type: z.literal("Bearer"),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().regex(/^nbdi_rt_[A-Za-z0-9_-]{43}$/),
  refresh_token_expires_in: z.number().int().positive().optional(),
  scope: z.string().optional(),
});

export class AuthError extends Error {
  constructor(
    readonly code: "invalid_grant" | "network" | "cancelled" | "timeout" | "denied" | "server" | "not_signed_in",
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface AuthDeps {
  fetch: FetchLike;
  refreshFile: SecretFile;
  openExternal: (url: string) => Promise<unknown>;
  now?: () => number;
  loopbackTimeoutMs?: number;
  onChange?: (state: AuthState) => void;
  log?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
}

/**
 * Desktop OAuth2 + PKCE client for nightbeam.dev (section 3.2).
 * The access token lives in RAM only. The refresh token is persisted solely through safeStorage.
 * Neither token is ever exposed to the renderer: callers only get {@link getAccessToken} in main.
 */
export class NightBeamAuth {
  private accessToken: string | null = null;
  private accessExpiresAt = 0;
  private refreshToken: string | null = null;
  private state: AuthState = "signed_out";
  private refreshInFlight: Promise<void> | null = null;
  private loopback: LoopbackListener | null = null;
  private signInInFlight: Promise<void> | null = null;
  private readonly now: () => number;
  /** True when the refresh token is only in RAM because OS encryption is unavailable. */
  ephemeralOnly = false;

  constructor(private readonly deps: AuthDeps) {
    this.now = deps.now ?? Date.now;
  }

  get current(): AuthState {
    return this.state;
  }
  get isSignedIn(): boolean {
    return this.state === "signed_in" && this.refreshToken !== null;
  }

  private setState(s: AuthState): void {
    if (this.state !== s) {
      this.state = s;
      this.deps.onChange?.(s);
    }
  }

  /** Called once at startup: restore the persisted refresh token and mint a fresh access token. */
  async restore(): Promise<void> {
    const stored = this.deps.refreshFile.load();
    if (!stored || !/^nbdi_rt_[A-Za-z0-9_-]{43}$/.test(stored)) return;
    this.refreshToken = stored;
    try {
      await this.refresh();
    } catch (err) {
      if (err instanceof AuthError && err.code === "network") {
        // Keep the token; we are merely offline. State stays signed_in-pending.
        this.setState("signed_in");
        return;
      }
      /* invalid_grant already cleared everything */
    }
  }

  /** Full authorization-code + PKCE flow. Resolves once tokens are stored. */
  signIn(): Promise<void> {
    if (this.signInInFlight) return this.signInInFlight;
    const run = this.doSignIn().finally(() => {
      this.signInInFlight = null;
      this.loopback = null;
    });
    this.signInInFlight = run;
    return run;
  }

  cancelSignIn(): void {
    this.loopback?.cancel();
  }

  /** Re-open the browser for an in-progress sign-in (the "Open it again" action). */
  reopenBrowser: (() => Promise<void>) | null = null;

  private async doSignIn(): Promise<void> {
    const pkce = newPkce();
    const lb = await startLoopback(pkce.state, this.deps.loopbackTimeoutMs);
    this.loopback = lb;
    const url = buildAuthorizeUrl(lb.port, pkce);
    this.reopenBrowser = async () => {
      await this.deps.openExternal(url);
    };
    this.setState("waiting_browser");
    try {
      await this.deps.openExternal(url);
      const { code } = await lb.result;
      this.setState("signing_in");
      await this.exchangeCode(code, pkce.verifier, `http://127.0.0.1:${lb.port}/callback`);
      this.setState("signed_in");
    } catch (err) {
      this.setState(this.refreshToken ? "signed_in" : "signed_out");
      if (err instanceof LoopbackError) {
        throw new AuthError(err.reason === "timeout" ? "timeout" : err.reason === "denied" ? "denied" : "cancelled", err.message);
      }
      throw err;
    } finally {
      lb.cancel();
      this.reopenBrowser = null;
    }
  }

  private async postForm(url: string, params: Record<string, string>): Promise<Response> {
    try {
      return await this.deps.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(params).toString(),
        redirect: "error",
      });
    } catch (e) {
      throw new AuthError("network", (e as Error).message);
    }
  }

  private async exchangeCode(code: string, verifier: string, redirectUri: string): Promise<void> {
    const res = await this.postForm(TOKEN_URL, {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: OAUTH_CLIENT_ID,
      code_verifier: verifier,
    });
    await this.acceptTokenResponse(res);
  }

  private async acceptTokenResponse(res: Response): Promise<void> {
    if (res.status === 400 || res.status === 401) {
      this.clearTokens();
      this.setState("expired");
      throw new AuthError("invalid_grant", "invalid_grant");
    }
    if (!res.ok) throw new AuthError("server", `token endpoint ${res.status}`);
    let parsed: z.infer<typeof tokenResponse>;
    try {
      parsed = tokenResponse.parse(await res.json());
    } catch {
      throw new AuthError("server", "malformed token response");
    }
    this.accessToken = parsed.access_token;
    this.accessExpiresAt = this.now() + parsed.expires_in * 1000;
    this.refreshToken = parsed.refresh_token;
    this.ephemeralOnly = !this.deps.refreshFile.save(parsed.refresh_token);
    this.setState("signed_in");
  }

  /**
   * Serialised single-flight refresh. Refresh-token rotation has NO grace window server-side
   * (section 3.2.3), so two parallel refreshes would revoke the whole family: every caller
   * shares the one in-flight promise.
   */
  refresh(): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const p = this.doRefresh().finally(() => {
      this.refreshInFlight = null;
    });
    this.refreshInFlight = p;
    return p;
  }

  private async doRefresh(): Promise<void> {
    const rt = this.refreshToken;
    if (!rt) throw new AuthError("not_signed_in", "not signed in");
    const res = await this.postForm(TOKEN_URL, { grant_type: "refresh_token", refresh_token: rt, client_id: OAUTH_CLIENT_ID });
    await this.acceptTokenResponse(res);
  }

  /** Main-process only. Never forward the return value over IPC. */
  async getAccessToken(): Promise<string> {
    if (!this.refreshToken) throw new AuthError("not_signed_in", "not signed in");
    if (this.accessToken && this.now() < this.accessExpiresAt - 30_000) return this.accessToken;
    await this.refresh();
    if (!this.accessToken) throw new AuthError("not_signed_in", "not signed in");
    return this.accessToken;
  }

  /** Authenticated GET/POST with one transparent refresh+retry on 401. */
  async authedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const attempt = async (): Promise<Response> => {
      const token = await this.getAccessToken();
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);
      headers.set("Accept", "application/json");
      try {
        return await this.deps.fetch(url, { ...init, headers, redirect: "error" });
      } catch (e) {
        throw new AuthError("network", (e as Error).message);
      }
    };
    let res = await attempt();
    if (res.status === 401) {
      this.accessToken = null;
      this.accessExpiresAt = 0;
      await this.refresh();
      res = await attempt();
    }
    return res;
  }

  private clearTokens(): void {
    this.accessToken = null;
    this.accessExpiresAt = 0;
    this.refreshToken = null;
    this.deps.refreshFile.clear();
  }

  /** RFC 7009 revoke (best effort), then forget everything locally. */
  async logout(): Promise<void> {
    const rt = this.refreshToken;
    this.cancelSignIn();
    this.clearTokens();
    this.setState("signed_out");
    if (rt) {
      try {
        await this.deps.fetch(REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: rt, client_id: OAUTH_CLIENT_ID }).toString(),
          redirect: "error",
        });
      } catch (e) {
        this.deps.log?.warn("revoke request failed (tokens were still discarded locally)", (e as Error).message);
      }
    }
  }
}
