import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { fetchSession, fetchView, signIn, signOut, submitAsk, type SessionState, type UiViewState } from "./api/client";
import { Landing } from "./components/Landing";

export function Surface(): ReactNode {
  const [session, setSession] = useState<SessionState>({ signedIn: false });
  const [view, setView] = useState<UiViewState | undefined>();
  const [viewErr, setViewErr] = useState<string | null>(null);
  const [ask, setAsk] = useState("");
  const [aboutId, setAboutId] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [status, setStatus] = useState<string | null>(null);

  const load = () => {
    void fetchSession().then(setSession);
    void fetchView("landing").then((v) => { setView(v); setViewErr(null); }).catch((e) => setViewErr(String(e)));
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  async function onAsk(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!ask.trim()) return;
    const ok = await submitAsk(ask.trim(), aboutId ? [aboutId] : []);
    if (ok) { setAsk(""); setAboutId(null); setStatus("Sent."); load(); } else setStatus("Sign in required to send.");
  }
  async function onSignIn(e: FormEvent): Promise<void> {
    e.preventDefault();
    const res = await signIn(keyInput);
    if (res.ok) { setKeyInput(""); setStatus("Signed in."); load(); } else setStatus(res.error ?? "Sign-in failed.");
  }

  return (
    <main className="sf-shell">
      <header className="sf-top">
        <form className="sf-ask" onSubmit={onAsk}>
          <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder={aboutId ? `Ask about ${aboutId.slice(0, 8)}…` : "Ask the substrate…"} />
          <button type="submit">Ask</button>
          {aboutId ? <button type="button" className="sf-btn-sm" onClick={() => setAboutId(null)}>Clear ref</button> : null}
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
      {status ? <p className="sf-status">{status}</p> : null}
      <Landing view={view} viewError={viewErr} signedIn={session.signedIn} onAskAbout={(id) => setAboutId(id)} />
    </main>
  );
}
