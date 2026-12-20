import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { ISSUER } from "../../shared/constants";

export const CALLBACK_TIMEOUT_MS = 300_000;

const CLOSE_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>NightBeam</title></head><body><p>You can close this tab.</p></body></html>';
// Section 3.2.1 step 5: static page, no external or inline resources.
const PAGE_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export interface LoopbackResult {
  code: string;
}

export class LoopbackError extends Error {
  constructor(
    readonly reason: "timeout" | "cancelled" | "denied" | "invalid" | "listen_failed",
    message: string,
  ) {
    super(message);
    this.name = "LoopbackError";
  }
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export interface LoopbackListener {
  port: number;
  /** Resolves with the authorization code of the single valid callback. */
  result: Promise<LoopbackResult>;
  cancel(): void;
}

/**
 * Section 3.2.1 step 3/5. Binds 127.0.0.1:0, accepts exactly one valid `GET /callback`,
 * checks Host (DNS-rebinding), state (timing-safe) and iss, then closes. 300 s timeout.
 */
export async function startLoopback(expectedState: string, timeoutMs = CALLBACK_TIMEOUT_MS): Promise<LoopbackListener> {
  let settled = false;
  let resolveFn!: (r: LoopbackResult) => void;
  let rejectFn!: (e: Error) => void;
  const result = new Promise<LoopbackResult>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  result.catch(() => undefined);

  const server = http.createServer();
  let timer: NodeJS.Timeout | undefined;

  const finish = (fn: () => void) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    fn();
    server.close();
    server.closeAllConnections?.();
  };

  const respond = (res: http.ServerResponse, status: number, body: string) => {
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": PAGE_CSP,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      Connection: "close",
    });
    res.end(body);
  };

  let port = 0;
  server.on("request", (req, res) => {
    if (settled) return respond(res, 410, "<p>Gone</p>");
    if (req.headers.host !== `127.0.0.1:${port}`) return respond(res, 400, "<p>Bad request</p>");
    if (req.method !== "GET") return respond(res, 405, "<p>Method not allowed</p>");
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    } catch {
      return respond(res, 400, "<p>Bad request</p>");
    }
    if (url.pathname !== "/callback") return respond(res, 404, "<p>Not found</p>");

    const state = url.searchParams.get("state") ?? "";
    const iss = url.searchParams.get("iss");
    if (!safeEqual(state, expectedState)) return respond(res, 400, "<p>Bad request</p>"); // does NOT consume the single slot
    if (iss !== ISSUER) return respond(res, 400, "<p>Bad request</p>");

    const error = url.searchParams.get("error");
    if (error) {
      respond(res, 200, CLOSE_PAGE);
      return finish(() => rejectFn(new LoopbackError(error === "access_denied" ? "denied" : "invalid", `authorization ${error}`)));
    }
    const code = url.searchParams.get("code") ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return respond(res, 400, "<p>Bad request</p>");
    respond(res, 200, CLOSE_PAGE);
    finish(() => resolveFn({ code }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (e) => reject(new LoopbackError("listen_failed", (e as Error).message)));
    server.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
  });
  port = (server.address() as AddressInfo).port;

  timer = setTimeout(() => finish(() => rejectFn(new LoopbackError("timeout", "sign-in timed out"))), timeoutMs);
  timer.unref?.();

  return {
    port,
    result,
    cancel: () => finish(() => rejectFn(new LoopbackError("cancelled", "sign-in cancelled"))),
  };
}
