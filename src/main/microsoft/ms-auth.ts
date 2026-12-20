// Optional Microsoft account (device-code flow + @xmcl/user Xbox/Minecraft exchange).
// Microsoft tokens are stored with safeStorage and are NEVER sent to nightbeam.dev (section 5 item 8).
import { MicrosoftAuthenticator } from "@xmcl/user";
import { z } from "zod";
import type { SecretFile } from "../auth/token-store";
import type { FetchLike } from "../net/http";

declare const __NB_MS_CLIENT_ID__: string | undefined;
export const MS_CLIENT_ID: string = typeof __NB_MS_CLIENT_ID__ !== "undefined" ? __NB_MS_CLIENT_ID__ : "";

const DEVICE = "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
const TOKEN = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const SCOPE = "XboxLive.signin offline_access";
const PROFILE = "https://api.minecraftservices.com/minecraft/profile";

const deviceSchema = z.object({ device_code: z.string(), user_code: z.string(), verification_uri: z.string().url(), expires_in: z.number(), interval: z.number().optional() });
const tokenSchema = z.object({ access_token: z.string(), refresh_token: z.string().optional(), expires_in: z.number().optional() });
const profileSchema = z.object({ id: z.string().regex(/^[0-9a-f]{32}$/i), name: z.string().min(1).max(16) });

export interface MsProfile {
  name: string;
  uuid: string; // dashed
}
export interface MsDeps {
  fetch: FetchLike;
  refreshFile: SecretFile;
  clientId?: string;
  onDeviceCode?: (c: { userCode: string; verificationUri: string } | null) => void;
  sleep?: (ms: number) => Promise<void>;
  log?: { warn: (...a: unknown[]) => void; info: (...a: unknown[]) => void };
}

const dash = (id: string) => `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`.toLowerCase();

export class MicrosoftAccount {
  profile: MsProfile | null = null;
  private cancelled = false;
  constructor(private readonly d: MsDeps) {}

  get configured(): boolean {
    return (this.d.clientId ?? MS_CLIENT_ID).length > 0;
  }

  private async form(url: string, params: Record<string, string>): Promise<Response> {
    return this.d.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(params).toString(),
      redirect: "error",
    });
  }

  /** Exchanges a Microsoft access token for the Minecraft profile via Xbox Live/XSTS (no token is kept). */
  private async resolveProfile(msAccessToken: string): Promise<MsProfile> {
    const auth = new MicrosoftAuthenticator({ fetch: this.d.fetch });
    const { minecraftXstsResponse } = await auth.acquireXBoxToken(msAccessToken);
    const uhs = minecraftXstsResponse.DisplayClaims.xui[0].uhs;
    const mc = await auth.loginMinecraftWithXBox(uhs, minecraftXstsResponse.Token);
    const res = await this.d.fetch(PROFILE, { headers: { Authorization: `Bearer ${mc.access_token}`, Accept: "application/json" }, redirect: "error" });
    if (!res.ok) throw new Error(res.status === 404 ? "This Microsoft account does not own Minecraft: Java Edition." : `profile HTTP ${res.status}`);
    const p = profileSchema.parse(await res.json());
    return { name: p.name, uuid: dash(p.id) };
  }

  async login(): Promise<MsProfile> {
    if (!this.configured) throw new Error("Microsoft sign-in is not configured in this build.");
    const clientId = this.d.clientId ?? MS_CLIENT_ID;
    this.cancelled = false;
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const dr = await this.form(DEVICE, { client_id: clientId, scope: SCOPE });
    if (!dr.ok) throw new Error(`Microsoft device code HTTP ${dr.status}`);
    const dev = deviceSchema.parse(await dr.json());
    this.d.onDeviceCode?.({ userCode: dev.user_code, verificationUri: dev.verification_uri });
    const deadline = Date.now() + dev.expires_in * 1000;
    let interval = Math.max(2, dev.interval ?? 5) * 1000;
    try {
      while (Date.now() < deadline && !this.cancelled) {
        await sleep(interval);
        const tr = await this.form(TOKEN, { grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: clientId, device_code: dev.device_code });
        const body = (await tr.json()) as Record<string, unknown>;
        if (tr.ok) {
          const tok = tokenSchema.parse(body);
          if (tok.refresh_token) this.d.refreshFile.save(tok.refresh_token);
          this.profile = await this.resolveProfile(tok.access_token);
          return this.profile;
        }
        const err = String(body.error ?? "");
        if (err === "authorization_pending") continue;
        if (err === "slow_down") {
          interval += 5000;
          continue;
        }
        throw new Error(err === "authorization_declined" ? "Microsoft sign-in was declined." : err === "expired_token" ? "The Microsoft code expired." : `Microsoft sign-in failed (${err || tr.status}).`);
      }
      throw new Error(this.cancelled ? "Microsoft sign-in was cancelled." : "The Microsoft code expired.");
    } finally {
      this.d.onDeviceCode?.(null);
    }
  }

  cancel(): void {
    this.cancelled = true;
  }

  async restore(): Promise<MsProfile | null> {
    if (!this.configured) return null;
    const rt = this.d.refreshFile.load();
    if (!rt) return null;
    try {
      const tr = await this.form(TOKEN, { grant_type: "refresh_token", client_id: this.d.clientId ?? MS_CLIENT_ID, refresh_token: rt, scope: SCOPE });
      if (!tr.ok) {
        if (tr.status === 400 || tr.status === 401) this.d.refreshFile.clear();
        return null;
      }
      const tok = tokenSchema.parse(await tr.json());
      if (tok.refresh_token) this.d.refreshFile.save(tok.refresh_token);
      this.profile = await this.resolveProfile(tok.access_token);
      return this.profile;
    } catch (e) {
      this.d.log?.warn("microsoft restore failed", (e as Error).message);
      return null;
    }
  }

  logout(): void {
    this.profile = null;
    this.d.refreshFile.clear();
  }
}
