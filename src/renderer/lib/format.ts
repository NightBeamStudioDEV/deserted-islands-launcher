const MB = 1024 * 1024;

export function fmtBytes(n: number): string {
  if (n >= 1024 * MB) return `${(n / (1024 * MB)).toFixed(1)} GB`;
  if (n >= 10 * MB) return `${Math.round(n / MB)} MB`;
  if (n >= MB) return `${(n / MB).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(n / 1024))} KB`;
}

export function progressLine(p: { label: string; received: number; total: number; speedBps: number | null; indeterminate: boolean }): string {
  if (p.indeterminate || p.total <= 0) return p.label;
  const parts = [p.label, `${fmtBytes(p.received)} of ${fmtBytes(p.total)}`];
  if (p.speedBps && p.speedBps > 1024) {
    parts.push(`${fmtBytes(p.speedBps)}/s`);
    const left = (p.total - p.received) / p.speedBps;
    if (left > 5) parts.push(left >= 90 ? `about ${Math.round(left / 60)} min` : `about ${Math.round(left)} s`);
  }
  return parts.join(" · ");
}

const pad = (n: number) => String(n).padStart(2, "0");

export function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return d > 0 ? `${pad(d)} : ${pad(h)} : ${pad(m)} : ${pad(sec)}` : `${pad(h)} : ${pad(m)} : ${pad(sec)}`;
}

export const SEASON_TZ = "Africa/Tunis";

function parts(date: Date, tz: string | undefined, opts: Intl.DateTimeFormatOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: tz }).formatToParts(date)) out[p.type] = p.value;
  return out;
}

/** "Wed 20:00" in the chosen zone (24 h clock, English weekday). */
export function dayTime(iso: string, tz: string | undefined): string {
  const p = parts(new Date(iso), tz, { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${p.weekday} ${p.hour}:${p.minute}`;
}

export function shortDate(iso: string): string {
  const p = parts(new Date(iso), undefined, { day: "2-digit", month: "short" });
  return `${p.day} ${p.month}`.toUpperCase();
}

export function zonesDiffer(iso: string | null): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  const a = parts(d, SEASON_TZ, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const b = parts(d, undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return a.hour !== b.hour || a.minute !== b.minute;
}
