import { useEffect, useState } from "react";
import type { LauncherState } from "../../shared/types";

/** The renderer's single source of truth: the main process pushes snapshots, the renderer only displays them. */
export function useLauncher(): LauncherState | null {
  const [state, setState] = useState<LauncherState | null>(null);
  useEffect(() => {
    let alive = true;
    void window.nightbeam.getState().then((s) => alive && setState(s));
    const off = window.nightbeam.onState((s) => alive && setState(s));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return state;
}
