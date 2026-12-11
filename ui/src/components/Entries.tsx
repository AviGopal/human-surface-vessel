import { useEffect, useState, type ReactNode } from "react";
import { resolvePointer, type BoxContext, type ViewEntry } from "../api/client";
import { renderMarks } from "./Primitives";

type Row = Record<string, unknown>;

function bindPointer(ptr: Record<string, unknown>, row?: Row): Record<string, unknown> {
  if (!row) return ptr;
  const sub = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v === "$row") return String(row.id ?? "");
      if (v.startsWith("$row.")) return row[v.slice(5)] ?? "";
      return v;
    }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, val]) => [k, sub(val)]));
    }
    return v;
  };
  return sub(ptr) as Record<string, unknown>;
}

function rowText(row: Row, words?: string[]): string {
  const keys = words && words.length > 0 ? words : ["what", "text", "summary", "claim", "signature", "shape_name", "prompt", "r"];
  const parts = keys.map((k) => row[k]).filter((v) => v !== undefined && v !== null && v !== "").map((v) => typeof v === "string" ? v : JSON.stringify(v));
  return parts.length > 0 ? parts.join(" · ") : JSON.stringify(row).slice(0, 240);
}

function EntryBlock({
  entry,
  parentRow,
  faces,
  signedIn,
  refreshKey,
  onSelectContext,
}: {
  entry: ViewEntry;
  parentRow?: Row;
  faces: Record<string, string>;
  signedIn: boolean;
  refreshKey: number;
  onSelectContext?: (ctx: BoxContext, prefill?: string) => void;
}): ReactNode {
  const [rows, setRows] = useState<Row[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const ptr = bindPointer(entry.pointer, parentRow);
    resolvePointer(ptr)
      .then((res) => {
        if (!live) return;
        const raw = Array.isArray(res) ? res : entry.field && res && typeof res === "object" ? (res as Row)[entry.field] : (res as Row | null)?.content ?? (res as Row | null)?.questions ?? [];
        let list = Array.isArray(raw) ? (raw as Row[]) : [];
        if (entry.show && list.length > entry.show) list = list.slice(-entry.show);
        if (entry.newest) list = [...list].reverse();
        setRows(list);
        setLoaded(true);
        setErr(null);
      })
      .catch((e) => { if (live) { setErr(String(e)); setLoaded(true); } });
    return () => { live = false; };
  }, [JSON.stringify(entry.pointer), parentRow?.id, refreshKey]);

  if (entry.hideWhenEmpty && loaded && rows.length === 0 && !err) return null;

  const title = entry.title ?? (entry.pointer.type === "record_read" ? String(entry.pointer.shape ?? "records") : entry.pointer.type);
  const threads = entry.thread ? (Array.isArray(entry.thread) ? entry.thread : [entry.thread]) : [];

  const body = (
    <div className="sf-entry-body">
      {err ? <p className="sf-err">{err}</p> : null}
      {rows.length === 0 && !err ? <p className="sf-empty">{entry.empty ?? "None."}</p> : null}
      {rows.map((r, idx) => {
        const id = String(r.id ?? idx);
        const shape = String(r.shape ?? entry.pointer.shape ?? entry.pointer.type);
        const face = faces[String(r.role ?? "")] ?? "sans";
        const text = rowText(r, entry.words);
        const snippet = text.slice(0, 48);
        const choices = Array.isArray(r.choices) ? r.choices.map(String) : undefined;
        return (
          <div key={id} className={`sf-row sf-face-${face}`} data-row={id} data-shape={shape} data-solicitation-id={entry.form === "questions" ? id : undefined}>
            <div className="sf-row-head">
              {renderMarks(r, entry.marks)}
              {typeof r.t === "string" ? <span className="sf-time">{r.t.slice(11, 19)}</span> : null}
              <div className="sf-actions">
                {entry.form === "questions" && signedIn && onSelectContext ? (
                  <button type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "question", id, label: snippet, choices, row: r })}>Reply</button>
                ) : null}
                {entry.about && onSelectContext ? (
                  <button type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "about", id, label: snippet, row: r })}>Follow up</button>
                ) : null}
                {entry.judge && signedIn && onSelectContext ? (
                  <>
                    <button type="button" className="sf-btn-sm sf-btn-ok" onClick={() => onSelectContext({ kind: entry.judge!, id, label: snippet, judge: entry.judge, row: r }, "Right")}>Right</button>
                    <button type="button" className="sf-btn-sm sf-btn-no" onClick={() => onSelectContext({ kind: entry.judge!, id, label: snippet, judge: entry.judge, row: r }, "Wrong")}>Wrong</button>
                  </>
                ) : null}
              </div>
            </div>
            <div className="sf-row-text">{text}</div>
            {choices && choices.length > 0 && signedIn && onSelectContext ? (
              <div className="sf-choices">
                {choices.map((ch) => (
                  <button key={ch} type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "question", id, label: snippet, choices, row: r }, ch)}>{ch}</button>
                ))}
              </div>
            ) : null}
            <details className="sf-evidence">
              <summary>Details</summary>
              <pre className="sf-raw">{JSON.stringify({ id: r.id, writer: r.writer, seq: r.seq, t: r.t }, null, 2)}</pre>
            </details>
            {threads.length > 0 ? (
              <div className="sf-thread">
                {threads.map((t, ti) => (
                  <EntryBlock key={ti} entry={t} parentRow={r} faces={faces} signedIn={signedIn} refreshKey={refreshKey} onSelectContext={onSelectContext} />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );

  if (entry.folded) {
    return (
      <details className="sf-entry sf-folded">
        <summary><span className="sf-title">{title}</span> <span className="sf-count">{rows.length}</span></summary>
        {body}
      </details>
    );
  }
  return (
    <section className="sf-entry">
      <h2 className="sf-title">{title} <span className="sf-count">{rows.length}</span></h2>
      {body}
    </section>
  );
}

export function Entries({
  entries,
  faces,
  signedIn,
  refreshKey,
  onSelectContext,
}: {
  entries: ViewEntry[];
  faces: Record<string, string>;
  signedIn: boolean;
  refreshKey: number;
  onSelectContext?: (ctx: BoxContext, prefill?: string) => void;
}): ReactNode {
  return (
    <>
      {entries.map((e, i) => (
        <EntryBlock key={`${e.title ?? i}-${i}`} entry={e} faces={faces} signedIn={signedIn} refreshKey={refreshKey} onSelectContext={onSelectContext} />
      ))}
    </>
  );
}
