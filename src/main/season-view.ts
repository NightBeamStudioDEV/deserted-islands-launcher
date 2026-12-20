// Pure view-model builders for Home / Events / News. No spoilers: a future day exposes ONLY its title and time.
import { DAYS, SEASON_TIMEZONE, type DayMeta } from "../shared/schedule-data";
import type { EventRow, HomeView, NewsEntry, NewsKind } from "../shared/types";

export interface ScheduleInput {
  seasonStartsAt: string | null;
  seasonStatus: string | null;
  seasonEndsAt: string | null;
  seasonName: string | null;
  /** Server-published events (isPublic only), sorted ascending: Day N is the Nth entry. */
  serverEvents: Array<{ title: string; startsAt: string; description?: string | null }>;
}

const MIN = 60_000;
export const DAY_MS = 24 * 60 * MIN;

/** Local calendar date (YYYY-MM-DD) in the season time zone. */
export function localDate(ms: number, tz = SEASON_TIMEZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

export interface ResolvedDay extends DayMeta {
  startMs: number | null;
  displayTitle: string;
}

export function resolveDays(input: ScheduleInput): ResolvedDay[] {
  const seasonStart = input.seasonStartsAt ? Date.parse(input.seasonStartsAt) : NaN;
  return DAYS.map((d, i) => {
    const server = input.serverEvents[i];
    const fromServer = server ? Date.parse(server.startsAt) : NaN;
    const startMs = Number.isFinite(fromServer) ? fromServer : Number.isFinite(seasonStart) ? seasonStart + d.offsetMinutes * MIN : null;
    return { ...d, startMs, displayTitle: server?.title?.trim() || d.title };
  });
}

export function buildEvents(input: ScheduleInput, now: number): EventRow[] {
  const days = resolveDays(input);
  const today = localDate(now);
  return days.map((d) => {
    let state: EventRow["state"] = "future";
    if (d.startMs !== null) {
      const end = d.startMs + d.durationMinutes * MIN;
      if (now >= end) state = "ended";
      else if (now >= d.startMs) state = "live";
      else if (localDate(d.startMs) === today) state = "today";
    }
    const reveal = state !== "future";
    return {
      day: d.day,
      title: d.displayTitle,
      startsAt: d.startMs !== null ? new Date(d.startMs).toISOString() : null,
      state,
      // SPOILER GUARD: future days carry nothing but title + time.
      subtitle: reveal ? d.subtitle : null,
      description: state === "today" || state === "live" ? d.description : null,
    };
  });
}

export function buildHome(input: ScheduleInput, now: number, lightsLit: number): HomeView {
  const days = resolveDays(input);
  const first = days[0]!;
  const last = days[6]!;
  const seasonStart = input.seasonStartsAt ? Date.parse(input.seasonStartsAt) : null;
  const status = input.seasonStatus;
  const blank: HomeView = {
    phase: "unknown", day: null, totalDays: 7, eyebrow: "", title: first.displayTitle, subtitle: first.subtitle, caption: "until the season opens",
    countdownTarget: null, live: false, progress: 0, lineLabel: "THE LINE", lightsLit: 0,
  };
  if (status === "ENDED" || status === "ARCHIVED" || (last.startMs !== null && now >= last.startMs + last.durationMinutes * MIN)) {
    return { ...blank, phase: "ended", eyebrow: "THE SEASON HAS ENDED", title: last.displayTitle, subtitle: "Thank you for being here.", caption: "", progress: 1, lineLabel: "THE LINE", lightsLit: 4 };
  }
  if (seasonStart === null || now < seasonStart) {
    const target = seasonStart !== null ? new Date(seasonStart).toISOString() : null;
    return {
      ...blank,
      phase: "preseason",
      eyebrow: "DESERTED ISLANDS · SEASON 2",
      title: "Season 2 — The Owing",
      subtitle: "Everything here was borrowed.",
      countdownTarget: target,
      caption: "until the season opens",
      lineLabel: "THE LINE",
      progress: 0,
    };
  }
  const endOfWeek = last.startMs ?? seasonStart + last.offsetMinutes * MIN;
  const progress = Math.min(1, Math.max(0, (now - seasonStart) / Math.max(1, endOfWeek - seasonStart)));
  const dayNumber = Math.min(7, Math.max(1, Math.floor((now - seasonStart) / DAY_MS) + 1));
  const cur = days[dayNumber - 1]!;
  const curStart = cur.startMs;
  const curEnd = curStart !== null ? curStart + cur.durationMinutes * MIN : null;
  const hhmm = cur.localStart;
  const base = { ...blank, phase: "active" as const, progress, lineLabel: `THE LINE · DAY ${dayNumber} OF 7`, lightsLit: Math.max(0, Math.min(4, lightsLit)) };

  if (curStart !== null && curEnd !== null && now >= curStart && now < curEnd) {
    return { ...base, day: dayNumber, eyebrow: `DAY ${dayNumber} OF 7 · LIVE NOW`, title: cur.displayTitle, subtitle: cur.subtitle, caption: "The event has begun. You can still join.", live: true, countdownTarget: null };
  }
  if (curEnd !== null && now >= curEnd && dayNumber < 7) {
    const next = days[dayNumber]!;
    return {
      ...base, day: dayNumber, eyebrow: `DAY ${dayNumber} OF 7 · EVENT ENDED`, title: next.displayTitle, subtitle: next.subtitle,
      caption: next.caption, countdownTarget: next.startMs !== null ? new Date(next.startMs).toISOString() : null,
    };
  }
  // Day 3: the caption counts down to the 19:30 sighting while it is still ahead.
  let target = curStart;
  if (dayNumber === 3 && curStart !== null && now < curStart - 30 * MIN) target = curStart - 30 * MIN;
  return {
    ...base, day: dayNumber, eyebrow: `DAY ${dayNumber} OF 7 · TONIGHT ${hhmm}`, title: cur.displayTitle, subtitle: cur.subtitle,
    caption: cur.caption, countdownTarget: target !== null ? new Date(target).toISOString() : null,
  };
}

export function classifyNews(title: string): NewsKind {
  const t = title.toLowerCase();
  if (/(postpone|delay|known issue|still open|carried|pushed back)/.test(t)) return "CARRIED FORWARD";
  if (/(recap|results?|winners?|final tally|what .* left behind)/.test(t)) return "PAID";
  if (/(update|re-?verify|read this|before day|required|must |action needed|rules)/.test(t)) return "OWED";
  return "ENTERED";
}

export function buildNews(items: Array<{ id: string; title: string; bodyMd: string; publishedAt: string; pinned?: boolean }>): NewsEntry[] {
  return [...items]
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .map((a) => ({ id: a.id, kind: classifyNews(a.title), title: a.title, bodyMd: a.bodyMd, publishedAt: a.publishedAt }));
}
