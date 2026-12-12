import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  answerQuestion,
  fetchSession,
  fetchView,
  readBoxInput,
  resetView,
  resolvePointer,
  signIn,
  signOut,
  submitAsk,
  submitVerdict,
  undoView,
  type BoxContext,
  type SessionState,
  type UiViewState,
} from "./api/client";
import { Landing } from "./components/Landing";

function contextTitle(ctx: BoxContext): string {
  const prefix = ctx.kind === "question" ? "Question" : ctx.kind === "land" ? "Change" : ctx.kind === "outcome" ? "Outcome" : "Thread";
  return `${prefix} · ${ctx.label}`;
}

export function Surface(): ReactNode {
  const [session, setSession] = useState<SessionState>({ signedIn: false });
  const [view, setView] = useState<UiViewState | undefined>();
  const [viewErr, setViewErr] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [boxText, setBoxText] = useState("");
  const [context, setContext] = useState<BoxContext | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [echo, setEcho] = useState<{ label: string; undoable?: boolean } | null>(null);
  const [walkActive, setWalkActive] = useState<boolean | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const load = () => {
    void fetchSession().then(setSession);
    void fetchView("landing")
      .then((v) => { setView(v); setViewErr(null); setRefreshKey((k) => k + 1); })
      .catch((e) => setViewErr(String(e)));
  };

  useEffect(() => {
    let live = true;
    void resolvePointer({ type: "vesselCapability", shape: "request" })
      .then((res) => {
        if (!live) return;
        const c = (res && typeof res === "object" && "content" in res ? (res as { content?: { vessels?: unknown[]; found?: boolean } }).content : res) as { vessels?: unknown[]; found?: boolean } | null;
        setWalkActive(Boolean(c && (c.found === true || (Array.isArray(c.vessels) && c.vessels.length > 0))));
      })
      .catch(() => { if (live) setWalkActive(null); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    load();
    let es: EventSource | null = null;
    if (typeof EventSource !== "undefined") {
      es = new EventSource("/api/events");
      const onEv = () => load();
      es.addEventListener("view", onEv);
      es.addEventListener("question", onEv);
      es.addEventListener("policy", onEv);
    }
    const interval = view?.intervalMs ?? 30_000;
    const t = setInterval(load, interval);
    return () => {
      clearInterval(t);
      es?.close();
    };
  }, [view?.intervalMs]);

  function onSelectContext(ctx: BoxContext, prefill?: string): void {
    setContext(ctx);
    if (prefill !== undefined) setBoxText(prefill);
    inputRef.current?.focus();
  }

  async function onSubmitBox(e: FormEvent): Promise<void> {
    e.preventDefault();
    const reading = readBoxInput(boxText, context);
    if (reading.kind === "empty") return;
    if (reading.kind === "unfinished") {
      setEcho({ label: reading.echo });
      return;
    }
    let ok = false;
    if (reading.kind === "undo") ok = await undoView("landing");
    else if (reading.kind === "default_view") ok = await resetView("landing");
    else if (reading.kind === "answer") ok = await answerQuestion(reading.questionId, reading.answer);
    else if (reading.kind === "verdict") {
      ok = await submitVerdict(reading.judge, reading.row, reading.r, reading.why);
      if (ok && reading.followup) {
        const refId = String(reading.row.id ?? context?.id ?? "");
        await submitAsk(reading.followup, refId ? [refId] : []);
      }
    }
    else if (reading.kind === "followup") ok = await submitAsk(reading.text, reading.cites);
    else if (reading.kind === "ask") ok = await submitAsk(reading.text, []);

    if (ok) {
      setBoxText("");
      setContext(null);
      setEcho({ label: `Read as: ${reading.echo}`, undoable: reading.kind === "default_view" });
      load();
    } else {
      setEcho({ label: session.signedIn ? "Could not send." : "Sign in to send." });
    }
  }

  async function onSignIn(e: FormEvent): Promise<void> {
    e.preventDefault();
    const res = await signIn(keyInput);
    if (res.ok) { setKeyInput(""); setEcho({ label: "Signed in." }); load(); }
    else setEcho({ label: res.error ?? "Sign-in failed." });
  }

  return (
    <main className="sf-shell">
      <header className="sf-top">
        <form className="sf-ask" onSubmit={onSubmitBox}>
          {context ? (
            <span className="sf-ctx-chip">
              <span>{contextTitle(context)}</span>
              <button type="button" className="sf-chip-x" aria-label="Clear context" onClick={() => setContext(null)}>×</button>
            </span>
          ) : null}
          <input
            ref={inputRef}
            value={boxText}
            onChange={(e) => setBoxText(e.target.value)}
            placeholder={context ? "Reply in context…" : "Ask a question or describe a task…"}
          />
          <button type="submit">Send</button>
        </form>
        <div className="sf-auth">
          {session.signedIn ? (
            <button type="button" className="sf-btn-sm" onClick={() => void signOut().then(load)}>Sign out</button>
          ) : (
            <form onSubmit={onSignIn} className="sf-signin">
              <input type="password" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} placeholder="Key…" />
              <button type="submit">Sign in</button>
            </form>
          )}
        </div>
      </header>
      {walkActive === false ? (
        <div className="sf-banner sf-banner-warn">
          <span>No planner/walk is active on this hub node — only local hub diagnostics appear here. Open your active walk node surface (e.g. http://127.0.0.1:18310) for live threads, planner trace, and pending diffs.</span>
        </div>
      ) : null}
      {view && !view.drawsDefault ? (
        <div className="sf-banner">
          <span>Custom view active ({view.id}).</span>
          <button
            type="button"
            className="sf-btn-sm"
            onClick={() => void resetView("landing").then((ok) => {
              if (ok) { setEcho({ label: "Reset to default view.", undoable: true }); load(); }
              else setEcho({ label: session.signedIn ? "Could not reset view." : "Sign in to reset to default view." });
            })}
          >Reset to default view</button>
        </div>
      ) : null}
      {echo ? (
        <div className="sf-status">
          <span>{echo.label}</span>
          {echo.undoable ? (
            <button type="button" className="sf-btn-sm" onClick={() => void undoView("landing").then((ok) => { if (ok) { setEcho({ label: "Read as: Undo" }); load(); } })}>Undo</button>
          ) : null}
        </div>
      ) : null}
      <Landing view={view} viewError={viewErr} signedIn={session.signedIn} refreshKey={refreshKey} onSelectContext={onSelectContext} />
    </main>
  );
}
