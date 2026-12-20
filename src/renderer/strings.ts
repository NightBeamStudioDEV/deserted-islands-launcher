// Every user-facing string that the renderer itself owns, keyed by id (art direction 9.7).
// Strings that come from the main process (dock lines, error messages) are already in this register.
export const S = {
  nav: { home: "Home", events: "Events", news: "News", settings: "Settings" },
  season: "Deserted Islands",
  dock: {
    online: (n: number | null) => (n === null ? "Online" : `Online · ${n} playing`),
    offline: "Offline",
    checking: "Checking the server…",
    account: "Account menu",
  },
  menu: {
    discord: { VERIFIED: "Verified", NOT_MEMBER: "Not in the server", MISSING_ROLE: "Missing role", UNAVAILABLE: "Could not be checked", NOT_REGISTERED: "Not registered" } as Record<string, string>,
    manage: "Manage on nightbeam.dev ↗",
    signOut: "Sign out",
  },
  events: {
    title: "Seven days",
    tz: "All times Africa/Tunis",
    tzLocal: "All times in your time",
    showLocal: "Show in my time",
    showTunis: "Show Africa/Tunis",
    empty: "The table is not posted yet.",
    ended: "Ended",
    today: "Today",
    live: "Live",
  },
  news: {
    title: "The ledger",
    empty: "Nothing entered yet.",
    emptySub: "News from the studio will appear here.",
    offline: "Showing saved entries. You are offline.",
    open: "Open on nightbeam.dev ↗",
  },
  settings: {
    title: "Settings",
    sections: ["Account", "Game", "Visuals", "Launcher", "Advanced", "About"] as const,
    applies: "Applies next time you launch.",
    presets: {
      performance: ["Performance", "Fastest. No shaders. For older laptops."],
      balanced: ["Balanced", "Recommended. Better light and sound."],
      cinematic: ["Cinematic", "Shaders on. Needs a dedicated graphics card."],
    } as Record<string, [string, string]>,
  },
  dialogs: {
    signOut: { title: "Sign out?", body: "You will need to sign in again to play. Your game files stay where they are.", cancel: "Stay signed in", ok: "Sign out" },
    repair: { title: "Repair the installation?", body: "This re-downloads any game files that are missing or changed. Your settings and screenshots are kept.", cancel: "Cancel", ok: "Repair" },
    closeDownloading: { title: "Stop the download?", body: "It will pick up where it left off next time.", cancel: "Keep downloading", ok: "Close" },
    closePlaying: { title: "Minecraft is still running", body: "Closing the launcher will not close the game.", cancel: "Minimise to tray", ok: "Close launcher" },
    cinematic: { title: "Switch to Cinematic?", body: "Shaders need a dedicated graphics card. If the game becomes slow, switch back to Balanced here.", cancel: "Cancel", ok: "Switch" },
  },
  common: { copied: "Diagnostics copied.", dismiss: "Close" },
} as const;
