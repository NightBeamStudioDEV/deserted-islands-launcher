import type { ReactNode } from "react";

/**
 * Sanitised Markdown: paragraphs, subheads, bullet lists, **bold**, *italic*, `code`, and links.
 * It builds React elements only (never HTML strings), so nothing in a post can inject markup.
 * Links are rendered as buttons that ask the main process to open a path under nightbeam.dev.
 * Images and raw HTML are not rendered: the renderer makes no network requests.
 */
export type OpenPath = (path: string) => void;

const LINK = /^https:\/\/nightbeam\.dev(\/[A-Za-z0-9/_.\-?=&%]*)?$/;

function inline(text: string, open: OpenPath, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const tok = m[0];
    const k = `${key}-${i++}`;
    if (tok.startsWith("**")) out.push(<strong key={k}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={k}>{tok.slice(1, -1)}</code>);
    else if (tok.startsWith("[")) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      const hit = lm ? LINK.exec(lm[2] ?? "") : null;
      if (lm && hit) {
        const p = hit[1] ?? "/";
        out.push(
          <button key={k} type="button" className="link" onClick={() => open(p)}>
            {lm[1]}
          </button>,
        );
      } else out.push(lm ? (lm[1] ?? tok) : tok);
    } else out.push(<em key={k}>{tok.slice(1, -1)}</em>);
    last = idx + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ source, open }: { source: string; open: OpenPath }) {
  const blocks: ReactNode[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let list: string[] = [];
  let n = 0;
  const flushPara = () => {
    if (para.length) {
      const k = n++;
      blocks.push(<p key={`p${k}`}>{inline(para.join(" "), open, `p${k}`)}</p>);
    }
    para = [];
  };
  const flushList = () => {
    if (list.length) {
      const items = list;
      const k = n++;
      blocks.push(
        <ul key={`u${k}`}>
          {items.map((t, i) => (
            <li key={i}>{inline(t, open, `u${k}-${i}`)}</li>
          ))}
        </ul>,
      );
    }
    list = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (/^#{1,6}\s+/.test(line)) {
      flushPara();
      flushList();
      blocks.push(<h3 key={`h${n++}`}>{line.replace(/^#{1,6}\s+/, "")}</h3>);
    } else if (/^\s*[-*]\s+/.test(line)) {
      flushPara();
      list.push(line.replace(/^\s*[-*]\s+/, ""));
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return <div className="prose body">{blocks}</div>;
}
