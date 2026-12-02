/**
 * In-memory projection store for human-surface-vessel.
 *
 * Authoritative state (uiQuestion, uiAnswer, uiViewState, renderPolicy) is
 * replicated through records-vessel WAL via src/routes/impulses.ts; this module
 * holds the fast local projection and SSE subscriber bus.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isSolicitation } from "./solicitation.ts";
import { DEFAULT_RECHECK, recheckOf, type Recheck } from "./recheck.ts";
import { DEFAULT_LIMITS, LIMITS, type Limits } from "./limits.ts";
import { DEFAULT_TIMEOUTS, TIMEOUTS, type Timeouts } from "./timeouts.ts";

export type AskType = "text" | "choice" | "number";
export type Visibility = "public" | "operator_only";

export interface Ask {
  id: string;
  prompt: string;
  type: AskType;
  choices?: string[];
}

export interface RunLink {
  dispatchId: string | null;
  solicitationId: string;
  deadlineAt: number | null;
  linked: boolean;
}

export interface Panel {
  id: string;
  title: string;
  body: unknown;
  revision: number;
  kind: string;
  importance: string;
  asks?: Ask[];
  visibility: Visibility;
  createdAt: number;
  updatedAt: number;
  run?: RunLink;
  reader?: string;
  origin?: string;
  producer?: string;
}

export const REPLY_CLASSIFIERS: readonly string[] = ["box-phrase"];
export const REPLY_CLASSIFIED_PHRASES: readonly string[] = ["not now", "need more"];
let droppedClassifications = 0;

export function droppedReplyClassifications(): number {
  return droppedClassifications;
}

export function acceptedClassification(by: string | undefined, phrase: string | undefined): { by: string; phrase: string } | undefined {
  if (by === undefined && phrase === undefined) return undefined;
  if (by !== undefined && phrase !== undefined && REPLY_CLASSIFIERS.includes(by) && REPLY_CLASSIFIED_PHRASES.includes(phrase)) return { by, phrase };
  droppedClassifications += 1;
  console.warn(`[participation] reply classification dropped: by=${JSON.stringify(by)?.slice(0, 40)} phrase=${JSON.stringify(phrase)?.slice(0, 40)} dropped_total=${droppedClassifications}`);
  return undefined;
}

export interface CallerStamp {
  origin: string;
  label: string;
}

export interface Feedback {
  id: string;
  panelId: string;
  panelRevision?: number;
  askId?: string;
  value: unknown;
  kind: "answer" | "reaction" | "dismiss";
  visibility: Visibility;
  receivedAt: number;
  classifiedBy?: { by: string; phrase: string };
  caller?: CallerStamp;
}

export type ObservationType = "person_session" | "person_write";

export interface Observation {
  type: ObservationType;
  caller?: CallerStamp;
  visibility: Visibility;
  body?: Record<string, unknown>;
  observedAt: number;
}

export interface ImportanceWeights {
  readonly byKind: Record<string, number>;
  readonly agePerDay: number;
  readonly declaredImportance: Record<string, number>;
  readonly unansweredBoost: number;
}

export const DEFAULT_IMPORTANCE_WEIGHTS: ImportanceWeights = {
  byKind: { gap_needs_human: 3, question: 2, info: 1 },
  agePerDay: 0.25,
  declaredImportance: { critical: 4, high: 3, medium: 2, low: 1 },
  unansweredBoost: 2,
};

const panels = new Map<string, Panel>();
const feedback: Feedback[] = [];
const feedbackRecords = new Map<string, Feedback>();
const feedbackByPanel = new Map<string, Feedback[]>();
const observations: Observation[] = [];
const MAX_HISTORY = 500;

function indexFeedback(entry: Feedback): void {
  const list = feedbackByPanel.get(entry.panelId) ?? [];
  list.push(entry);
  feedbackByPanel.set(entry.panelId, list);
}

type Listener = (event: { event: string; data: unknown }) => void;
const listeners = new Set<Listener>();

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function emit(event: string, data: unknown): void {
  for (const l of listeners) {
    try {
      l({ event, data });
    } catch {
      /* a broken listener must never break a write */
    }
  }
}

export function rid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function asVisibility(v: unknown, fallback: Visibility): Visibility {
  return v === "public" || v === "operator_only" ? v : fallback;
}

export function upsertPanel(
  p: Omit<Panel, "createdAt" | "updatedAt" | "visibility" | "revision"> & {
    createdAt?: number;
    visibility?: Visibility;
  },
): Panel {
  const now = Date.now();
  const existing = panels.get(p.id);
  const stored: Panel = {
    ...p,
    revision: (existing?.revision ?? 0) + 1,
    visibility: asVisibility(p.visibility, "public"),
    createdAt: existing?.createdAt ?? p.createdAt ?? now,
    updatedAt: now,
  };
  if (existing && ["title", "body", "kind", "importance", "asks", "visibility", "run", "reader", "origin", "producer"].every((key) =>
    JSON.stringify(existing[key as keyof Panel]) === JSON.stringify(stored[key as keyof Panel]))) return existing;
  panels.set(p.id, stored);
  emit(existing ? "panel_updated" : "panel_added", stored);
  return stored;
}

/** Fold a WAL uiQuestion row into local projection without re-emitting or bumping revision. */
export function applyWalQuestion(raw: Record<string, unknown>): void {
  const p = (typeof raw["panel"] === "object" && raw["panel"] !== null ? raw["panel"] : raw) as Panel | null;
  if (!p || typeof p.id !== "string" || typeof p.title !== "string" || typeof p.kind !== "string" || typeof p.createdAt !== "number" || typeof p.updatedAt !== "number") return;
  const rev = Number.isInteger(p.revision) && p.revision > 0 ? p.revision : 1;
  const cur = panels.get(p.id);
  if (cur && cur.revision >= rev && cur.updatedAt >= p.updatedAt) return;
  panels.set(p.id, { ...p, revision: rev });
}

export function listPanels(): Panel[] {
  return Array.from(panels.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getPanel(id: string): Panel | undefined {
  return panels.get(id);
}

export class ParticipationConflict extends Error {}
export { isSolicitation };

export function recordFeedback(
  f: Omit<Feedback, "id" | "receivedAt" | "visibility"> & { id?: string; visibility?: Visibility },
): Feedback {
  const visibility = asVisibility(f.visibility, "public");
  const previous = f.id ? feedbackRecords.get(f.id) : undefined;
  if (previous) {
    if (previous.panelId !== f.panelId || previous.panelRevision !== f.panelRevision ||
        previous.askId !== f.askId || previous.kind !== f.kind || previous.visibility !== visibility ||
        JSON.stringify(previous.value) !== JSON.stringify(f.value)) {
      throw new ParticipationConflict("This response id already belongs to a different contribution.");
    }
    return previous;
  }
  const panel = panels.get(f.panelId);
  if (f.panelRevision !== undefined && !panel) {
    throw new ParticipationConflict("That question is no longer available on this surface. Your draft has not been applied.");
  }
  if (panel) {
    if (!isSolicitation(panel)) {
      throw new ParticipationConflict("That panel is informational — nothing is being asked of you there, so there is nothing to respond to. Your draft has not been applied.");
    }
    if (f.panelRevision !== undefined && panel.revision !== f.panelRevision) {
      throw new ParticipationConflict("The question changed since you loaded it. Review the current version before responding; your draft has not been applied.");
    }
    if (f.askId !== undefined && !panel.asks?.some((ask) => ask.id === f.askId)) {
      throw new ParticipationConflict("This question no longer contains the requested part.");
    }
  }
  const entry: Feedback = { ...f, id: f.id ?? rid("fdbk"), visibility, receivedAt: Date.now() };
  feedbackRecords.set(entry.id, entry);
  indexFeedback(entry);
  feedback.push(entry);
  if (feedback.length > MAX_HISTORY) feedback.shift();
  emit("feedback_received", entry);
  return entry;
}

/** Fold a WAL uiAnswer row into local projection idempotently. */
export function applyWalAnswer(raw: Record<string, unknown>): void {
  const f = (typeof raw["feedback"] === "object" && raw["feedback"] !== null ? raw["feedback"] : raw) as Feedback | null;
  if (!f || typeof f.id !== "string" || typeof f.panelId !== "string" || typeof f.receivedAt !== "number" || !["answer", "reaction", "dismiss"].includes(f.kind)) return;
  if (feedbackRecords.has(f.id)) return;
  feedbackRecords.set(f.id, f);
  indexFeedback(f);
  feedback.push(f);
  if (feedback.length > MAX_HISTORY) feedback.shift();
}

export function recentFeedback(limit = 50): Feedback[] {
  return [...feedback].sort((a, b) => b.receivedAt - a.receivedAt || a.id.localeCompare(b.id)).slice(0, limit);
}

export function questionView(panel: Panel) {
  const responses = [...(feedbackByPanel.get(panel.id) ?? [])];
  const current = responses.filter((f) => (f.panelRevision ?? 1) === panel.revision);
  const answers = current.filter((f) => f.kind === "answer");
  const wholeAnswer = answers.some((f) => !f.askId);
  const answered = wholeAnswer || Boolean(panel.asks?.length && panel.asks.every((ask) => answers.some((f) => f.askId === ask.id)));
  const declined = current.some((f) => f.kind === "dismiss" && !f.askId);
  return { ...panel, responses, answers, answered, declined };
}

export function recordObservation(
  o: Omit<Observation, "observedAt" | "visibility"> & { visibility?: Visibility },
): Observation {
  const entry: Observation = {
    ...o,
    visibility: asVisibility(o.visibility, "operator_only"),
    observedAt: Date.now(),
  };
  observations.push(entry);
  if (observations.length > MAX_HISTORY) observations.shift();
  return entry;
}

export function recentObservations(limit = 50): Observation[] {
  return observations.slice(-limit).reverse();
}

export function counts(): Record<string, number> {
  return {
    panels: panels.size,
    feedback: feedback.length,
    observations: observations.length,
  };
}

export function resetStoreForTest(): void {
  panels.clear();
  feedback.length = 0;
  feedbackRecords.clear();
  feedbackByPanel.clear();
  observations.length = 0;
}

/* ───────────────────────── render policy ─────────────────────────────────── */

export const DEFAULT_VISIBLE_SLICE_SIZE = 50;

export interface RenderPolicy {
  readonly tokenOverrides: Record<string, string>;
  readonly formByShape: Record<string, string>;
  readonly learnedFormByShape: Record<string, string>;
  readonly maxPreviewChars: number | null;
  readonly ledgerDefaultExpanded: boolean;
  readonly presentation: "onepage" | "stacked";
  readonly importanceWeights: ImportanceWeights;
  readonly visibleSliceSize: number | null;
  readonly recheck: Recheck;
  readonly limits: Limits;
  readonly timeouts: Timeouts;
  readonly assignedBy: string | null;
  readonly reason: string | null;
  readonly revision: number;
  readonly updatedAt: number;
  readonly note: string | null;
}

export const RENDER_POLICY_PATCH_KEYS = [
  "tokenOverrides",
  "formByShape",
  "learnedFormByShape",
  "maxPreviewChars",
  "ledgerDefaultExpanded",
  "presentation",
  "importanceWeights",
  "visibleSliceSize",
  "recheck",
  "limits",
  "timeouts",
  "note",
  "assignedBy",
  "reason",
] as const;

const RENDER_POLICY_CONTENT_FIELDS = [
  "tokenOverrides",
  "formByShape",
  "learnedFormByShape",
  "maxPreviewChars",
  "ledgerDefaultExpanded",
  "presentation",
  "importanceWeights",
  "visibleSliceSize",
  "recheck",
  "limits",
  "timeouts",
  "note",
] as const satisfies readonly (keyof RenderPolicy)[];

export interface RenderPolicyWrite {
  readonly changed: boolean;
  readonly policy: RenderPolicy;
  readonly changedFields: string[];
  readonly refusal: { reason: string; acceptedKeys: readonly string[] } | null;
}

let renderPolicy: RenderPolicy = {
  tokenOverrides: {},
  formByShape: {},
  learnedFormByShape: {},
  maxPreviewChars: null,
  ledgerDefaultExpanded: true,
  presentation: "onepage",
  importanceWeights: DEFAULT_IMPORTANCE_WEIGHTS,
  visibleSliceSize: DEFAULT_VISIBLE_SLICE_SIZE,
  recheck: DEFAULT_RECHECK,
  limits: LIMITS.of(DEFAULT_LIMITS),
  timeouts: TIMEOUTS.of(DEFAULT_TIMEOUTS),
  assignedBy: null,
  reason: null,
  revision: 0,
  updatedAt: Date.now(),
  note: "default — no override; the built-in heuristic is in force",
};

function policyPath(): string {
  return join(process.env.WORKSPACE_ROOT ?? "/workspace", "state", "human-surface", "render-policy.json");
}
if (existsSync(policyPath())) {
  try {
    const p = JSON.parse(readFileSync(policyPath(), "utf8")) as Partial<RenderPolicy>;
    if (Number.isInteger(p.revision) && (p.revision as number) >= 1 && (p.presentation === "onepage" || p.presentation === "stacked")) {
      renderPolicy = { ...renderPolicy, ...p, recheck: recheckOf(p.recheck), limits: LIMITS.of(p.limits), timeouts: TIMEOUTS.of(p.timeouts) };
    }
  } catch { /* corrupt snapshot ignored */ }
}

export function getRenderPolicy(): RenderPolicy {
  return renderPolicy;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .sort(([x], [y]) => x.localeCompare(y))
      .map(([k, v]) => [k, canonicalize(v)]);
  }
  return value;
}

function sameFieldValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a && b && typeof a === "object" && typeof b === "object") {
    return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
  }
  return false;
}

export function writeRenderPolicy(patch: {
  tokenOverrides?: Record<string, string>;
  formByShape?: Record<string, string>;
  learnedFormByShape?: Record<string, string>;
  maxPreviewChars?: number | null;
  ledgerDefaultExpanded?: boolean;
  presentation?: "onepage" | "stacked";
  importanceWeights?: Partial<ImportanceWeights>;
  visibleSliceSize?: number | null;
  recheck?: Partial<Recheck>;
  limits?: Partial<Limits>;
  timeouts?: Partial<Timeouts>;
  note?: string | null;
  assignedBy?: string | null;
  reason?: string | null;
}): RenderPolicyWrite {
  const weightPatch = patch.importanceWeights;
  const candidate: RenderPolicy = {
    tokenOverrides: patch.tokenOverrides ?? renderPolicy.tokenOverrides,
    formByShape: patch.formByShape ?? renderPolicy.formByShape,
    learnedFormByShape: patch.learnedFormByShape ?? renderPolicy.learnedFormByShape,
    maxPreviewChars: patch.maxPreviewChars === undefined ? renderPolicy.maxPreviewChars : patch.maxPreviewChars,
    ledgerDefaultExpanded: patch.ledgerDefaultExpanded ?? renderPolicy.ledgerDefaultExpanded,
    presentation: patch.presentation ?? renderPolicy.presentation,
    importanceWeights: weightPatch
      ? {
          byKind: weightPatch.byKind ?? renderPolicy.importanceWeights.byKind,
          agePerDay: weightPatch.agePerDay ?? renderPolicy.importanceWeights.agePerDay,
          declaredImportance: weightPatch.declaredImportance ?? renderPolicy.importanceWeights.declaredImportance,
          unansweredBoost: weightPatch.unansweredBoost ?? renderPolicy.importanceWeights.unansweredBoost,
        }
      : renderPolicy.importanceWeights,
    visibleSliceSize: patch.visibleSliceSize === undefined ? renderPolicy.visibleSliceSize : patch.visibleSliceSize,
    recheck: patch.recheck ? recheckOf({ ...renderPolicy.recheck, ...patch.recheck }) : renderPolicy.recheck,
    limits: patch.limits ? LIMITS.of({ ...renderPolicy.limits, ...patch.limits }) : renderPolicy.limits,
    timeouts: patch.timeouts ? TIMEOUTS.of({ ...renderPolicy.timeouts, ...patch.timeouts }) : renderPolicy.timeouts,
    assignedBy: patch.assignedBy ?? null,
    reason: patch.reason ?? null,
    revision: renderPolicy.revision + 1,
    updatedAt: Date.now(),
    note: patch.note === undefined ? renderPolicy.note : patch.note,
  };

  const changedFields = RENDER_POLICY_CONTENT_FIELDS.filter((f) => !sameFieldValue(renderPolicy[f], candidate[f]));
  if (changedFields.length === 0) {
    const inForce = renderPolicy.assignedBy
      ? `revision ${renderPolicy.revision} was assigned by ${renderPolicy.assignedBy}${renderPolicy.reason ? ` because: ${renderPolicy.reason}` : ""}`
      : `revision ${renderPolicy.revision} names no assigner${renderPolicy.reason ? ` and gives the reason: ${renderPolicy.reason}` : ""}`;
    return {
      changed: false,
      policy: renderPolicy,
      changedFields: [],
      refusal: {
        reason: `this write moved no field, so nothing was recorded and the revision did not advance. The keys this writer reads are: ${RENDER_POLICY_PATCH_KEYS.join(", ")} (assignedBy/reason describe a change and cannot make one on their own). The policy in force is unchanged: ${inForce}.`,
        acceptedKeys: RENDER_POLICY_PATCH_KEYS,
      },
    };
  }

  renderPolicy = candidate;
  try { const pf = policyPath(); mkdirSync(dirname(pf), { recursive: true }); writeFileSync(pf, JSON.stringify(renderPolicy)); } catch { /* ignore */ }
  emit("renderPolicy", renderPolicy);
  return { changed: true, policy: renderPolicy, changedFields: [...changedFields], refusal: null };
}
