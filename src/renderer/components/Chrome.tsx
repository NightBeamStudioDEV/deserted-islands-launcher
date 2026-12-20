import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LauncherState } from "../../shared/types";
import { progressLine } from "../lib/format";
import { S } from "../strings";
import markUrl from "../assets/nb-mark.png";
import { Chevron, CloseIcon, Maximise, Minimise } from "./Icons";

export type TabId = "home" | "events" | "news" | "settings";
export const TABS: TabId[] = ["home", "events", "news", "settings"];

export function TitleBar({ tab, onTab, overHero }: { tab: TabId; onTab: (t: TabId) => void; overHero: boolean }) {
  const api = window.nightbeam;
  return (
    <header className={`titlebar${overHero ? " over-hero" : ""}`}>
      <div className="lockup">
        <img src={markUrl} alt="NightBeam" />
        <span className="nb">NightBeam</span>
        <span className="rule" />
        <span className="season">{S.season}</span>
      </div>
      <div className="flex-1" />
      <div className="tabs nodrag" role="tablist" aria-label="Pages">
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls="page" className="tab" onClick={() => onTab(t)}>
            {S.nav[t]}
          </button>
        ))}
      </div>
      <div className="winctl nodrag">
        <button type="button" aria-label="Minimise" onClick={() => void api.minimize()}>
          <Minimise />
        </button>
        <button type="button" aria-label="Maximise" onClick={() => void api.toggleMaximize()}>
          <Maximise />
        </button>
        <button type="button" aria-label="Close" className="close" onClick={() => void api.close()}>
          <CloseIcon />
        </button>
      </div>
    </header>
  );
}

function Tideline({ state }: { state: LauncherState }) {
  const p = state.progress;
  const active = p.kind !== "idle";
  const [done, setDone] = useState(false);
  const prev = useRef(active);
  useEffect(() => {
    if (prev.current && !active) {
      setDone(true);
      const id = window.setTimeout(() => setDone(false), 450);
      prev.current = active;
      return () => window.clearTimeout(id);
    }
    prev.current = active;
  }, [active]);
  if (!active && !done) return <div className="tide" aria-hidden="true" />;
  const frac = p.total > 0 ? Math.min(1, p.received / p.total) : 0;
  return (
    <div className={`tide${done ? " done" : ""}`} role="progressbar" aria-label={p.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.indeterminate ? undefined : Math.round(frac * 100)}>
      {done ? <div className="fill" style={{ ["--p" as string]: 1 }} /> : p.indeterminate || p.total <= 0 ? <div className="seg" /> : <div className="fill" style={{ ["--p" as string]: frac }} />}
    </div>
  );
}

function ServerStatus({ state }: { state: LauncherState }) {
  const { server, offline } = state;
  if (offline) return (<><span className="dot bad" /><span className="ui-s">You are offline</span></>);
  if (server.online === null) return (<><span className="dot" /><span className="ui-s text-fg-muted">○ {S.dock.checking}</span></>);
  if (!server.online) return (<><span className="dot bad" /><span className="ui-s">{S.dock.offline}</span></>);
  return (<><span className="dot ok" /><span className="ui-s tnum">{S.dock.online(server.players)}</span></>);
}

export function AccountMenu({ state, onClose, onSignOut }: { state: LauncherState; onClose: () => void; onSignOut: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const a = state.account;
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div className="menu" ref={ref} role="menu" aria-label="Account">
      <div className="ui">{a?.eventUsername ?? a?.displayName ?? "Signed in"}</div>
      <div className="ui-s mt-1 flex items-center gap-2 text-fg-muted">
        <span className={`dot ${a?.discord === "VERIFIED" ? "ok" : a?.discord ? "bad" : ""}`} />
        Discord · {a?.discord ? (S.menu.discord[a.discord] ?? a.discord) : "Unknown"}
      </div>
      <hr />
      <button type="button" role="menuitem" className="link row" onClick={() => { void window.nightbeam.open("account"); onClose(); }}>
        {S.menu.manage}
      </button>
      <button type="button" role="menuitem" className="btn btn-destructive ui-s row" onClick={() => { onClose(); onSignOut(); }}>
        {S.menu.signOut}
      </button>
    </div>
  );
}

export function Dock({ state, overHero, onSignOut }: { state: LauncherState; overHero: boolean; onSignOut: () => void }) {
  const api = window.nightbeam;
  const [menu, setMenu] = useState(false);
  const { primary, progress, account } = state;
  const busy = primary.action === "waiting-browser" || primary.action === "launching" || primary.action === "verifying" || primary.action === "downloading";
  const centre = progress.kind !== "idle" ? progressLine(progress) : primary.line;
  const ta = primary.textAction;
  const onText = () => {
    if (!ta) return;
    if (ta.id === "pause") void api.cancel();
    else if (ta.id === "open-again") void api.reopenBrowser();
    else void api.open("details");
  };
  return (
    <footer className={`dock${overHero ? " over-hero" : ""}`}>
      <Tideline state={state} />
      <div className="status">
        <ServerStatus state={state} />
      </div>
      <div className="center">
        <span className="ui-s tnum line" aria-live="polite">{centre}</span>
        {ta ? (
          <button type="button" className="link shrink-0" onClick={onText}>
            {ta.label}
          </button>
        ) : null}
      </div>
      <div className="right">
        {account?.eventUsername ? (
          <button type="button" className="chip" aria-haspopup="menu" aria-expanded={menu} aria-label={S.dock.account} onClick={() => setMenu((v) => !v)}>
            {account.eventUsername}
            <Chevron />
          </button>
        ) : null}
        {primary.action !== "none" ? (
          <button type="button" className="btn btn-primary btn-dock" disabled={!primary.enabled} onClick={() => void api.primaryAction()}>
            {busy ? <span className="spin" aria-hidden="true" /> : null}
            <span>{primary.label}</span>
          </button>
        ) : (
          <span className="btn-dock" aria-hidden="true" />
        )}
      </div>
      {menu ? <AccountMenu state={state} onClose={() => setMenu(false)} onSignOut={onSignOut} /> : null}
    </footer>
  );
}

export interface DialogSpec {
  title: string;
  body: string;
  cancel: string;
  ok: string;
  destructive?: boolean;
  onCancel: () => void;
  onOk: () => void;
}

/** At most two buttons, right-aligned; the safe one is on the left and takes initial focus. */
export function Dialog({ spec }: { spec: DialogSpec }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") spec.onCancel();
      if (e.key === "Tab") {
        const els = ref.current?.querySelectorAll<HTMLElement>("button");
        if (!els || els.length === 0) return;
        const first = els[0]!;
        const lastEl = els[els.length - 1]!;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [spec]);
  return (
    <div className="backdrop" role="presentation">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-body" ref={ref}>
        <h2 id="dlg-title" className="display-m m-0 font-normal">{spec.title}</h2>
        <p id="dlg-body" className="body mt-3 mb-8 text-fg-muted">{spec.body}</p>
        <div className="flex justify-end gap-3">
          <button type="button" className="btn btn-quiet" onClick={spec.onCancel}>{spec.cancel}</button>
          <button type="button" className="btn btn-secondary" onClick={spec.onOk}>{spec.ok}</button>
        </div>
      </div>
    </div>
  );
}

export interface ToastSpec { id: number; text: string; kind: "info" | "ok" | "bad" }

export function Toast({ toast, onClose }: { toast: ToastSpec; onClose: () => void }) {
  useEffect(() => {
    if (toast.kind === "bad") return;
    const id = window.setTimeout(onClose, 5000);
    return () => window.clearTimeout(id);
  }, [toast, onClose]);
  return (
    <div className={`toast ${toast.kind}`} role="status">
      <span className="ui-s flex-1">{toast.text}</span>
      <button type="button" className="link" onClick={onClose}>{S.common.dismiss}</button>
    </div>
  );
}

export function ErrorBanner({ error, children }: { error: NonNullable<LauncherState["error"]>; children?: ReactNode }) {
  const api = window.nightbeam;
  const act = error.action;
  const run = () => {
    if (!act) return;
    switch (act.id) {
      case "resume": void api.primaryAction(); break;
      case "repair": void api.repair(); break;
      case "sign-in": void api.primaryAction(); break;
      case "open-logs": void api.openLogsFolder(); break;
      case "reinstall-java": void api.reinstallJava(); break;
      case "recheck": void api.recheck(); break;
      case "copy-details": void api.copyDiagnostics(); break;
      case "open-folder": void api.openInstanceFolder(); break;
      case "update": void api.primaryAction(); break;
      case "lower-preset": void api.patchSettings({ preset: "performance" }); break;
      case "none": break;
    }
  };
  return (
    <div className="banner" role="alert">
      <span className="ui-s flex-1 selectable">{error.message}</span>
      {act && act.id !== "none" ? (
        <button type="button" className="link" onClick={run}>{act.label}</button>
      ) : null}
      {children}
      <button type="button" className="link text-fg-subtle" onClick={() => void api.dismissError()}>{S.common.dismiss}</button>
    </div>
  );
}
