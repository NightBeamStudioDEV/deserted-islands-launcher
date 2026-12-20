import { createHash, randomBytes } from "node:crypto";
import { AUTHORIZE_URL, OAUTH_CLIENT_ID, OAUTH_SCOPE } from "../../shared/constants";

const b64url = (b: Buffer) => b.toString("base64url");

/** RFC 7636 section 4: 32 random bytes -> 43 base64url characters. */
export function generateVerifier(): string {
  return b64url(randomBytes(32));
}

/** S256: base64url(sha256(ascii(verifier))). */
export function challengeFor(verifier: string): string {
  return b64url(createHash("sha256").update(verifier, "ascii").digest());
}

export function generateState(): string {
  return b64url(randomBytes(32));
}

export interface PkcePair {
  verifier: string;
  challenge: string;
  state: string;
}

export function newPkce(): PkcePair {
  const verifier = generateVerifier();
  return { verifier, challenge: challengeFor(verifier), state: generateState() };
}

/** Exactly the parameter set (and order) mandated by section 3.2.1 step 4. */
export function buildAuthorizeUrl(port: number, pkce: Pick<PkcePair, "challenge" | "state">): string {
  const redirect = `http://127.0.0.1:${port}/callback`;
  const q =
    `response_type=code&client_id=${OAUTH_CLIENT_ID}` +
    `&redirect_uri=${encodeURIComponent(redirect)}` +
    `&scope=${encodeURIComponent(OAUTH_SCOPE)}` +
    `&state=${pkce.state}&code_challenge=${pkce.challenge}&code_challenge_method=S256`;
  return `${AUTHORIZE_URL}?${q}`;
}
