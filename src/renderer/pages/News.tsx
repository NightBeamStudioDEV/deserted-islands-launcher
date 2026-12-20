import { useEffect, useState } from "react";
import type { LauncherState } from "../../shared/types";
import { shortDate } from "../lib/format";
import { Markdown } from "../lib/markdown";
import { S } from "../strings";

const READ_KEY = "nb-di2-news-read";

function loadRead(): Set<string> {
  try {
    const raw = window.localStorage.getItem(READ_KEY);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string").slice(-200) : []);
  } catch {
    return new Set();
  }
}
function saveRead(s: Set<string>) {
  try {
    window.localStorage.setItem(READ_KEY, JSON.stringify([...s].slice(-200)));
  } catch {
    /* storage unavailable: unread dots simply reset */
  }
}

export function News({ state }: { state: LauncherState }) {
  const items = state.news;
  const [selected, setSelected] = useState<string | null>(items[0]?.id ?? null);
  const [read, setRead] = useState<Set<string>>(loadRead);
  const current = items.find((n) => n.id === selected) ?? items[0] ?? null;

  useEffect(() => {
    if (!current || read.has(current.id)) return;
    const next = new Set(read).add(current.id);
    setRead(next);
    saveRead(next);
  }, [current, read]);

  const openPath = (p: string) => void window.nightbeam.open("news-post", p);

  return (
    <div className="page flex">
      <div className="flex w-[420px] shrink-0 flex-col overflow-y-auto pt-8 pl-12 pr-6 max-[1160px]:pl-8">
        <h1 className="display-l m-0 mb-4 font-normal">{S.news.title}</h1>
        {state.newsOffline && items.length > 0 ? <div className="ui-s mb-3 text-fg-subtle">{S.news.offline}</div> : null}
        <div className="border-t border-obsidian-700">
          {items.map((n) => {
            const on = current?.id === n.id;
            return (
              <button key={n.id} type="button" className="ledger-row py-3 pl-3" aria-current={on} onClick={() => setSelected(n.id)}>
                {on ? <span className="bar" /> : null}
                <div className="label flex items-center gap-2 text-fg-subtle">
                  <span>{shortDate(n.publishedAt)}</span>
                  <span>{n.kind}</span>
                  {!read.has(n.id) && !on ? <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-label="Unread" /> : null}
                </div>
                <div className="mt-1 text-[15px] leading-6 text-fg">{n.title}</div>
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto bg-obsidian-850 p-12 selectable">
        {current ? (
          <article key={current.id}>
            <div className="label text-fg-subtle">
              {current.kind} · {shortDate(current.publishedAt)}
            </div>
            <h2 className="display-l mt-3 mb-6 font-normal">{current.title}</h2>
            <Markdown source={current.bodyMd} open={openPath} />
            <div className="mt-8">
              <button type="button" className="link" onClick={() => void window.nightbeam.open("site")}>
                {S.news.open}
              </button>
            </div>
          </article>
        ) : (
          <div className="grid h-full place-items-center text-center">
            <div>
              <div className="lede text-fg">{S.news.empty}</div>
              <div className="ui-s mt-2 text-fg-muted">{S.news.emptySub}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
