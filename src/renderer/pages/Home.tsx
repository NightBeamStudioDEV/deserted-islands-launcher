import { useEffect, useMemo, useRef, useState } from "react";
import type { LauncherState } from "../../shared/types";
import { Horizon } from "../components/Horizon";
import { HeroCanvas } from "../components/HeroCanvas";
import { countdown } from "../lib/format";
import { VB_H, VB_W, lineY } from "../lib/scene-geometry";

let introPlayed = false; // the one-time fade-in is not replayed when returning to Home

function Countdown({ target, frozen }: { target: string; frozen: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (frozen) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [frozen, target]);
  return <div className="figure text-fg">{countdown(new Date(target).getTime() - now)}</div>;
}

/** Scene y (viewBox units) to CSS pixels inside the hero, matching `xMidYMid slice`. */
function useSceneY(host: React.RefObject<HTMLDivElement | null>) {
  const [box, setBox] = useState({ s: 0.8, oy: 0 });
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const s = Math.max(r.width / VB_W, r.height / VB_H);
      setBox({ s, oy: (r.height - VB_H * s) / 2 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [host]);
  return (y: number) => box.oy + y * box.s;
}

export function Home({ state }: { state: LauncherState }) {
  const { home, game, settings } = state;
  const hostRef = useRef<HTMLDivElement>(null);
  const toY = useSceneY(hostRef);
  const [intro] = useState(() => !introPlayed);
  useEffect(() => {
    introPlayed = true;
  }, []);

  const hour = new Date().getHours();
  const bloodMoon = home.day === 5 && home.phase === "active" && hour >= 20;
  const hero = useMemo(
    () => ({
      day: home.day,
      progress: home.progress,
      lightsLit: home.lightsLit,
      bloodMoon,
      surge: home.day === 7 && home.live,
    }),
    [home.day, home.progress, home.lightsLit, bloodMoon, home.live],
  );
  const ended = home.phase === "ended";

  return (
    <div className="hero" ref={hostRef}>
      <HeroCanvas {...hero} paused={game.running} reduceMotion={settings.reduceMotion}>
        <Horizon progress={home.progress} line={ended ? "hidden" : "shown"} pulse={home.day === 7 && !settings.reduceMotion} fulcrumRim={home.day === 6 || home.day === 7} sail={home.day === 3} />
      </HeroCanvas>
      <div className="vignette" />
      <div className="scrim" />
      <div className="label line-label" style={{ top: `${toY(lineY(home.progress))}px` }}>
        {home.lineLabel}
      </div>
      <div className={`headline${intro ? "" : " played"}`}>
        <div className="label text-amber-500">{home.eyebrow}</div>
        <h1 className="display-xl mt-4 mb-0 font-normal">{home.title}</h1>
        <div className="lede text-fg-muted mt-3">{home.subtitle}</div>
        {home.live ? (
          <div className="mt-8">
            <div className="label text-amber-500">Live now</div>
          </div>
        ) : home.countdownTarget ? (
          <div className="mt-8">
            <Countdown target={home.countdownTarget} frozen={game.running} />
          </div>
        ) : (
          <div className="mt-8" />
        )}
        <div className="ui-s text-fg-subtle mt-1">{home.caption}</div>
      </div>
      {intro ? <div className="fade-in" /> : null}
    </div>
  );
}
