import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LauncherState, PresetId } from "../../shared/types";
import { S } from "../strings";

export type Ask = "signOut" | "repair" | "cinematic";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="mb-10 scroll-mt-6">
      <h2 className="section-h m-0">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children, action, helper }: { label: string; children?: ReactNode; action?: ReactNode; helper?: ReactNode }) {
  return (
    <div className="py-0.5">
      <div className="setrow">
        <div className="k ui">{label}</div>
        <div className="v ui-s text-fg">{children}</div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {helper ? <div className="ui-s helper pb-2 pl-[236px]">{helper}</div> : null}
    </div>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="toggle" onClick={() => onChange(!on)} />;
}

const gb = (mib: number) => (mib % 1024 === 0 ? `${mib / 1024} GB` : `${(mib / 1024).toFixed(1)} GB`);

const DISCORD_DOT: Record<string, "ok" | "bad" | ""> = { VERIFIED: "ok", NOT_MEMBER: "bad", MISSING_ROLE: "bad", UNAVAILABLE: "", NOT_REGISTERED: "bad" };

export function Settings({ state, ask, onCopied }: { state: LauncherState; ask: (a: Ask) => void; onCopied: () => void }) {
  const api = window.nightbeam;
  const { settings, account, recommended, microsoft } = state;
  const [active, setActive] = useState<string>("account");
  const [ram, setRam] = useState(settings.ramMiB);
  const [logs, setLogs] = useState<string | null>(null);
  const ramTimer = useRef<number>(0);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => setRam(settings.ramMiB), [settings.ramMiB]);
  useEffect(() => () => window.clearTimeout(ramTimer.current), []);

  const commitRam = (v: number) => {
    setRam(v);
    window.clearTimeout(ramTimer.current);
    ramTimer.current = window.setTimeout(() => void api.patchSettings({ ramMiB: v }), 180);
  };
  const jump = (id: string) => {
    setActive(id);
    document.getElementById(id)?.scrollIntoView({ block: "start", behavior: settings.reduceMotion ? "auto" : "smooth" });
  };
  const onScroll = () => {
    const root = scroller.current;
    if (!root) return;
    let cur = "account";
    for (const name of S.settings.sections) {
      const el = document.getElementById(name.toLowerCase());
      if (el && el.getBoundingClientRect().top - root.getBoundingClientRect().top < 80) cur = name.toLowerCase();
    }
    setActive(cur);
  };
  const choosePreset = (p: PresetId) => {
    if (p === settings.preset) return;
    if (p === "cinematic") ask("cinematic");
    else void api.patchSettings({ preset: p });
  };

  const discord = account?.discord ?? null;
  const registered = account?.registrationStatus ?? null;
  const lu = state.launcherUpdate;
  const totalGb = Math.round(recommended.totalMemBytes / 1024 ** 3);

  return (
    <div className="page flex">
      <nav className="w-[200px] shrink-0 border-r border-obsidian-700 bg-obsidian-900 px-0 pt-8" aria-label="Settings sections">
        <h1 className="display-l m-0 mb-6 pl-6 font-normal">{S.settings.title}</h1>
        {S.settings.sections.map((name) => {
          const id = name.toLowerCase();
          return (
            <button key={id} type="button" aria-current={active === id} className={`ui relative block w-full py-2 pl-6 text-left ${active === id ? "text-fg" : "text-fg-muted hover:text-fg"}`} onClick={() => jump(id)}>
              {active === id ? <span className="bar" /> : null}
              {name}
            </button>
          );
        })}
      </nav>
      <div ref={scroller} onScroll={onScroll} className="flex-1 overflow-y-auto px-12 pt-8 pb-24 max-[1160px]:px-8">
        <div className="max-w-[720px]">
          <Section id="account" title="Account">
            <Row label="Signed in as" action={state.auth.state === "signed_in" ? <button type="button" className="btn btn-destructive ui-s" onClick={() => ask("signOut")}>Sign out</button> : undefined}>
              {state.auth.state === "signed_in" ? (account?.displayName ?? "NightBeam account") : "Not signed in"}
            </Row>
            <Row label="Event name">{account?.eventUsername ?? "Assigned when you register"}</Row>
            <Row label="Discord" action={account ? <button type="button" className="link" onClick={() => void api.recheck()}>Recheck</button> : undefined}>
              {discord ? (
                <span className="inline-flex items-center gap-2">
                  <span className={`dot ${DISCORD_DOT[discord] ?? ""}`} />
                  {S.menu.discord[discord] ?? discord}
                </span>
              ) : (
                "Sign in to check"
              )}
            </Row>
            <Row label="Registration" action={account && !registered ? <button type="button" className="link" onClick={() => void api.open("register")}>Register on nightbeam.dev ↗</button> : undefined}>
              {registered ? (
                <span className="inline-flex items-center gap-2">
                  <span className="dot ok" />
                  Registered for Season 2
                </span>
              ) : account ? (
                <span className="inline-flex items-center gap-2">
                  <span className="dot bad" />
                  Not registered
                </span>
              ) : (
                "Sign in to check"
              )}
            </Row>
            <div className="py-1">
              <div className="setrow">
                <div className="k ui">Profile</div>
                <div className="v">
                  {(["community", "microsoft"] as const).map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={settings.profileMode === m} className="flex w-full items-center gap-3 py-1.5 text-left" onClick={() => void api.patchSettings({ profileMode: m })}>
                      <span className="radio" data-on={settings.profileMode === m} />
                      <span className="ui w-[170px] shrink-0">{m === "community" ? "NightBeam Community" : "Microsoft account"}</span>
                      <span className="ui-s text-fg-subtle">{m === "community" ? "Your event name is your identity in the world." : "Shows your Minecraft profile name locally."}</span>
                    </button>
                  ))}
                </div>
              </div>
              {settings.profileMode === "microsoft" ? (
                <div className="ui-s pb-2 pl-[236px] text-fg-muted">
                  {microsoft.signedIn ? (
                    <span className="flex items-center gap-4">
                      <span>Signed in as {microsoft.name ?? "Microsoft account"}</span>
                      <button type="button" className="link" onClick={() => void api.microsoftLogout()}>Remove</button>
                    </span>
                  ) : microsoft.deviceCode ? (
                    <span className="selectable block">
                      Open <span className="text-fg">{microsoft.deviceCode.verificationUri}</span> in your browser and enter the code <span className="figure ml-1 text-fg">{microsoft.deviceCode.userCode}</span>
                    </span>
                  ) : microsoft.configured ? (
                    <button type="button" className="btn btn-quiet" disabled={microsoft.busy} onClick={() => void api.microsoftLogin()}>Sign in with Microsoft</button>
                  ) : (
                    <span className="text-fg-subtle">Microsoft sign-in is not set up in this build. The community profile works without it.</span>
                  )}
                </div>
              ) : null}
              <div className="ui-s helper pl-[236px]">Both profiles need your NightBeam sign-in and a verified Discord. The server decides who you are in the world.</div>
            </div>
          </Section>

          <Section id="game" title="Game">
            <Row label="Memory" helper={`Recommended: ${gb(recommended.ramMiB)} of your ${totalGb} GB. ${S.settings.applies}`}>
              <span className="flex items-center gap-4">
                <input
                  type="range"
                  className="slider"
                  aria-label="Memory"
                  min={2048}
                  max={16384}
                  step={512}
                  value={ram}
                  style={{ ["--fill" as string]: `${((ram - 2048) / (16384 - 2048)) * 100}%` }}
                  onChange={(e) => commitRam(Number(e.currentTarget.value))}
                />
                <span className="tnum w-14 text-fg">{gb(ram)}</span>
              </span>
            </Row>
            <Row label="Java" action={<button type="button" className="link" onClick={() => void api.reinstallJava()}>Reinstall</button>}>
              {state.java.installed ? "Temurin 21 (managed)" : "Temurin 21 downloads on first play"}
            </Row>
            <Row label="Game folder" action={<button type="button" className="link" onClick={() => void api.openInstanceFolder()}>Open</button>}>
              <span className="block truncate text-fg-muted" title={state.paths.instanceDir}>{state.paths.instanceDir}</span>
            </Row>
            <Row label="Close launcher while playing" helper="Off keeps the launcher in the tray while you play.">
              <Toggle label="Close launcher while playing" on={settings.closeLauncherWhilePlaying} onChange={(v) => void api.patchSettings({ closeLauncherWhilePlaying: v })} />
            </Row>
          </Section>

          <Section id="visuals" title="Visuals">
            <div role="radiogroup" aria-label="Graphics preset">
              {(["performance", "balanced", "cinematic"] as const).map((p) => (
                <button key={p} type="button" role="radio" aria-checked={settings.preset === p} className="flex min-h-11 w-full items-center gap-3 py-1 text-left" onClick={() => choosePreset(p)}>
                  <span className="radio" data-on={settings.preset === p} />
                  <span className="ui w-[120px] shrink-0">{S.settings.presets[p]![0]}</span>
                  <span className="ui-s text-fg-muted">{S.settings.presets[p]![1]}</span>
                  {recommended.preset === p ? <span className="label ml-auto text-fg-subtle">Suggested</span> : null}
                </button>
              ))}
            </div>
            <div className="ui-s helper pb-2">{S.settings.applies}</div>
            <Row label="Fullscreen on launch">
              <Toggle label="Fullscreen on launch" on={settings.fullscreen} onChange={(v) => void api.patchSettings({ fullscreen: v })} />
            </Row>
          </Section>

          <Section id="launcher" title="Launcher">
            <Row label="Update channel" helper={settings.channel === "beta" ? "Beta builds arrive first and may be rough." : undefined}>
              <span role="radiogroup" aria-label="Update channel" className="flex gap-6">
                {(["stable", "beta"] as const).map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={settings.channel === c} className="flex items-center gap-2" onClick={() => void api.patchSettings({ channel: c })}>
                    <span className="radio" data-on={settings.channel === c} />
                    <span className="ui capitalize">{c}</span>
                  </button>
                ))}
              </span>
            </Row>
            <Row
              label="Launcher updates"
              action={
                lu.status === "available" ? (
                  <button type="button" className="link" onClick={() => void api.downloadLauncherUpdate()}>Download {lu.version}</button>
                ) : lu.status === "ready" ? (
                  <button type="button" className="link" onClick={() => void api.installLauncherUpdate()}>Restart to update</button>
                ) : (
                  <button type="button" className="link" disabled={lu.status === "checking" || lu.status === "downloading"} onClick={() => void api.checkLauncherUpdate()}>Check for updates</button>
                )
              }
            >
              {lu.status === "checking" ? "Checking…" : lu.status === "available" ? `Version ${lu.version} is available.` : lu.status === "downloading" ? `Downloading ${lu.version ?? ""} · ${Math.round(lu.percent ?? 0)}%` : lu.status === "ready" ? `Version ${lu.version} is ready to install.` : (lu.message ?? `Version ${state.appVersion}`)}
            </Row>
            <Row label="Reduce motion" helper="The sea stops moving. Follows your system setting by default.">
              <Toggle label="Reduce motion" on={settings.reduceMotion} onChange={(v) => void api.patchSettings({ reduceMotion: v })} />
            </Row>
          </Section>

          <Section id="advanced" title="Advanced">
            <Row label="Repair installation" action={<button type="button" className="btn btn-destructive ui-s" onClick={() => ask("repair")}>Repair</button>}>
              Re-downloads missing or changed game files.
            </Row>
            <Row label="Logs" action={<button type="button" className="link" onClick={() => void api.openLogsFolder()}>Open folder</button>}>
              <button type="button" className="link" onClick={() => (logs === null ? void api.getLogs().then(setLogs) : setLogs(null))}>
                {logs === null ? "Show recent log" : "Hide log"}
              </button>
            </Row>
            {logs !== null ? (
              <div className="selectable mb-3 max-h-64 overflow-auto rounded-md border border-obsidian-700 bg-obsidian-850 p-3">
                <pre className="pre m-0">{logs || "The log is empty."}</pre>
              </div>
            ) : null}
            <Row label="Diagnostics" helper="Tokens and codes are removed before anything is shown or copied.">
              <button type="button" className="btn btn-quiet" onClick={() => void api.copyDiagnostics().then(onCopied)}>Copy diagnostic summary</button>
            </Row>
          </Section>

          <Section id="about" title="About">
            <Row label="Launcher"><span className="label">{state.appVersion}</span></Row>
            <Row label="Modpack"><span className="label">{state.modpack.installed ?? "Not installed"}</span></Row>
            <Row label="Minecraft"><span className="label">{state.minecraft.version}</span></Row>
            <Row label="Build" helper={state.releaseKeysPinned ? undefined : "No release signing key is pinned in this build, so it will not install modpack or launcher updates."}>
              {state.authenticodeSigned ? "Signed build" : "Unsigned build (not for public release)"}
            </Row>
            <Row label="Privacy" action={<button type="button" className="link" onClick={() => void api.open("privacy")}>Open ↗</button>}>
              How your data is handled.
            </Row>
            <Row label="Website" action={<button type="button" className="link" onClick={() => void api.open("site")}>nightbeam.dev ↗</button>}>
              Season 2 on the web.
            </Row>
            <Row label="Open source">
              Built with the X Minecraft Launcher libraries (MIT), Instrument Serif, Instrument Sans and Monocraft (SIL OFL), and Eclipse Temurin.
            </Row>
          </Section>
        </div>
      </div>
    </div>
  );
}
