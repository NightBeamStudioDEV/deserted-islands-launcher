import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Logger } from "../src/main/logging/logger";
import { redact, redactValue } from "../src/main/logging/redact";
import { rmrf, tmpDir } from "./helpers";

const AT = `nbdi_at_${"a1B2c3D4".repeat(5)}abc`; // 43 chars
const RT = `nbdi_rt_${"Z9y8X7w6".repeat(5)}_-_`;
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r";

describe("log redaction (section 3.2.6)", () => {
  it("has well-formed fixtures", () => {
    expect(AT).toMatch(/^nbdi_at_[A-Za-z0-9_-]{43}$/);
    expect(RT).toMatch(/^nbdi_rt_[A-Za-z0-9_-]{43}$/);
  });

  it.each([
    ["bare access token", `token is ${AT} ok`],
    ["bare refresh token", `rt=${RT}`],
    ["inside JSON", JSON.stringify({ note: AT, nested: { rt: RT } })],
    ["inside a URL", `https://nightbeam.dev/x?y=${AT}&z=1`],
    ["Authorization header (colon)", `Authorization: Bearer ${AT}`],
    ["authorization header (lowercase, JSON)", JSON.stringify({ authorization: `Bearer ${AT}` })],
    ["Authorization header without Bearer", `Authorization: ${AT}`],
    ["bearer in free text", `sent Bearer ${AT} to server`],
    ["error message echoing a token", new Error(`request failed for ${AT}`).message],
  ])("removes every nbdi token: %s", (_n, line) => {
    const out = redact(line);
    expect(out).not.toMatch(/nbdi_(?:at|rt)_[A-Za-z0-9_-]{10,}/);
    expect(out).not.toContain(AT.slice(8));
    expect(out).not.toContain(RT.slice(8));
  });

  it("removes the OAuth parameters code=, code_verifier=, refresh_token=, state=", () => {
    const line = "GET /callback?code=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG&state=STATESTATESTATESTATE1234567890abcdefghij&iss=https://nightbeam.dev";
    const out = redact(line);
    expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(out).not.toContain("STATESTATE");
    expect(out).toContain("code=[REDACTED]");
    expect(redact("grant_type=authorization_code&code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk&client_id=x")).not.toContain("dBjftJeZ");
    expect(redact("body: refresh_token=somesecretvalue123&client_id=x")).toBe("body: refresh_token=[REDACTED]&client_id=x");
    expect(redact("access_token=abc.def")).toBe("access_token=[REDACTED]");
  });

  it("removes JSON secret fields, session arguments, JWTs and handoff frames", () => {
    expect(redact('{"refresh_token":"abc123","grantId":"G123456789012345678901","x":1}')).not.toMatch(/abc123|G1234567/);
    expect(redact("java -cp x Main --accessToken eyJsecretvalue --username a")).not.toContain("eyJsecretvalue");
    expect(redact(`msa ${JWT} done`)).not.toContain("dBjftJeZ4CVPmB92K27");
    const frame = `\u001ENB_HANDOFF {"t":"grant_req","v":1,"sessionId":"s","reqId":"r","publicKey":"${"p".repeat(43)}"}`;
    const out = redact(`before ${frame}`);
    expect(out).not.toContain("grant_req");
    expect(out).not.toContain("p".repeat(43));
  });

  it("leaves ordinary text alone", () => {
    const t = "Installing Java 21 · 38 of 46 MB, then the code path continues; state machine idle";
    expect(redact(t)).toBe(t);
  });

  it("redactValue handles errors, objects and cycles without leaking", () => {
    const e = new Error(`boom ${AT}`);
    expect(redactValue(e)).not.toContain(AT.slice(8));
    const o: Record<string, unknown> = { token: AT };
    o.self = o;
    expect(redactValue(o)).not.toContain(AT.slice(8));
    expect(redactValue({ a: { b: { c: { d: AT } } } })).not.toContain(AT.slice(8));
  });
});

describe("Logger: every sink is redacted", () => {
  let dir = "";
  beforeEach(() => (dir = tmpDir()));
  afterEach(() => rmrf(dir));

  it("writes zero token material to the log file, the in-memory ring, the dump, the sink and game output", () => {
    const sinkLines: string[] = [];
    const log = new Logger({ dir, sink: (l) => sinkLines.push(`${l.scope} ${l.text}`) });
    const s = log.scope("auth");
    s.info(`token ${AT}`);
    s.warn("Authorization: Bearer", AT);
    s.error(new Error(`failed refresh ${RT}`));
    s.debug({ refresh_token: RT, code: "x" }, "code=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg");
    log.game(`[Render thread/INFO]: session ${AT} \u001ENB_HANDOFF {"t":"grant_req","publicKey":"${"q".repeat(43)}"}`);
    log.write("info", `scope-${AT}`, ["x"]);
    log.close();

    const onDisk = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
    const everything = [onDisk, log.dump(), JSON.stringify(log.recent()), sinkLines.join("\n")].join("\n");
    expect(everything).not.toMatch(/nbdi_(?:at|rt)_[A-Za-z0-9_-]{8,}/);
    expect(everything).not.toContain("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg");
    expect(everything).not.toContain("q".repeat(43));
    expect(everything).not.toContain("grant_req");
    expect(onDisk.length).toBeGreaterThan(0);
  });

  it("rotates files and still never writes a token", () => {
    const log = new Logger({ dir, maxFileBytes: 400, keepFiles: 2 });
    for (let i = 0; i < 60; i++) log.write("info", "t", [`line ${i} ${AT}`]);
    log.close();
    for (const f of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, f), "utf8")).not.toMatch(/nbdi_(?:at|rt)_[A-Za-z0-9_-]{8,}/);
    expect(fs.readdirSync(dir).length).toBeGreaterThan(1);
  });
});
