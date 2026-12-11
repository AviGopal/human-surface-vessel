import { useEffect, useState, type ReactNode } from "react";
import { createPageFrame, resolvePointer, type A2uiComponent, type BoxContext, type MarkBinding, type PathBinding } from "../api/client";

type Row = Record<string, unknown>;

export function resolveJsonPointer(doc: unknown, path: string): unknown {
  if (!path.startsWith("/")) return undefined;
  const parts = path.slice(1).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = doc;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  return cur;
}

function readTextValue(spec: string | PathBinding | undefined, data: unknown): string {
  if (spec === undefined) return "";
  if (typeof spec === "string") return spec;
  const v = resolveJsonPointer(data, spec.path);
  if (v === undefined || v === null) return "";
  return typeof v === "string" ? v : JSON.stringify(v);
}

export function renderMarks(row: Row, marks?: MarkBinding[]): ReactNode {
  if (!marks || marks.length === 0) return null;
  const items: Array<{ key: string; state: string; label: string }> = [];
  for (const m of marks) {
    const raw = row[m.field];
    if (raw !== undefined && raw !== null && raw !== "") {
      const key = String(raw);
      const mapped = m.states[key];
      if (mapped) items.push({ key: m.field, state: key.toLowerCase(), label: m.label ? `${m.label}: ${mapped}` : mapped });
    } else if (m.absent) {
      items.push({ key: m.field, state: m.absent.state.toLowerCase(), label: m.absent.label });
    }
  }
  if (items.length === 0) return null;
  return (
    <span className="sf-marks">
      {items.map((it) => (
        <span key={`${it.key}-${it.state}`} className={`sf-mark sf-mark-${it.state}`}>
          <span className="sf-dot" aria-hidden="true" />
          {it.label}
        </span>
      ))}
    </span>
  );
}

function rowSnippet(row: Row, words?: string[]): string {
  const keys = words && words.length > 0 ? words : ["what", "text", "summary", "claim", "prompt", "shape_name", "signature", "id"];
  const parts = keys.map((k) => row[k]).filter((v) => v !== undefined && v !== null && v !== "").map((v) => (typeof v === "string" ? v : JSON.stringify(v)));
  return parts.length > 0 ? parts.join(" · ") : JSON.stringify(row).slice(0, 200);
}

function PageFrameView({ source }: { source: string }): ReactNode {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (source.trim()) void createPageFrame(source).then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
  }, [source]);
  if (!url) return null;
  return <iframe className="sf-frame" src={url} sandbox="" title="Sandboxed view" />;
}

function safeHref(raw: string): string | null {
  try {
    const u = new URL(raw, window.location.origin);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

export function A2uiRenderer({
  components,
  reads,
  faces,
  signedIn,
  refreshKey,
  onSelectContext,
}: {
  components: A2uiComponent[];
  reads: Record<string, Record<string, unknown> & { type: string }>;
  faces: Record<string, string>;
  signedIn: boolean;
  refreshKey: number;
  onSelectContext: (ctx: BoxContext, prefill?: string) => void;
}): ReactNode {
  const [readData, setReadData] = useState<Record<string, Row[]>>({});

  useEffect(() => {
    let live = true;
    const entries = Object.entries(reads);
    Promise.all(
      entries.map(async ([k, ptr]) => {
        try {
          const res = await resolvePointer(ptr);
          const raw = Array.isArray(res) ? res : (res as Row | null)?.content ?? (res as Row | null)?.questions ?? [];
          return [k, Array.isArray(raw) ? (raw as Row[]) : []] as const;
        } catch {
          return [k, []] as const;
        }
      }),
    ).then((pairs) => {
      if (live) setReadData(Object.fromEntries(pairs));
    });
    return () => { live = false; };
  }, [JSON.stringify(reads), refreshKey]);

  const byId = new Map(components.map((c) => [c.id, c]));
  const model = { reads: readData };

  const draw = (id: string, ctxData: unknown, keySuffix = ""): ReactNode => {
    const c = byId.get(id);
    if (!c) return null;
    const key = `${id}${keySuffix}`;

    switch (c.component) {
      case "Stack":
        return <div key={key} className={`sf-stack sf-gap-${c.gap ?? "md"}`}>{(c.children ?? []).map((ch) => draw(ch, ctxData, keySuffix))}</div>;
      case "Row":
        return <div key={key} className={`sf-row-flex sf-gap-${c.gap ?? "sm"}`}>{(c.children ?? []).map((ch) => draw(ch, ctxData, keySuffix))}</div>;
      case "Card": {
        if (c.hideWhenEmpty && c.data) {
          const arr = resolveJsonPointer(ctxData, c.data.path);
          if (Array.isArray(arr) && arr.length === 0) return null;
        }
        return <section key={key} className="sf-entry">{(c.children ?? []).map((ch) => draw(ch, ctxData, keySuffix))}</section>;
      }
      case "Heading": {
        const label = readTextValue(c.text, ctxData);
        const countArr = c.count ? resolveJsonPointer(ctxData, c.count.path) : undefined;
        const count = Array.isArray(countArr) ? countArr.length : undefined;
        const inner = <>{label}{count !== undefined ? <span className="sf-count">{count}</span> : null}</>;
        if (c.level === 1) return <h1 key={key} className="sf-title">{inner}</h1>;
        if (c.level === 3) return <h3 key={key} className="sf-title">{inner}</h3>;
        return <h2 key={key} className="sf-title">{inner}</h2>;
      }
      case "Mark": {
        if (!c.mark || !ctxData || typeof ctxData !== "object") return null;
        return <span key={key}>{renderMarks(ctxData as Row, [c.mark])}</span>;
      }
      case "Fold": {
        const summary = readTextValue(c.summary, ctxData) || "Details";
        const countArr = c.count ? resolveJsonPointer(ctxData, c.count.path) : undefined;
        const count = Array.isArray(countArr) ? countArr.length : undefined;
        return (
          <details key={key} className="sf-entry sf-folded" open={c.open === true}>
            <summary><span className="sf-title">{summary}</span>{count !== undefined ? <span className="sf-count">{count}</span> : null}</summary>
            {(c.children ?? []).map((ch) => draw(ch, ctxData, keySuffix))}
          </details>
        );
      }
      case "Link": {
        const rawHref = readTextValue(c.href, ctxData);
        const href = safeHref(rawHref);
        const label = readTextValue(c.text, ctxData) || rawHref;
        return href ? <a key={key} className="sf-link" href={href} target="_blank" rel="noreferrer">{label}</a> : <span key={key}>{label}</span>;
      }
      case "PageFrame": {
        const src = c.frameSource ? readTextValue(c.frameSource, ctxData) : "";
        return src ? <PageFrameView key={key} source={src} /> : null;
      }
      case "List": {
        const raw = c.data ? resolveJsonPointer(ctxData, c.data.path) : [];
        let list = Array.isArray(raw) ? (raw as Row[]) : [];
        if (c.show && list.length > c.show) list = list.slice(-c.show);
        if (c.newest) list = [...list].reverse();
        if (list.length === 0) return c.hideWhenEmpty ? null : <p key={key} className="sf-empty">{c.empty ?? "None."}</p>;
        return (
          <div key={key} className="sf-entry-body">
            {list.map((row, idx) => {
              const rowId = String(row.id ?? idx);
              const shape = String(row.shape ?? "");
              const face = faces[String(row.role ?? "")] ?? "sans";
              const itemComp = c.item ? byId.get(c.item) : undefined;
              return (
                <div key={rowId} className={`sf-row sf-face-${face}`} data-row={rowId} data-shape={shape || undefined} data-solicitation-id={itemComp?.question ? rowId : undefined}>
                  {c.item ? draw(c.item, { ...model, ...row }, `-${rowId}`) : <div className="sf-row-text">{rowSnippet(row)}</div>}
                </div>
              );
            })}
          </div>
        );
      }
      case "Text": {
        const row = (ctxData && typeof ctxData === "object" ? ctxData : {}) as Row;
        const text = c.text !== undefined ? readTextValue(c.text, ctxData) : rowSnippet(row, c.words);
        const rowId = String(row.id ?? "");
        const snippet = text.slice(0, 48);
        return (
          <div key={key} className="sf-text-block">
            <div className="sf-row-head">
              {renderMarks(row, c.marks)}
              {typeof row.t === "string" ? <span className="sf-time">{row.t.slice(11, 19)}</span> : null}
              <div className="sf-actions">
                {c.question && signedIn && rowId ? (
                  <button type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "question", id: rowId, label: snippet, choices: Array.isArray(row.choices) ? row.choices.map(String) : undefined })}>Reply</button>
                ) : null}
                {c.about && rowId ? (
                  <button type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "about", id: rowId, label: snippet, row })}>Follow up</button>
                ) : null}
                {c.judge && signedIn && rowId ? (
                  <>
                    <button type="button" className="sf-btn-sm sf-btn-ok" onClick={() => onSelectContext({ kind: c.judge!, id: rowId, label: snippet, judge: c.judge, row }, "Right")}>Right</button>
                    <button type="button" className="sf-btn-sm sf-btn-no" onClick={() => onSelectContext({ kind: c.judge!, id: rowId, label: snippet, judge: c.judge, row }, "Wrong")}>Wrong</button>
                  </>
                ) : null}
              </div>
            </div>
            <div className="sf-row-text">{text}</div>
          </div>
        );
      }
    }
  };

  const root = byId.get("root") ?? components[0];
  return root ? <>{draw(root.id, model)}</> : null;
}
