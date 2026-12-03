import { useEffect, useState, type ReactNode } from "react";
import { answerQuestion, resolvePointer, submitVerdict, type ViewEntry } from "../api/client";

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

function EntryBlock({ entry, parentRow, faces, signedIn, onAskAbout }: { entry: ViewEntry; parentRow?: Row; faces: Record<string, string>; signedIn: boolean; onAskAbout?: (id: string) => void }): ReactNode {
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [reply, setReply] = useState<Record<string, string>>({});
  const [graded, setGraded] = useState<Record<string, string>>({});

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
      })
      .catch((e) => { if (live) setErr(String(e)); });
    return () => { live = false; };
  }, [JSON.stringify(entry.pointer), parentRow?.id]);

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
        return (
          <div key={id} className={`sf-row sf-face-${face}`} data-row={id} data-shape={shape} data-solicitation-id={entry.form === "questions" ? id : undefined}>
            <div className="sf-row-head">
              <span className="sf-badge">{shape}</span>
              {typeof r.t === "string" ? <span className="sf-time">{r.t.slice(11, 19)}</span> : null}
              {entry.about && onAskAbout ? <button type="button" className="sf-btn-sm" onClick={() => onAskAbout(id)}>Ask about</button> : null}
            </div>
            <div className="sf-row-text">{rowText(r, entry.words)}</div>
            {entry.form === "questions" && signedIn ? (
              <div className="sf-q-reply">
                <input value={reply[id] ?? ""} onChange={(e) => setReply({ ...reply, [id]: e.target.value })} placeholder="Answer…" />
                <button type="button" onClick={() => { if (reply[id]?.trim()) void answerQuestion(id, reply[id].trim()); }}>Send</button>
              </div>
            ) : null}
            {entry.judge && signedIn ? (
              <div className="sf-judge">
                {graded[id] ? <span className="sf-graded">{graded[id]}</span> : (
                  <>
                    <button type="button" className="sf-btn-ok" onClick={() => void submitVerdict(entry.judge!, r, 1).then((ok) => ok && setGraded({ ...graded, [id]: "Right" }))}>Right</button>
                    <button type="button" className="sf-btn-no" onClick={() => void submitVerdict(entry.judge!, r, 0).then((ok) => ok && setGraded({ ...graded, [id]: "Wrong" }))}>Wrong</button>
                  </>
                )}
              </div>
            ) : null}
            {threads.length > 0 ? (
              <div className="sf-thread">
                {threads.map((t, ti) => <EntryBlock key={ti} entry={t} parentRow={r} faces={faces} signedIn={signedIn} />)}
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

export function Entries({ entries, faces, signedIn, onAskAbout }: { entries: ViewEntry[]; faces: Record<string, string>; signedIn: boolean; onAskAbout?: (id: string) => void }): ReactNode {
  return <>{entries.map((e, i) => <EntryBlock key={`${e.title ?? i}-${i}`} entry={e} faces={faces} signedIn={signedIn} onAskAbout={onAskAbout} />)}</>;
}
