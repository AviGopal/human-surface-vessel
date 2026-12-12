export interface SessionState { signedIn: boolean; keySignInAvailable?: boolean; name?: string; role?: string }

export interface MarkBinding {
  field: string;
  states: Record<string, string>;
  label?: string;
  absent?: { state: string; label: string };
}

export interface PathBinding { path: string }

export interface A2uiComponent {
  id: string;
  component: "Stack" | "Row" | "Card" | "Heading" | "Text" | "Mark" | "Fold" | "List" | "Link" | "PageFrame";
  children?: string[];
  text?: string | PathBinding;
  words?: string[];
  level?: 1 | 2 | 3;
  gap?: "sm" | "md" | "lg";
  open?: boolean;
  summary?: string | PathBinding;
  count?: PathBinding;
  data?: PathBinding;
  item?: string;
  empty?: string;
  hideWhenEmpty?: boolean;
  show?: number;
  newest?: boolean;
  judge?: "outcome" | "land";
  about?: boolean;
  question?: boolean;
  mark?: MarkBinding;
  marks?: MarkBinding[];
  pointer?: Record<string, unknown> & { type: string };
  href?: string | PathBinding;
  frameSource?: PathBinding;
}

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
  marks?: MarkBinding[];
  thread?: ViewEntry | ViewEntry[];
  newest?: boolean;
  folded?: boolean;
  hideWhenEmpty?: boolean;
  strip?: { hours: number };
  about?: boolean;
}

export interface UiViewState {
  id: string;
  region: string;
  revision: number;
  catalogId?: string;
  reads?: Record<string, Record<string, unknown> & { type: string }>;
  components?: A2uiComponent[];
  isComponentView?: boolean;
  above?: ViewEntry[];
  entries: ViewEntry[];
  faces: Record<string, string>;
  notDrawn: { id: string; refusal: string; detail: string } | null;
  writtenBy: string | null;
  isDefault: boolean;
  drawsDefault: boolean;
  intervalMs: number;
}

export interface BoxContext {
  kind: "question" | "outcome" | "land" | "about";
  id: string;
  label: string;
  judge?: "outcome" | "land";
  row?: Record<string, unknown>;
  choices?: string[];
}

export type BoxReading =
  | { kind: "empty" }
  | { kind: "unfinished"; echo: string }
  | { kind: "undo"; echo: string }
  | { kind: "default_view"; echo: string; undoable: true }
  | { kind: "answer"; questionId: string; answer: string; echo: string }
  | { kind: "verdict"; judge: "outcome" | "land"; row: Record<string, unknown>; r: 0 | 1; why?: string; followup?: string; echo: string }
  | { kind: "followup"; text: string; cites: string[]; echo: string }
  | { kind: "ask"; text: string; echo: string };

const UNFINISHED_PREFIX_RE = /^(?:wrong|hard to read|issue|note|complaint|fix)\s*:\s*$/i;
const YES_RE = /^(?:right|yes|that worked|worked|good|approved|approve|ok|lgtm)$/i;
const YES_WITH_NOTE_RE = /^(?:right|yes|approved|approve|good|lgtm)\s*[:,-]\s*(.+)$/i;
const NO_RE = /^(?:wrong|no|nope|rejected|reject|bad|broken|didn't work|did not work)$/i;
const NO_WITH_REASON_RE = /^(?:wrong|no|nope|rejected|reject|bad|broken|didn't work|did not work)\s*[:,-]\s*(.+)$/i;
const DECLINE_RE = /^(?:decline|declined|skip|pass|not now)$/i;
const DEFAULT_VIEW_RE = /^(?:default view|default layout|reset layout|reset view)$/i;

export function readBoxInput(rawText: string, context: BoxContext | null): BoxReading {
  const text = rawText.trim();
  if (!text) return { kind: "empty" };
  if (UNFINISHED_PREFIX_RE.test(text)) return { kind: "unfinished", echo: "Keep typing" };
  if (/^undo$/i.test(text)) return { kind: "undo", echo: "Undo" };
  if (DEFAULT_VIEW_RE.test(text)) return { kind: "default_view", echo: "Default view", undoable: true };
  if (context?.kind === "question") {
    if (DECLINE_RE.test(text)) return { kind: "answer", questionId: context.id, answer: "declined", echo: "Declined" };
    return { kind: "answer", questionId: context.id, answer: text, echo: "Answer" };
  }
  if ((context?.kind === "outcome" || context?.kind === "land") && context.judge && context.row) {
    if (YES_RE.test(text)) return { kind: "verdict", judge: context.judge, row: context.row, r: 1, echo: "Verdict · right" };
    const yesNote = YES_WITH_NOTE_RE.exec(text);
    if (yesNote && yesNote[1]?.trim()) {
      const note = yesNote[1].trim();
      return { kind: "verdict", judge: context.judge, row: context.row, r: 1, why: note, followup: note, echo: "Verdict · right + follow-up" };
    }
    if (NO_RE.test(text)) return { kind: "verdict", judge: context.judge, row: context.row, r: 0, echo: "Verdict · wrong" };
    const noReason = NO_WITH_REASON_RE.exec(text);
    if (noReason && noReason[1]?.trim()) {
      const reason = noReason[1].trim();
      return { kind: "verdict", judge: context.judge, row: context.row, r: 0, why: reason, followup: reason, echo: "Verdict · wrong + follow-up" };
    }
    return { kind: "followup", text, cites: [context.id], echo: "Follow-up" };
  }
  if (context?.kind === "about") {
    return { kind: "followup", text, cites: [context.id], echo: "Follow-up" };
  }
  return { kind: "ask", text, echo: "New ask" };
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
export async function submitVerdict(kind: "outcome" | "land", row: Record<string, unknown>, rVal: 0 | 1, why?: string): Promise<boolean> {
  const reason = typeof why === "string" && why.trim() ? why.trim() : (rVal === 1 ? "Approved on surface" : "Rejected on surface");
  const out = kind === "land"
    ? { shape: "land_verdict", repo: row.repo, tree: row.tree, r: rVal, why: reason, input_refs: [String(row.id)] }
    : { shape: "outcome", event_ref: String(row.id), r: rVal, ...(why?.trim() ? { why: why.trim() } : {}), evidence_refs: [String(row.id)], input_refs: [String(row.id)] };
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "record_write", row: out } }) });
  return r.ok;
}
export async function answerQuestion(questionId: string, answer: string): Promise<boolean> {
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "human_input", question_id: questionId, answer } }) });
  return r.ok;
}
export async function undoView(region = "landing"): Promise<boolean> {
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "uiView_write", region, action: "undo" } }) });
  return r.ok;
}
export async function resetView(region = "landing"): Promise<boolean> {
  const r = await fetch("/api/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pointer: { type: "uiView_write", region, action: "default" } }) });
  return r.ok;
}
export async function createPageFrame(source: string): Promise<string | null> {
  const r = await fetch("/api/page-frame", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source }) });
  if (!r.ok) return null;
  const b = (await r.json().catch(() => null)) as { url?: string } | null;
  return typeof b?.url === "string" ? b.url : null;
}
