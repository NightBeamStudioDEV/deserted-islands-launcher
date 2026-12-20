// Log redaction (NightBeam Launcher Security Spec).
// Applied to EVERY log sink: file, in-memory ring (diagnostics viewer), console and
// captured game output. No token string may ever reach disk or the renderer.

const REDACTED = "[REDACTED]";

interface Rule {
  re: RegExp;
  replace: string | ((substring: string, ...groups: string[]) => string);
}

const RULES: Rule[] = [
  // NightBeam DI tokens (exact contract is 43 chars; we are deliberately broader).
  { re: /nbdi_(?:at|rt)_[A-Za-z0-9_-]+/g, replace: "nbdi_[REDACTED]" },
  // Authorization header in any common serialisation.
  { re: /(authorization["']?\s*[:=]\s*["']?)(?:Bearer\s+|Bot\s+|Basic\s+)?[^\s"',;}]+/gi, replace: `$1${REDACTED}` },
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, replace: `Bearer ${REDACTED}` },
  // OAuth parameters in query strings / form bodies / key=value log lines.
  { re: /\b(code_verifier|refresh_token|access_token|client_secret|id_token|device_code|user_code)=([^\s&"']+)/gi, replace: `$1=${REDACTED}` },
  { re: /(^|[?&\s"'])(code|state)=([A-Za-z0-9._~%+/=-]{8,})/g, replace: `$1$2=${REDACTED}` },
  // JSON forms of the same secrets.
  {
    re: /("(?:access_token|refresh_token|id_token|code_verifier|accessToken|refreshToken|grantId|device_code|client_secret|authorization)"\s*:\s*)"[^"]*"/gi,
    replace: `$1"${REDACTED}"`,
  },
  // Minecraft launch argument carrying a session token.
  { re: /(--accessToken[ =])\S+/g, replace: `$1${REDACTED}` },
  // JWT-shaped Microsoft/Xbox tokens.
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, replace: REDACTED },
  // Unconditional: the handoff frames must never be logged.
  { re: /\u001ENB_HANDOFF .*/g, replace: "[NB_HANDOFF frame removed]" },
];

export function redact(input: string): string {
  let out = input;
  for (const rule of RULES) {
    out = out.replace(rule.re, rule.replace as string);
  }
  return out;
}

export function redactValue(value: unknown, depth = 0): string {
  if (typeof value === "string") return redact(value);
  if (value instanceof Error) return redact(`${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ""}`);
  if (value === undefined) return "undefined";
  if (depth > 3) return "[nested]";
  try {
    return redact(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) ?? String(value));
  } catch {
    return redact(String(value));
  }
}
