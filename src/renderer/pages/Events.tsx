import { useState } from "react";
import type { EventRow, LauncherState } from "../../shared/types";
import { SEASON_TZ, dayTime, zonesDiffer } from "../lib/format";
import { S } from "../strings";

function TideCurve({ events }: { events: EventRow[] }) {
  const n = 7;
  const xs = Array.from({ length: n }, (_, i) => (i + 0.5) / n);
  const ys = xs.map((_, i) => 46 - (i / (n - 1)) * 34); // rises left to right
  const d = xs.map((x, i) => `${i === 0 ? "M" : "L"}${(x * 700).toFixed(1)},${ys[i]!.toFixed(1)}`).join(" ");
  const smooth = xs
    .map((x, i) => {
      const px = x * 700;
      const py = ys[i]!;
      if (i === 0) return `M${px.toFixed(1)},${py.toFixed(1)}`;
      const qx = xs[i - 1]! * 700;
      const qy = ys[i - 1]!;
      const mx = (px + qx) / 2;
      return `C${mx.toFixed(1)},${qy.toFixed(1)} ${mx.toFixed(1)},${py.toFixed(1)} ${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");
  const today = events.find((e) => e.state === "today" || e.state === "live");
  const ti = today ? today.day - 1 : -1;
  return (
    <div className="relative my-2 h-14" aria-hidden="true">
      <svg viewBox="0 0 700 56" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        <path d={smooth || d} fill="none" stroke="#1b6491" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        {xs.map((x, i) => (
          <line key={i} x1={x * 700} x2={x * 700} y1={ys[i]! + 4} y2={ys[i]! + 10} stroke={i === ti ? "#f2a534" : "#7c8796"} strokeWidth="1" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {ti >= 0 ? (
        <>
          <span className="absolute h-1.5 w-1.5 rounded-full bg-amber-500" style={{ left: `${xs[ti]! * 100}%`, top: `${(ys[ti]! / 56) * 100}%`, transform: "translate(-50%, -50%)" }} />
          <span className="absolute w-px bg-amber-500" style={{ left: `${xs[ti]! * 100}%`, top: `${(ys[ti]! / 56) * 100}%`, bottom: "-8px" }} />
        </>
      ) : null}
    </div>
  );
}

function Row({ e, tz, open, onToggle }: { e: EventRow; tz: string | undefined; open: boolean; onToggle: () => void }) {
  // Events stay blurred until the event actually begins (`live` or `ended`).
  const revealed = e.state === "live" || e.state === "ended";
  const current = e.state === "live";
  const past = e.state === "ended";
  const stateLabel =
    e.state === "ended"
      ? S.events.ended
      : e.state === "live"
        ? S.events.live
        : e.state === "today"
          ? "SOON"
          : "LOCKED";
  const inner = (
    <>
      {current ? <span className="bar" /> : null}
      <div className="flex items-baseline gap-4 py-3">
        <span className="label w-[72px] shrink-0 text-fg-subtle">Day {e.day}</span>
        {revealed ? (
          <span className={`display-m flex-1 ${past ? "text-fg-muted" : "text-fg"}`}>{e.title}</span>
        ) : (
          <span className="display-m flex-1 blur-[7px] select-none pointer-events-none opacity-60 text-fg-muted" aria-hidden="true">
            Hidden Chapter Event
          </span>
        )}
        <span className="ui tnum text-right text-fg">{e.startsAt ? dayTime(e.startsAt, tz) : ""}</span>
        <span className={`label w-[84px] shrink-0 text-right ${current ? "text-amber-500" : "text-fg-subtle"}`}>{stateLabel}</span>
      </div>
      {revealed ? (
        <>
          {e.subtitle ? <div className="lede pb-3 pl-[88px] text-fg-muted text-[16px] leading-6">{e.subtitle}</div> : null}
          {(current || (open && past)) && e.description ? <div className="body pb-4 pl-[88px] text-fg-muted max-w-[68ch]">{e.description}</div> : null}
        </>
      ) : (
        <div className="ui-s pb-3 pl-[88px] text-fg-subtle">Reveals automatically when this event starts.</div>
      )}
    </>
  );
  return revealed ? (
    <button type="button" className="ledger-row" aria-expanded={current || open} onClick={onToggle}>
      {inner}
    </button>
  ) : (
    <div className="ledger-row" aria-label={`Day ${e.day}: locked until event starts`}>{inner}</div>
  );
}

export function Events({ state }: { state: LauncherState }) {
  const [local, setLocal] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const events = state.events;
  const differs = zonesDiffer(events.find((e) => e.startsAt)?.startsAt ?? null);
  const tz = local ? undefined : SEASON_TZ;
  return (
    <div className="page margin-x pt-8 pb-12">
      <div className="mx-auto max-w-[960px]">
        <div className="flex items-baseline justify-between">
          <h1 className="display-l m-0 font-normal">{S.events.title}</h1>
          <div className="ui-s text-fg-subtle flex items-center gap-4">
            <span>{local ? S.events.tzLocal : S.events.tz}</span>
            {differs ? (
              <button type="button" className="link" onClick={() => setLocal((v) => !v)}>
                {local ? S.events.showTunis : S.events.showLocal}
              </button>
            ) : null}
          </div>
        </div>
        <div className="mt-3 border-t border-obsidian-700" />
        {events.length === 0 ? (
          <div className="lede mt-12 text-fg-muted">{S.events.empty}</div>
        ) : (
          <>
            <TideCurve events={events} />
            <div className="border-t border-obsidian-700">
              {events.map((e) => (
                <Row key={e.day} e={e} tz={tz} open={open === e.day} onToggle={() => setOpen((v) => (v === e.day ? null : e.day))} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
