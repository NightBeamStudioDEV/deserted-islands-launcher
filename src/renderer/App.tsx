import { useCallback, useEffect, useMemo, useState } from "react";
import { Dialog, Dock, ErrorBanner, TABS, TitleBar, Toast, type DialogSpec, type TabId, type ToastSpec } from "./components/Chrome";
import { useLauncher } from "./lib/useLauncher";
import { Events } from "./pages/Events";
import { Home } from "./pages/Home";
import { News } from "./pages/News";
import { Settings, type Ask } from "./pages/Settings";
import { S } from "./strings";

export function App() {
  const state = useLauncher();
  const [tab, setTab] = useState<TabId>("home");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [toast, setToast] = useState<ToastSpec | null>(null);
  const api = window.nightbeam;

  const reduce = state?.settings.reduceMotion ?? false;
  useEffect(() => {
    document.documentElement.classList.toggle("reduce-motion", reduce);
  }, [reduce]);

  // Keyboard: Ctrl+1..4 switch pages; the tablist also takes arrow keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key >= "1" && e.key <= "4") setTab(TABS[Number(e.key) - 1]!);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const closeToast = useCallback(() => setToast(null), []);
  const notify = useCallback((text: string, kind: ToastSpec["kind"] = "info") => setToast({ id: Date.now(), text, kind }), []);

  const dialog: DialogSpec | null = useMemo(() => {
    if (!state) return null;
    if (state.closing === "downloading") {
      const d = S.dialogs.closeDownloading;
      return { ...d, onCancel: () => void api.confirmClose("stay"), onOk: () => void api.confirmClose("close") };
    }
    if (state.closing === "playing") {
      const d = S.dialogs.closePlaying;
      return { ...d, onCancel: () => void api.confirmClose("minimize"), onOk: () => void api.confirmClose("close") };
    }
    if (ask === "signOut") {
      const d = S.dialogs.signOut;
      return { ...d, onCancel: () => setAsk(null), onOk: () => { setAsk(null); void api.signOut(); } };
    }
    if (ask === "repair") {
      const d = S.dialogs.repair;
      return { ...d, onCancel: () => setAsk(null), onOk: () => { setAsk(null); void api.repair(); } };
    }
    if (ask === "cinematic") {
      const d = S.dialogs.cinematic;
      return { ...d, onCancel: () => setAsk(null), onOk: () => { setAsk(null); void api.patchSettings({ preset: "cinematic" }); } };
    }
    return null;
  }, [state?.closing, ask, api, state]);

  if (!state) {
    return <div className="h-full bg-obsidian-950" aria-busy="true" />;
  }
  const overHero = tab === "home";
  const lu = state.launcherUpdate;
  const showUpdateBanner = lu.status === "available" || lu.status === "downloading" || lu.status === "ready";
  return (
    <div className="flex h-full flex-col bg-obsidian-950">
      <TitleBar tab={tab} onTab={setTab} overHero={overHero} />
      <main id="page" className="stage" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {state.error ? (
          <ErrorBanner error={state.error} />
        ) : showUpdateBanner ? (
          <div className="banner banner-update" role="status">
            <span className="ui-s flex-1">
              {lu.status === "available"
                ? `Launcher update v${lu.version} is available.`
                : lu.status === "downloading"
                  ? `Downloading launcher update v${lu.version ?? ""} · ${Math.round(lu.percent ?? 0)}%`
                  : (lu.message ?? `Launcher update v${lu.version} is ready to install.`)}
            </span>
            {lu.status === "available" ? (
              <button type="button" className="link" onClick={() => void api.downloadLauncherUpdate()}>Download update</button>
            ) : lu.status === "ready" ? (
              <button type="button" className="link" onClick={() => void api.installLauncherUpdate()}>Restart to update</button>
            ) : null}
          </div>
        ) : null}
        {tab === "home" ? <Home state={state} /> : null}
        {tab === "events" ? <Events state={state} /> : null}
        {tab === "news" ? <News state={state} /> : null}
        {tab === "settings" ? <Settings state={state} ask={setAsk} onCopied={() => notify(S.common.copied, "ok")} /> : null}
      </main>
      <Dock state={state} overHero={overHero} onSignOut={() => setAsk("signOut")} />
      {toast ? <Toast toast={toast} onClose={closeToast} /> : null}
      {dialog ? <Dialog spec={dialog} /> : null}
    </div>
  );
}
