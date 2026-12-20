// Public interface stub for the NightBeam ephemeral session handoff broker.
//
// In official signed releases, this module coordinates single-use cryptographic session
// grants between the launcher and the verified game client over stdio pipes (never writing
// credentials or private keys to disk or process argv). The exact wire framing and
// anti-tamper validation protocol are kept private to protect server integrity.
//
// See SECURITY.md for full transparency details.

export const FRAME_PREFIX = "";
export const MAX_STDIN_LINE_BYTES = 4096;
export const MIN_INTERVAL_MS = 3000;
export const MAX_PER_HOUR = 40;

export type GrantResult =
  | { ok: true; grantId: string; expiresAt: number; serverId: string }
  | { ok: false; code: string; message: string };

export interface BrokerDeps {
  sessionId: string;
  serverId: string;
  serverAddress: string;
  modpackVersion: string;
  writeStdin: (line: string) => void;
  requestGrant: (publicKeyB64Url: string) => Promise<GrantResult>;
  onGrantResult?: (r: GrantResult) => void;
  now?: () => number;
  log?: { warn: (...a: unknown[]) => void; info: (...a: unknown[]) => void };
}

export class GrantBroker {
  constructor(private readonly d: BrokerDeps) {}

  sendHello(): void {
    // Private session handoff implementation injected in official signed builds.
    void this.d.sessionId;
  }

  feedStderr(chunk: Buffer | string): string {
    return typeof chunk === "string" ? chunk : chunk.toString("utf8");
  }
}
