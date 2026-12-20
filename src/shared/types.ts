export type PresetId = "performance" | "balanced" | "cinematic";
export type ChannelId = "stable" | "beta";
export type AuthStateId = "signed_out" | "waiting_browser" | "signing_in" | "signed_in" | "expired";

export type PrimaryActionId =
  | "sign-in"
  | "waiting-browser"
  | "link-discord"
  | "join-discord"
  | "register"
  | "install"
  | "update"
  | "downloading"
  | "verifying"
  | "play"
  | "launching"
  | "playing"
  | "restart-to-update"
  | "none";

export type EventState = "ended" | "today" | "live" | "future";
export interface EventRow {
  day: number;
  title: string;
  startsAt: string | null; // ISO instant
  state: EventState;
  /** null for future days: the launcher never spoils the season. */
  subtitle: string | null;
  description: string | null;
}

export type NewsKind = "ENTERED" | "OWED" | "PAID" | "CARRIED FORWARD";
export interface NewsEntry {
  id: string;
  kind: NewsKind;
  title: string;
  bodyMd: string;
  publishedAt: string;
}

export interface HomeView {
  phase: "preseason" | "active" | "ended" | "unknown";
  day: number | null;
  totalDays: 7;
  eyebrow: string;
  title: string;
  subtitle: string;
  caption: string;
  countdownTarget: string | null; // ISO instant
  live: boolean;
  /** 0 (start of Day 1) .. 1 (Day 7 event start): vertical position of The Line. */
  progress: number;
  lineLabel: string;
  lightsLit: number;
}

export interface AccountView {
  displayName: string | null;
  eventUsername: string | null;
  eventUuid: string | null;
  registrationStatus: string | null;
  role: string | null;
  discord: "VERIFIED" | "NOT_MEMBER" | "MISSING_ROLE" | "UNAVAILABLE" | "NOT_REGISTERED" | null;
}

export interface ServerView {
  online: boolean | null;
  players: number | null;
  serverAddress: string;
  serverId: string;
  seasonStatus: string | null;
  joinOpen: boolean | null;
  seasonName: string | null;
  startsAt: string | null;
}

export interface ProgressView {
  kind: "idle" | "java" | "minecraft" | "modpack" | "verify" | "launch" | "launcher";
  label: string;
  received: number;
  total: number;
  speedBps: number | null;
  indeterminate: boolean;
}

export interface ErrorView {
  id: string;
  message: string;
  action: { id: "resume" | "repair" | "sign-in" | "open-logs" | "reinstall-java" | "recheck" | "copy-details" | "open-folder" | "update" | "lower-preset" | "none"; label: string } | null;
}

export interface SettingsView {
  ramMiB: number;
  preset: PresetId;
  channel: ChannelId;
  profileMode: "community" | "microsoft";
  reduceMotion: boolean;
  closeLauncherWhilePlaying: boolean;
  fullscreen: boolean;
}

export interface LauncherState {
  appVersion: string;
  platform: string;
  releaseKeysPinned: boolean;
  authenticodeSigned: boolean;
  auth: { state: AuthStateId; persistent: boolean };
  account: AccountView | null;
  server: ServerView;
  home: HomeView;
  events: EventRow[];
  news: NewsEntry[];
  newsOffline: boolean;
  modpack: { installed: string | null; available: string | null; status: "unknown" | "not-installed" | "up-to-date" | "update-available" | "offline" | "expired" | "rejected"; sizeBytes: number | null };
  minecraft: { installed: boolean; version: string };
  java: { installed: boolean; managed: boolean };
  progress: ProgressView;
  primary: { action: PrimaryActionId; label: string; enabled: boolean; line: string; textAction: { id: "pause" | "open-again" | "details"; label: string } | null };
  game: { running: boolean; ready: boolean };
  launcherUpdate: { status: "idle" | "checking" | "available" | "downloading" | "ready" | "error" | "unsigned-blocked"; version: string | null; percent: number | null; message: string | null };
  error: ErrorView | null;
  settings: SettingsView;
  recommended: { ramMiB: number; preset: PresetId; totalMemBytes: number; cpuCores: number };
  microsoft: { configured: boolean; signedIn: boolean; name: string | null; deviceCode: { userCode: string; verificationUri: string } | null; busy: boolean };
  paths: { instanceDir: string; logsDir: string };
  offline: boolean;
  deferredUpdate: boolean;
  closing: "none" | "downloading" | "playing";
}

export type OpenTarget = "discord" | "site" | "account" | "register" | "link-discord" | "privacy" | "news-post" | "details";

/** The ONLY surface exposed to the renderer (via contextBridge). Nothing here ever carries a token. */
export interface LauncherApi {
  getState(): Promise<LauncherState>;
  onState(cb: (s: LauncherState) => void): () => void;
  primaryAction(): Promise<void>;
  cancel(): Promise<void>;
  reopenBrowser(): Promise<void>;
  signOut(): Promise<void>;
  open(target: OpenTarget, path?: string): Promise<void>;
  patchSettings(p: Partial<SettingsView>): Promise<SettingsView>;
  openInstanceFolder(): Promise<void>;
  openLogsFolder(): Promise<void>;
  getLogs(): Promise<string>;
  copyDiagnostics(): Promise<void>;
  repair(): Promise<void>;
  reinstallJava(): Promise<void>;
  recheck(): Promise<void>;
  dismissError(): Promise<void>;
  checkLauncherUpdate(): Promise<void>;
  downloadLauncherUpdate(): Promise<void>;
  installLauncherUpdate(): Promise<void>;
  microsoftLogin(): Promise<void>;
  microsoftLogout(): Promise<void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  confirmClose(choice: "stay" | "minimize" | "close"): Promise<void>;
}

declare global {
  interface Window {
    nightbeam: LauncherApi;
  }
}
