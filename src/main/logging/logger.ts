import fs from "node:fs";
import path from "node:path";
import { redact, redactValue } from "./redact";

export type LogLevel = "debug" | "info" | "warn" | "error";
export interface LogLine {
  ts: string;
  level: LogLevel;
  scope: string;
  text: string;
}

export interface LoggerOptions {
  dir?: string;
  ringSize?: number;
  maxFileBytes?: number;
  keepFiles?: number;
  console?: boolean;
  sink?: (line: LogLine) => void;
}

/**
 * Every sink receives text that has already been through {@link redact}.
 * Nothing in this module writes an un-redacted string anywhere.
 */
export class Logger {
  private readonly ring: LogLine[] = [];
  private readonly ringSize: number;
  private fd: number | null = null;
  private fileBytes = 0;
  private readonly file: string | null;
  private readonly maxFileBytes: number;
  private readonly keepFiles: number;
  private readonly useConsole: boolean;
  private readonly extraSink?: (line: LogLine) => void;

  constructor(opts: LoggerOptions = {}) {
    this.ringSize = opts.ringSize ?? 2000;
    this.maxFileBytes = opts.maxFileBytes ?? 1_000_000;
    this.keepFiles = opts.keepFiles ?? 3;
    this.useConsole = opts.console ?? false;
    this.extraSink = opts.sink;
    if (opts.dir) {
      fs.mkdirSync(opts.dir, { recursive: true });
      this.file = path.join(opts.dir, "launcher.log");
      try {
        this.fileBytes = fs.statSync(this.file).size;
      } catch {
        this.fileBytes = 0;
      }
    } else {
      this.file = null;
    }
  }

  get logsDir(): string | null {
    return this.file ? path.dirname(this.file) : null;
  }

  scope(name: string) {
    return {
      debug: (...a: unknown[]) => this.write("debug", name, a),
      info: (...a: unknown[]) => this.write("info", name, a),
      warn: (...a: unknown[]) => this.write("warn", name, a),
      error: (...a: unknown[]) => this.write("error", name, a),
    };
  }

  /** Raw game output (already stripped of NB_HANDOFF frames by the broker); redacted here too. */
  game(text: string): void {
    this.write("info", "game", [text]);
  }

  write(level: LogLevel, scope: string, args: unknown[]): void {
    const text = args.map((a) => redactValue(a)).join(" ");
    const line: LogLine = { ts: new Date().toISOString(), level, scope: redact(scope), text };
    this.ring.push(line);
    if (this.ring.length > this.ringSize) this.ring.splice(0, this.ring.length - this.ringSize);
    if (this.useConsole) {
      // eslint-disable-next-line no-console
      (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(this.format(line));
    }
    this.extraSink?.(line);
    this.appendFile(this.format(line));
  }

  recent(limit = 500): LogLine[] {
    return this.ring.slice(-limit);
  }

  /** Redacted plain text of the in-memory ring, for the diagnostics viewer / "Copy details". */
  dump(limit = 500): string {
    return this.recent(limit).map((l) => this.format(l)).join("\n");
  }

  clear(): void {
    this.ring.length = 0;
  }

  close(): void {
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch {
        /* ignore */
      }
      this.fd = null;
    }
  }

  private format(l: LogLine): string {
    return `${l.ts} ${l.level.toUpperCase().padEnd(5)} [${l.scope}] ${l.text}`;
  }

  private appendFile(text: string): void {
    if (!this.file) return;
    try {
      if (this.fd === null) this.fd = fs.openSync(this.file, "a", 0o600);
      const data = `${text}\n`;
      fs.writeSync(this.fd, data);
      this.fileBytes += Buffer.byteLength(data);
      if (this.fileBytes > this.maxFileBytes) this.rotate();
    } catch {
      /* logging must never crash the launcher */
    }
  }

  private rotate(): void {
    if (!this.file) return;
    this.close();
    try {
      for (let i = this.keepFiles - 1; i >= 1; i--) {
        const from = `${this.file}.${i}`;
        if (fs.existsSync(from)) fs.renameSync(from, `${this.file}.${i + 1}`);
      }
      fs.renameSync(this.file, `${this.file}.1`);
      const oldest = `${this.file}.${this.keepFiles + 1}`;
      if (fs.existsSync(oldest)) fs.rmSync(oldest, { force: true });
    } catch {
      /* ignore */
    }
    this.fileBytes = 0;
  }
}
