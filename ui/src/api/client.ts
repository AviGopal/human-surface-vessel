export interface SessionState { signedIn: boolean; keySignInAvailable?: boolean; name?: string; role?: string }
export interface ViewEntry {
  pointer: Record<string, unknown> & { type: string };
  form: "fields" | "rows" | "questions";
  title?: string;
  field?: string;
  show?: number;
  judge?: "outcome" | "land";
  empty?: string;
  note?: string;
  words?: string[];
  thread?: ViewEntry | ViewEntry[];
  newest?: boolean;
  folded?: boolean;
  strip?: { hours: number };
  about?: boolean;
}
export interface UiViewState {
  id: string;
  region: string;
  revision: number;
  above?: ViewEntry[];
  entries: ViewEntry[];
  faces: Record<string, string>;
  notDrawn: { id: string; refusal: string; detail: string } | null;
  writtenBy: string | null;
  isDefault: boolean;
  drawsDefault: boolean;
  intervalMs: number;
}

export async function fetchSession(): Promise<SessionState> {
  const r = await fetch("/api/session");
  return r.ok ? r.json() : { signedIn: false };
}
export async function signIn(key: string): Promise<{ ok: boolean; error?: string }> {
  const r = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
  if (r.ok) return { ok: true };
  const b = (await r.json().catch(() => ({}))) as { error?: string };
  return { ok: false, error: b.error ?? `HTTP ${r.status}` };
}
export async function signOut(): Promise<void> { await fetch("/api/session", { method: "DELETE" }); }
export async function fetchView(region = "landing"): Promise<UiViewState> {
  const r = await fetch(`/api/views/${region}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
export async function resolvePointer(pointer: Record<string, unknown>): Promise<unknown> {
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer }) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
export async function writeShown(row: Record<string, unknown>): Promise<boolean> {
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "record_write", row } }) });
  return r.ok;
}
export async function submitAsk(what: string, cites: string[] = []): Promise<boolean> {
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "record_write", row: { shape: "world_changed", what, input_refs: cites } } }) });
  return r.ok;
}
export async function submitVerdict(kind: "outcome" | "land", row: Record<string, unknown>, rVal: 0 | 1): Promise<boolean> {
  const out = kind === "land"
    ? { shape: "land_verdict", repo: row.repo, tree: row.tree, r: rVal, why: rVal === 1 ? "Approved on surface" : "Rejected on surface", input_refs: [String(row.id)] }
    : { shape: "outcome", event_ref: String(row.id), r: rVal, evidence_refs: [String(row.id)], input_refs: [String(row.id)] };
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "record_write", row: out } }) });
  return r.ok;
}
export async function answerQuestion(questionId: string, answer: string): Promise<boolean> {
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "human_input", question_id: questionId, answer } }) });
  return r.ok;
}
