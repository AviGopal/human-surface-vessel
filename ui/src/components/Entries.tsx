import { useEffect, useState, type ReactNode } from "react";
import { resolvePointer, submitVerdict, type BoxContext, type ViewEntry } from "../api/client";
import { formatRowDetails, formatRowSummary } from "../lib/formatRow";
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

function renderDiffBlock(diff: string): ReactNode {
  const lines = diff.split("\n");
  return (
    <pre className="sf-diff">
      {lines.map((line, i) => {
        const cls = line.startsWith("+") && !line.startsWith("+++")
          ? "sf-diff-add"
          : line.startsWith("-") && !line.startsWith("---")
            ? "sf-diff-del"
            : line.startsWith("@@")
              ? "sf-diff-hunk"
              : undefined;
        return cls ? <span key={i} className={cls}>{line}</span> : <span key={i}>{line}{"\n"}</span>;
      })}
    </pre>
  );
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
  const [verdicts, setVerdicts] = useState<Record<string, "approved" | "rejected" | "busy">>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [judgeHint, setJudgeHint] = useState<string | null>(null);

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

  async function onQuickApprove(r: Row, id: string): Promise<void> {
    if (!entry.judge) return;
    if (!signedIn) { setJudgeHint("Sign in (top right) to approve or reject."); return; }
    setJudgeHint(null);
    setVerdicts((v) => ({ ...v, [id]: "busy" }));
    const ok = await submitVerdict(entry.judge, r, 1);
    setVerdicts((v) => ({ ...v, [id]: ok ? "approved" : "busy" }));
    if (!ok) {
      setVerdicts((v) => { const next = { ...v }; delete next[id]; return next; });
      setJudgeHint("Could not submit approval.");
    }
  }

  async function onSubmitReject(r: Row, id: string): Promise<void> {
    if (!entry.judge) return;
    if (!signedIn) { setJudgeHint("Sign in (top right) to approve or reject."); return; }
    setJudgeHint(null);
    const reason = rejectReason.trim();
    setVerdicts((v) => ({ ...v, [id]: "busy" }));
    const ok = await submitVerdict(entry.judge, r, 0, reason || undefined);
    if (ok) {
      setVerdicts((v) => ({ ...v, [id]: "rejected" }));
      setRejectingId(null);
      setRejectReason("");
    } else {
      setVerdicts((v) => { const next = { ...v }; delete next[id]; return next; });
      setJudgeHint("Could not submit rejection.");
    }
  }

  const renderRow = (r: Row, idx: number): ReactNode => {
    const id = String(r.id ?? idx);
    const shape = String(r.shape ?? entry.pointer.shape ?? entry.pointer.type);
    const face = faces[String(r.role ?? "")] ?? "sans";
    const formatted = formatRowSummary(r, entry.words);
    const snippet = formatted.headline.slice(0, 48);
    const choices = Array.isArray(r.choices) ? r.choices.map(String) : undefined;
    const verdict = verdicts[id];
    const okLabel = entry.judge === "land" ? "Approve & land" : "Helpful";
    const noLabel = entry.judge === "land" ? "Reject…" : "Wrong…";
    const landCheckFailed = entry.judge === "land" && (
      r.truncated === true ||
      ((r.typecheck as { ran?: unknown; passed?: unknown } | undefined)?.ran === true && (r.typecheck as { passed?: unknown }).passed === false) ||
      ((r.suite as { ran?: unknown; passed?: unknown } | undefined)?.ran === true && (r.suite as { passed?: unknown }).passed === false) ||
      ((r.check as { ran?: unknown; passed?: unknown } | undefined)?.ran === true && (r.check as { passed?: unknown }).passed === false)
    );

    return (
      <div key={id} className={`sf-row sf-face-${face}`} data-row={id} data-shape={shape} data-solicitation-id={entry.form === "questions" ? id : undefined}>
        <div className="sf-row-head">
          {renderMarks(r, entry.marks)}
          {formatted.pill ? <span className="sf-pill">{formatted.pill}</span> : null}
          {typeof r.t === "string" ? <span className="sf-time">{r.t.slice(11, 19)}</span> : null}
          <div className="sf-actions">
            {entry.form === "questions" && signedIn && onSelectContext ? (
              <button type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "question", id, label: snippet, choices, row: r })}>Reply</button>
            ) : null}
            {entry.about && onSelectContext ? (
              <button type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "about", id, label: snippet, row: r })}>Follow up</button>
            ) : null}
            {entry.judge ? (
              verdict === "approved" ? (
                <span className="sf-verdict-pill sf-verdict-ok">✓ Approved</span>
              ) : verdict === "rejected" ? (
                <span className="sf-verdict-pill sf-verdict-no">✗ Rejected</span>
              ) : (
                <>
                  <button type="button" className="sf-btn-sm sf-btn-ok" disabled={verdict === "busy" || landCheckFailed} title={landCheckFailed ? "Cannot approve: diff is truncated or failed typecheck/suite/check" : undefined} onClick={() => void onQuickApprove(r, id)}>{okLabel}</button>
                  <button type="button" className="sf-btn-sm sf-btn-no" disabled={verdict === "busy"} onClick={() => {
                    if (!signedIn) { setJudgeHint("Sign in (top right) to approve or reject."); return; }
                    setRejectingId(rejectingId === id ? null : id);
                    setRejectReason("");
                  }}>{noLabel}</button>
                </>
              )
            ) : null}
          </div>
        </div>
        <div className="sf-row-text">{formatted.headline}</div>
        {formatted.subline ? <div className="sf-subline">{formatted.subline}</div> : null}
        {formatted.diff ? renderDiffBlock(formatted.diff) : null}
        {rejectingId === id ? (
          <div className="sf-reject-box">
            <input
              className="sf-inline-input"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="What is wrong or needs to change? (optional)"
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void onSubmitReject(r, id); } }}
            />
            <button type="button" className="sf-btn-sm sf-btn-no" onClick={() => void onSubmitReject(r, id)}>Submit rejection</button>
            <button type="button" className="sf-btn-sm" onClick={() => { setRejectingId(null); setRejectReason(""); }}>Cancel</button>
          </div>
        ) : null}
        {choices && choices.length > 0 && signedIn && onSelectContext ? (
          <div className="sf-choices">
            {choices.map((ch) => (
              <button key={ch} type="button" className="sf-btn-sm" onClick={() => onSelectContext({ kind: "question", id, label: snippet, choices, row: r }, ch)}>{ch}</button>
            ))}
          </div>
        ) : null}
        <details className="sf-evidence">
          <summary>Details</summary>
          <pre className="sf-raw">{JSON.stringify(formatRowDetails(r, Boolean(formatted.diff)), null, 2)}</pre>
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
  };

  const isGapSection = entry.pointer.type === "record_read" && entry.pointer.shape === "gap";
  const infraRows = isGapSection ? rows.filter((r) => r.infra === true) : [];
  const mainRows = isGapSection && infraRows.length > 0 ? rows.filter((r) => r.infra !== true) : rows;

  const body = (
    <div className="sf-entry-body">
      {err ? <p className="sf-err">{err}</p> : null}
      {judgeHint ? <p className="sf-empty">{judgeHint}</p> : null}
      {rows.length === 0 && !err ? <p className="sf-empty">{entry.empty ?? "None."}</p> : null}
      {isGapSection && infraRows.length > 0 && mainRows.length === 0 ? (
        <p className="sf-empty">No open code problems.</p>
      ) : null}
      {mainRows.map((r, idx) => renderRow(r, idx))}
      {infraRows.length > 0 ? (
        <details className="sf-subfold">
          <summary>Infrastructure &amp; deployment diagnostics ({infraRows.length})</summary>
          {infraRows.map((r, idx) => renderRow(r, mainRows.length + idx))}
        </details>
      ) : null}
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
