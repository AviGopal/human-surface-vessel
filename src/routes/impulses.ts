/**
 * POST /v2/impulses/resolve — the shaped resolver surface.
 *
 * HARD INVARIANT: the `switch (pointer.type)` below and `DISCOVERY_SHAPES` in
 * `../config.ts` must agree EXACTLY. The invariant is made structural rather
 * than documentary two ways:
 *   1. every case label is typed as `DiscoveryShape`, so a case naming a shape
 *      that is not advertised fails to typecheck;
 *   2. `assertExhaustive` in the default branch fails to typecheck if any
 *      advertised shape lacks a case.
 * The 400 body reports `supported_shapes: DISCOVERY_SHAPES` verbatim, so a
 * caller sees the advertised vocabulary, never a hand-copied list.
 */

import { Hono } from "hono";
import { DISCOVERY_ENDPOINT, DISCOVERY_SHAPES, METABOB_API_KEY, RESOLVE_PATH, VESSEL_ID, type DiscoveryShape } from "../config.ts";
import {
  acceptedClassification,
  applyWalAnswer,
  applyWalQuestion,
  asVisibility,
  recordFeedback,
  upsertPanel,
  getPanel,
  listPanels,
  questionView,
  isSolicitation,
  ParticipationConflict,
  type Ask,
  type Panel,
  type ImportanceWeights,
  getRenderPolicy,
  writeRenderPolicy,
  RENDER_POLICY_PATCH_KEYS,
} from "../store.ts";
import { knownGapStatus, listedShapes, refreshGapStatuses } from "./proxy.ts";
import { classifyQuestion, gapIdForPanel, isUnfilledTemplate, type QuestionClass } from "../question-class.ts";
import { buildUiView } from "../ui-view.ts";
import { recheckPatch } from "../recheck.ts";
import { LIMITS } from "../limits.ts";
import { TIMEOUTS } from "../timeouts.ts";
import { VIEW_REGIONS, applyWalViewRow, currentView, restoreView, runOf, undoView, writeView, type ViewRegion } from "../ui-views.ts";
import { countEmptyRefusal, countTemplateRefusal } from "../write-refusals.ts";
import { admitCaller, type Caller } from "../inbound-auth.ts";
import { sessionOf } from "../person-session.ts";
import { unnamePeople } from "../unname.ts";

const walSeq: Record<"uiViewState" | "uiQuestion" | "uiAnswer", number> = { uiViewState: 0, uiQuestion: 0, uiAnswer: 0 };

export function resetWalSyncForTest(): void {
  walSeq.uiViewState = 0;
  walSeq.uiQuestion = 0;
  walSeq.uiAnswer = 0;
}

function walHeaders(): Record<string, string> {
  return { "Content-Type": "application/json", ...(METABOB_API_KEY ? { Authorization: `ApiKey ${METABOB_API_KEY}` } : {}) };
}

function extractRows(json: unknown): Record<string, unknown>[] {
  if (Array.isArray(json)) return json as Record<string, unknown>[];
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    if (Array.isArray(o["body"])) return o["body"] as Record<string, unknown>[];
    if (Array.isArray(o["content"])) return o["content"] as Record<string, unknown>[];
    if (o["content"] && typeof o["content"] === "object" && Array.isArray((o["content"] as Record<string, unknown>)["body"])) {
      return (o["content"] as Record<string, unknown>)["body"] as Record<string, unknown>[];
    }
  }
  return [];
}

async function writeWalRow(row: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${DISCOVERY_ENDPOINT.replace(/\/+$/, "")}/resolve`, {
      method: "POST",
      headers: walHeaders(),
      body: JSON.stringify({ pointer: { type: "record_write", writer: VESSEL_ID, role: "surface", row: { ...row, vessel_id: VESSEL_ID } } }),
      signal: AbortSignal.timeout(getRenderPolicy().timeouts.resolveMs),
    });
  } catch {
    /* discovery or records unreachable; local projection remains intact */
  }
}

async function syncWalShape(shape: "uiViewState" | "uiQuestion" | "uiAnswer", apply: (r: Record<string, unknown>) => void): Promise<void> {
  try {
    const res = await fetch(`${DISCOVERY_ENDPOINT.replace(/\/+$/, "")}/resolve`, {
      method: "POST",
      headers: walHeaders(),
      body: JSON.stringify({ pointer: { type: "record_read", shape, after_seq: walSeq[shape] } }),
      signal: AbortSignal.timeout(getRenderPolicy().timeouts.resolveMs),
    });
    if (!res.ok) return;
    const rows = extractRows(await res.json().catch(() => null));
    for (const r of rows) {
      const s = typeof r["seq"] === "number" ? r["seq"] : 0;
      if (s > walSeq[shape]) walSeq[shape] = s;
      apply(r);
    }
  } catch {
    /* discovery or records unreachable */
  }
}

export async function syncViewsFromWal(): Promise<void> {
  await syncWalShape("uiViewState", applyWalViewRow);
}

export async function syncParticipationFromWal(): Promise<void> {
  await syncWalShape("uiQuestion", applyWalQuestion);
  await syncWalShape("uiAnswer", applyWalAnswer);
}

export async function syncWalState(): Promise<void> {
  await Promise.all([syncViewsFromWal(), syncParticipationFromWal()]);
}

function rankQuestions<T extends { id: string; kind: string; importance: string; updatedAt: number; answered: boolean; declined: boolean }>(
  items: readonly T[],
  w: ImportanceWeights,
  nowMs: number,
): Array<{ panel: T; score: number; because: string[] }> {
  return items
    .map((panel) => {
      const kw = w.byKind[panel.kind] ?? 1;
      const dw = w.declaredImportance[panel.importance] ?? 1;
      const open = !panel.answered && !panel.declined;
      const boost = open ? w.unansweredBoost : 0;
      const days = Math.max(0, (nowMs - panel.updatedAt) / 86_400_000);
      const age = days * w.agePerDay;
      const score = kw + dw + boost + age;
      const because = [`kind=${panel.kind}(${kw})`, `importance=${panel.importance}(${dw})`, ...(open ? [`unanswered(+${boost})`] : [])];
      return { panel, score, because };
    })
    .sort((a, b) => b.score - a.score || b.panel.updatedAt - a.panel.updatedAt || a.panel.id.localeCompare(b.panel.id));
}

type Pointer = Record<string, unknown>;

const SHAPE_SET: ReadonlySet<string> = new Set<string>(DISCOVERY_SHAPES);

function isDiscoveryShape(t: unknown): t is DiscoveryShape {
  return typeof t === "string" && SHAPE_SET.has(t);
}

/** Compile-time proof that the switch covers every advertised shape. */
function assertExhaustive(_never: never): void {
  /* unreachable at runtime */
}

function str(p: Pointer, key: string, fallback: string): string {
  const v = p[key];
  return typeof v === "string" ? v : fallback;
}

function optStr(p: Pointer, key: string): string | undefined {
  const v = p[key];
  return typeof v === "string" ? v : undefined;
}

function optNum(p: Pointer, key: string): number | undefined {
  const v = p[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function optBody(p: Pointer, key: string): Record<string, unknown> | undefined {
  const v = p[key];
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function optPosition(p: Pointer): { x: number; y: number } | undefined {
  const v = optBody(p, "position");
  if (!v) return undefined;
  const x = v["x"];
  const y = v["y"];
  return typeof x === "number" && typeof y === "number" ? { x, y } : undefined;
}

/**
 * The panel fields a write can carry. Used twice in the write path: to decide
 * whether a write over an existing panel carries any content at all, and (field
 * by field) to decide default-vs-preserve. Keep the two in step.
 */
const PANEL_CONTENT_KEYS = ["title", "body", "kind", "importance", "asks", "visibility", "reader"] as const;
/** The fields that name a panel or question; a template placeholder in one is refused. */
const PLACEHOLDER_FIELDS = ["id", "kind", "title", "importance"] as const;

/** Why a questions read served none, in the person's words. */
function emptyReason(open: boolean, discoveryAnswered: boolean, classes: Record<QuestionClass, number>): string {
  if (!discoveryAnswered) return "None confirmed: discovery did not answer, so no question's reader could be checked.";
  if (!open) return "No questions.";
  const n = classes.unread;
  if (n === 0) return "Nothing waits on you.";
  return `None. ${n} open question${n === 1 ? "" : "s"} name${n === 1 ? "s" : ""} no reader this node serves.`;
}

/** The declared reader: a shape name, or undefined when the pointer names none or names it badly. */
function readerOf(pointer: Record<string, unknown>): string | undefined {
  const v = pointer["reader"];
  return typeof v === "string" && /^[A-Za-z0-9_:.-]{1,120}$/.test(v) ? v : undefined;
}

function hasQuestionContent(pointer: Record<string, unknown>): boolean {
  const filled = (v: unknown): boolean =>
    typeof v === "string" ? v.trim() !== "" : v !== null && v !== undefined && !(typeof v === "object" && Object.keys(v as object).length === 0);
  const asksList = pointer["asks"];
  return filled(pointer["title"]) || filled(pointer["body"]) || (Array.isArray(asksList) && asksList.length > 0);
}

const FEEDBACK_KINDS = ["answer", "reaction", "dismiss"] as const;

function feedbackKind(p: Pointer): "answer" | "reaction" | "dismiss" {
  const v = p["kind"] ?? p["feedback_kind"];
  return (FEEDBACK_KINDS as readonly string[]).includes(String(v))
    ? (v as "answer" | "reaction" | "dismiss")
    : "answer";
}

/**
 * The panel's provenance stamp (store.ts `Panel.origin`), from the caller this route
 * ADMITTED (inbound-auth.ts), never from the pointer's own claim: a panel write is
 * keyed-only, so `origin` is the key's class and `producer` its validated label.
 * The creator's stamp is kept on update, and a panel created before stamps existed
 * stays unstamped (its creator is unknown, and a later writer is not its creator),
 * so the legacy rule in importance-learn.ts `testOriginPanels` still judges it.
 */
function panelStamp(existing: Panel | undefined, caller: Caller | null): { origin?: string; producer?: string } {
  if (existing) {
    return { ...(existing.origin ? { origin: existing.origin } : {}), ...(existing.producer ? { producer: existing.producer } : {}) };
  }
  return caller ? { origin: caller.origin, producer: caller.label } : {};
}

/** What a stored feedback or observation record keeps of the caller that wrote it. */
function callerStamp(caller: Caller | null): { caller?: { origin: string; label: string } } {
  return caller ? { caller: { origin: caller.origin, label: caller.label } } : {};
}

function asks(p: Pointer): Ask[] | undefined {
  const v = p["asks"];
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  return v.filter((a): a is Ask => {
    if (!a || typeof a !== "object" || typeof a.id !== "string" ||
        typeof a.prompt !== "string" || seen.has(a.id)) return false;
    seen.add(a.id);
    return true;
  }).map(a => ({
    id: a.id, prompt: a.prompt,
    type: ["text", "choice", "number"].includes(a.type) ? a.type : "text",
    ...(Array.isArray(a.choices) ? { choices: a.choices.filter(c => typeof c === "string") } : {}),
  }));
}


/**
 * Read the ranking weights out of a `renderPolicy_write` pointer.
 *
 * Accepted in camelCase and snake_case for the reason stated at the attribution
 * fields below: this vessel's own callers write camelCase while substrate
 * impulses are snake_cased, and a caller whose key spelling is silently dropped
 * is the hollow acceptance this route was repaired for.
 *
 * Every input this parser could not use is pushed onto `rejected` and reported
 * back to the caller. A learner whose weight table arrives half-read must be
 * told which half, or it will grade an order it did not choose. Dropping a bad
 * entry silently would be the same defect as the nested-`policy` 200.
 */
function importanceWeightsPatch(
  pointer: Pointer,
  rejected: string[],
): Partial<ImportanceWeights> | undefined {
  const raw = optBody(pointer, "importanceWeights") ?? optBody(pointer, "importance_weights");
  if (!raw) {
    // Named, not ignored: a non-object under a key this route reads is a caller
    // error worth reporting rather than a silent no-op.
    const present = pointer["importanceWeights"] ?? pointer["importance_weights"];
    if (present !== undefined) rejected.push("importanceWeights must be an object of weight fields");
    return undefined;
  }
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) if (Object.hasOwn(raw, key)) return raw[key];
    return undefined;
  };
  const numberMap = (value: unknown, label: string): Record<string, number> | undefined => {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      rejected.push(`${label} must be an object mapping keys to numbers`);
      return undefined;
    }
    const out: Record<string, number> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, entry] of entries) {
      if (typeof entry !== "number" || !Number.isFinite(entry)) {
        rejected.push(`${label}.${key} is not a finite number`);
        continue;
      }
      // A KIND WEIGHT MAY NOT BE DRIVEN TO ZERO OR BELOW.
      //
      // Finite was not a sufficient guard. A write of byKind {someKind: -1000}
      // was accepted and put in force; the kind then sorted last, was cut by
      // every slice, was therefore never shown, therefore produced no outcome
      // record — and the learner's floor applies only to kinds it MOVES, so
      // nothing could ever lift it again. Verified before this change: five
      // learning passes left such a weight at exactly -1000. That is the same
      // irreversibility class as a type scale that could be flattened and never
      // recover, rebuilt one layer down: the learner is careful and the impulse
      // that feeds it was not.
      //
      // Refused rather than silently clamped, because a caller who asked for
      // an invisible kind should be told the request was not honoured. The
      // floor matches the learner's own MIN_KIND_WEIGHT so the two agree.
      if (isUnfilledTemplate(key)) {
        rejected.push(`${label}.${key} contains an unfilled template placeholder`);
        continue;
      }
      if (label.endsWith("byKind") && (entry < 0.05 || entry > 100)) {
        rejected.push(`${label}.${key} (${entry}) is outside the valid weight range [0.05, 100]`);
        continue;
      }
      out[key] = entry;
    }
    // A map whose every entry was junk is NOT applied. A supplied map replaces
    // the one in force wholly, so applying the empty survivor would read as
    // "clear the table" — a caller who fat-fingered one weight would silently
    // destroy the whole ranking. Clearing stays possible, but only by asking for
    // it: an explicitly empty object.
    if (entries.length > 0 && Object.keys(out).length === 0) {
      rejected.push(
        `${label} had no usable entry, so it was not applied and the table in force is unchanged (send {} if you mean to clear it)`,
      );
      return undefined;
    }
    return out;
  };
  const scalar = (value: unknown, label: string): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    rejected.push(`${label} is not a finite number`);
    return undefined;
  };
  const byKind = numberMap(pick("byKind", "by_kind"), "importanceWeights.byKind");
  const declaredImportance = numberMap(
    pick("declaredImportance", "declared_importance"),
    "importanceWeights.declaredImportance",
  );
  const agePerDay = scalar(pick("agePerDay", "age_per_day"), "importanceWeights.agePerDay");
  const unansweredBoost = scalar(
    pick("unansweredBoost", "unanswered_boost"),
    "importanceWeights.unansweredBoost",
  );
  const patch: Partial<ImportanceWeights> = {
    ...(byKind ? { byKind } : {}),
    ...(declaredImportance ? { declaredImportance } : {}),
    ...(agePerDay !== undefined ? { agePerDay } : {}),
    ...(unansweredBoost !== undefined ? { unansweredBoost } : {}),
  };
  return Object.keys(patch).length > 0 ? patch : undefined;
}

/**
 * Read the payload slice size. `null` is a value, not an absence: it means "no
 * slice — return every ranked solicitation". A negative or fractional size is
 * refused and named rather than rounded into something the caller did not ask
 * for.
 */
function visibleSliceSizePatch(
  pointer: Pointer,
  rejected: string[],
): number | null | undefined {
  const raw = Object.hasOwn(pointer, "visibleSliceSize")
    ? pointer["visibleSliceSize"]
    : Object.hasOwn(pointer, "visible_slice_size")
      ? pointer["visible_slice_size"]
      : undefined;
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return raw;
  rejected.push("visibleSliceSize must be null (no slice) or a non-negative integer");
  return undefined;
}

export const impulsesRouter = new Hono();

/** The shapes this route answers without a caller: they read, and write nothing. */
const IMPULSE_READ_TYPES: ReadonlySet<string> = new Set(["uiQuestion", "renderPolicy", "human_surface:ui_view", "uiViewState"]);

impulsesRouter.post("/v2/impulses/resolve", async (c) => {
  const body = (await c.req.json().catch(() => null)) as null | {
    impulse?: { pointer?: Pointer };
    pointer?: Pointer;
  };

  // Accept both envelopes the fleet uses.
  const pointer: Pointer = body?.impulse?.pointer ?? body?.pointer ?? {};
  const type = pointer["type"];

  if (!isDiscoveryShape(type)) {
    return c.json(
      {
        resolved: false,
        success: false,
        error: `unknown shape '${type === undefined ? "undefined" : String(type)}'`,
        supported_shapes: DISCOVERY_SHAPES,
      },
      400,
    );
  }

  // EVERY WRITE NAMES ITS CALLER (inbound-auth.ts). Only the reads below pass without one.
  // No keyless browser entry exists for this route: a browser write reaches it only from
  // the browser routes that admitted it (participation, feedback, observations).
  let caller: Caller | null = null;
  if (!IMPULSE_READ_TYPES.has(type)) {
    const gate = await admitCaller(c, RESOLVE_PATH, type);
    if (gate.refused) return gate.refused;
    caller = gate.caller;
  }

  switch (type) {
    case "uiPanel_write":
    case "uiQuestion_write": {
      await syncParticipationFromWal();
      // (0) REFUSE an unfilled template. A naming field still reading "{{goal.id}}" is a
      // writer whose bindings never resolved: stored, it is a question titled with a
      // placeholder, ranked like any other, and every later write with the same unfilled
      // id lands on that one row. The body is the writer's content and may quote one.
      const unfilled = PLACEHOLDER_FIELDS.find((k) => typeof pointer[k] === "string" && isUnfilledTemplate(pointer[k] as string));
      if (unfilled) {
        countTemplateRefusal(type);
        return c.json({
          resolved: false,
          success: false,
          shape: type,
          error: `unfilled template refused: ${unfilled} is ${JSON.stringify(pointer[unfilled])}, a placeholder its writer never filled. Nothing was written. Fill the template's bindings before writing.`,
        }, 422);
      }
      const id = str(pointer, "id", `panel-${Date.now()}`);
      const existing = getPanel(id);

      // Refuse a contentless write over an existing panel.
      if (existing && !PANEL_CONTENT_KEYS.some(k => Object.hasOwn(pointer, k))) {
        return c.json({
          resolved: false,
          success: false,
          shape: type,
          error: `contentless write refused: panel '${id}' already exists and this ${type} carried no content-bearing field (${PANEL_CONTENT_KEYS.join(", ")}). Nothing was changed. Supply the field(s) you intend to write, or read the panel instead of rewriting it.`,
        }, 409);
      }

      // Refuse an empty new panel or question.
      if (!existing && !hasQuestionContent(pointer)) {
        countEmptyRefusal(type);
        return c.json({
          resolved: false,
          success: false,
          shape: type,
          error: `empty ${type === "uiQuestion_write" ? "question" : "panel"} refused: a new ${type} needs a non-empty title, body or asks. Nothing was created.`,
        }, 422);
      }

      // (1) ABSENCE PRESERVES. `Object.hasOwn` is the only form that tells
      // "field omitted" apart from "field explicitly empty": an explicit
      // `body: ""` must still clear the body, while an omitted body on an
      // existing panel must keep what is stored. `??` collapses the two.
      // Literal defaults apply ONLY when there is no existing panel.
      const reader = Object.hasOwn(pointer, "reader") ? readerOf(pointer) : existing?.reader;
      const panel = upsertPanel({
        id,
        title: Object.hasOwn(pointer, "title")
          ? str(pointer, "title", existing?.title ?? "Untitled")
          : (existing?.title ?? "Untitled"),
        body: Object.hasOwn(pointer, "body")
          ? pointer["body"]
          : (existing ? existing.body : ""),
        kind: Object.hasOwn(pointer, "kind")
          ? str(pointer, "kind", existing?.kind ?? (type === "uiQuestion_write" ? "question" : "info"))
          : (existing?.kind ?? (type === "uiQuestion_write" ? "question" : "info")),
        importance: Object.hasOwn(pointer, "importance")
          ? str(pointer, "importance", existing?.importance ?? "medium")
          : (existing?.importance ?? "medium"),
        asks: Object.hasOwn(pointer, "asks") ? asks(pointer) : existing?.asks,
        visibility: Object.hasOwn(pointer, "visibility")
          ? asVisibility(pointer["visibility"], existing?.visibility ?? "public")
          : (existing?.visibility ?? "public"),
        ...(reader ? { reader } : {}),
        // The writer's stamp, as the exposure reporter's is kept on observations:
        // what the learner reads to tell a live panel from a test's.
        ...panelStamp(existing, caller),
      });
      await writeWalRow({ shape: "uiQuestion", panel_id: panel.id, panel });
      return c.json({ resolved: true, success: true, shape: type, body: panel });
    }

    case "human_input": {
      await syncParticipationFromWal();
      // A step asking its human. Stored as an ordinary question — journaled, ranked,
      // answerable like any other — carrying what the asker named it by. The surface no
      // longer reads a dispatch host's run to link the question to it: that host is gone,
      // and a question is answered on the question.
      const solicitationId = optStr(pointer, "solicitation_id") ?? optStr(pointer, "solicitationId");
      if (!solicitationId) {
        return c.json({ resolved: false, success: false, shape: type, error: "solicitation_id is required" }, 400);
      }
      const dispatchId = optStr(pointer, "dispatch_id") ?? optStr(pointer, "dispatchId") ?? null;
      // An unfilled template names the stored question ("solicitation-{{goal.id}}"), so it is
      // refused as the panel door refuses one. The brief, and the title read off it, are content.
      const unfilled = ([["solicitation_id", solicitationId], ["dispatch_id", dispatchId]] as const).find(([, v]) => v !== null && isUnfilledTemplate(v));
      if (unfilled) {
        countTemplateRefusal(type);
        return c.json({
          resolved: false,
          success: false,
          shape: type,
          error: `unfilled template refused: ${unfilled[0]} is ${JSON.stringify(unfilled[1])}, a placeholder its writer never filled. Nothing was written. Fill the template's bindings before writing.`,
        }, 422);
      }
      // The brief is what the asker wrote (a shaped brief, or markdown).
      const brief = Object.hasOwn(pointer, "brief") ? pointer["brief"] : (pointer["question_markdown"] ?? "");
      const deadlineAt =
        optNum(pointer, "deadline_at") ??
        (optNum(pointer, "timeout_ms") !== undefined ? Date.now() + (optNum(pointer, "timeout_ms") as number) : null);
      const linked = false;
      const firstLine = typeof brief === "string" ? (brief.split("\n").find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").trim() : "";
      const panel = upsertPanel({
        id: `solicitation-${solicitationId}`,
        title: firstLine.slice(0, 160) || "Question",
        body: brief,
        kind: "question",
        importance: "high",
        run: { dispatchId, solicitationId, deadlineAt, linked },
        ...(readerOf(pointer) ? { reader: readerOf(pointer) } : {}),
        ...panelStamp(getPanel(`solicitation-${solicitationId}`), caller),
      });
      await writeWalRow({ shape: "uiQuestion", panel_id: panel.id, panel });
      return c.json({ resolved: true, success: true, shape: type, body: { panelId: panel.id, linked } });
    }

    case "uiQuestion": {
      await syncParticipationFromWal();
      const wanted = optStr(pointer, "id") ?? optStr(pointer, "panel_id");
      const listed = await listedShapes();
      const matched = listPanels()
        // Everything that ASKS a human something, not only kind==="question".
        // The escalation kinds gap-to-feature.ts emits (gap_needs_human, …) were
        // written to this surface and then filtered back out of the only read
        // path the browser has, so the human was never shown what the substrate
        // had escalated. `isSolicitation` is the store's single predicate for
        // this; the answer guard reads the same one, which is the whole reason
        // it had to be fixed FIRST — a reader-only fix shows a human an
        // escalation and then tells them "the question changed" when they
        // answer it.
        .filter(pn => isSolicitation(pn) && (!wanted || pn.id === wanted))
        .map(questionView)
        // A declared reader counts only while discovery lists it; unknown is not listed.
        .map((view) => ({ ...view, readerListed: view.reader !== undefined && listed !== null && listed.has(view.reader) }))
        // The status of the gap each one asks about, as last read. Unknown stays
        // unknown: only a status the gap store gave can fold a question as settled.
        .map((view) => {
          const gapId = gapIdForPanel(view.id);
          const status = gapId ? knownGapStatus(gapId) : null;
          return status ? { ...view, gapStatus: status } : view;
        });
      // How the open questions classify, over the whole matched set and not the slice, so a
      // folded line's count is the state and not what fitted in a payload. One pass over the
      // stored questions, in memory, with no read of its own.
      const classes: Record<QuestionClass, number> = { ask: 0, notice: 0, settled: 0, unread: 0, malformed: 0 };
      for (const q of matched) if (!q.answered && !q.declined) classes[classifyQuestion(q)] += 1;
      const questions = matched
        // `open: true`: only what waits on a person (an ask not answered or set aside).
        .filter((q) => pointer["open"] !== true || (!q.answered && !q.declined && classifyQuestion(q) === "ask"));
      // Refreshed off the request path: this read never waits on the gap store.
      void refreshGapStatuses(matched.flatMap((q) => gapIdForPanel(q.id) ?? [])).catch(() => {});

      // ORDERED BY IMPORTANCE, from the impulse, at request time.
      //
      // `listPanels()` sorts by `updatedAt` descending, which orders the wall by
      // whatever the substrate touched most recently — and the substrate's own
      // re-escalation loop touches exactly the items that have been ignored
      // longest, so recency ranks the stale escalations it manufactured. The
      // weights come off the renderPolicy impulse HERE, on every request:
      // nothing in this file imports a weight table, so a learner changes what a
      // human is shown first by writing the impulse, with no rebuild and no
      // restart. That is the whole law-1 requirement, and
      // test/importance-ranking.test.ts is its falsifier.
      const policy = getRenderPolicy();
      const rejected: string[] = [];
      // A caller may ask for a different slice than the policy's. It is a
      // per-request value carried in the pointer (so it is visible in a trace),
      // and the response says which source was used — a request override must
      // never be able to masquerade as the policy in force. It exists because a
      // shaped read that truncates with no way to ask for the rest loses
      // information a machine caller has no recourse for.
      const requestedSlice = visibleSliceSizePatch(pointer, rejected);
      const sliceSource = requestedSlice === undefined ? "policy" : "request";
      const sliceSize = requestedSlice === undefined ? policy.visibleSliceSize : requestedSlice;

      // ASKS FIRST, then the rest in their own importance order. The slice was cut
      // before the rail folded the rows nobody can act on, so on one node 30 of 50
      // slots went to rows the browser then hid (no reader, notices, malformed,
      // since: gap closed) while 93 rows were not served at all.
      const scored = rankQuestions(questions, policy.importanceWeights, Date.now());
      const asks = new Set(questions.filter((q) => classifyQuestion(q) === "ask").map((q) => q.id));
      const ranked = [...scored.filter((x) => asks.has(x.panel.id)), ...scored.filter((x) => !asks.has(x.panel.id))];
      const shown = sliceSize === null ? ranked : ranked.slice(0, sliceSize);
      const byId = new Map(questions.map((q) => [q.id, q]));
      const sliced = shown.flatMap((scored, index) => {
        const view = byId.get(scored.panel.id);
        return view ? [{ ...view, rank: index + 1, because: scored.because }] : [];
      });

      return c.json({
        resolved: true,
        success: true,
        shape: type,
        body: {
          questions: unnamePeople(sliced, sessionOf(c.req.header("Cookie"))?.userId ?? null),
          total: ranked.length,
          unanswered: questions.filter((q) => !q.answered && !q.declined).length,
          classes,
          readers: {
            discovery: listed === null ? "unreachable" : "answered",
            unlisted: classes.unread,
          },
          ...(questions.length === 0 ? { empty_reason: emptyReason(pointer["open"] === true, listed !== null, classes) } : {}),
          ranking: {
            solicitations_total: ranked.length,
            shown_count: sliced.length,
            not_shown_count: Math.max(0, ranked.length - sliced.length),
            slice_size: sliceSize,
            slice_source: sliceSource,
            policy_revision: policy.revision,
            weights: policy.importanceWeights,
            explanation: `ranked ${ranked.length} solicitation(s), showing ${sliced.length}`,
            ...(rejected.length > 0 ? { rejected_values: rejected } : {}),
          },
        },
      });
    }

    case "uiFeedback": {
      await syncParticipationFromWal();
      // A complaint about the interface is the person's own row (`world_changed`, under their
      // key), not a gap this surface files under its own. Refused by name rather than ignored.
      if (pointer["complaint_kind"] !== undefined) {
        return c.json(
          {
            resolved: false,
            success: false,
            shape: type,
            error: "complaint_kind is not read: a complaint is a world_changed row written under the person's own key",
          },
          422,
        );
      }
      const panelId = optStr(pointer, "panel_id") ?? optStr(pointer, "panelId");
      if (!panelId) {
        return c.json(
          { resolved: false, success: false, shape: type, error: "panel_id required" },
          400,
        );
      }
      // response_id is REQUIRED: the store's idempotency (return the identical
      // prior record on a repeat, 409 on same-id-different-content) only
      // engages when the caller names its submission. Without it every re-POST
      // minted a fresh receipt id + timestamp — the 2026-09-21 lifecycle
      // audit's "repeated response produced a different receipt" finding. The
      // browser always sends one (crypto.randomUUID()); do NOT derive one by
      // hashing content — two humans giving the same answer must not collide.
      const responseId = optStr(pointer, "response_id");
      if (!responseId) {
        return c.json(
          { resolved: false, success: false, shape: type, error: "response_id required" },
          400,
        );
      }
      let entry;
      try {
        entry = recordFeedback({
        id: responseId,
        panelRevision: optNum(pointer, "panel_revision"),
        panelId,
        askId: optStr(pointer, "ask_id") ?? optStr(pointer, "askId"),
        value: pointer["value"],
        kind: feedbackKind(pointer),
        visibility: asVisibility(pointer["visibility"], "public"),
        ...callerStamp(caller),
        ...(() => {
          const kept = acceptedClassification(optStr(pointer, "classified_by"), optStr(pointer, "classified_phrase"));
          return kept ? { classifiedBy: kept } : {};
        })(),
      });
      } catch (error) {
        if (error instanceof ParticipationConflict) {
          return c.json({ resolved: false, success: false, error: error.message }, 409);
        }
        throw error;
      }
      await writeWalRow({ shape: "uiAnswer", response_id: entry.id, panel_id: entry.panelId, feedback: entry });
      return c.json({ resolved: true, success: true, shape: type, body: entry });
    }

    case "uiView_write": {
      await syncViewsFromWal();
      const region = pointer["region"];
      const run = runOf(pointer);
      const by = caller?.label ?? null;
      const named = (["entries", "default", "restore", "undo"] as const).filter((k) => pointer[k] !== undefined);
      const write = named.length > 1
        ? { ok: false as const, refusal: "bad_entry" as const, detail: `${named.join(" and ")}: a write names entries, default, restore or undo, one of them` }
        : pointer["default"] === true
          ? restoreView(region, 0, by, Date.now(), run)
          : pointer["restore"] !== undefined
            ? restoreView(region, pointer["restore"], by, Date.now(), run)
            : pointer["undo"] === true
              ? undoView(region, by, Date.now(), run)
              : writeView({ region, entries: pointer["entries"], faces: pointer["faces"], blocks: pointer["blocks"], limits: pointer["limits"], reports: pointer["reports"], note: pointer["note"] }, by, Date.now(), run);
      if (!write.ok) {
        const inForce = (VIEW_REGIONS as readonly unknown[]).includes(region) ? currentView(region as ViewRegion) : null;
        return c.json({ resolved: false, success: false, shape: type, refusal: write.refusal, error: `${write.refusal}: ${write.detail}`, ...(inForce ? { in_force: unnamePeople({ region: inForce.region, revision: inForce.revision, view: inForce }, null) } : {}) }, 422);
      }
      const walView = write.view.isDefault
        ? { ...write.view, entries: undefined, faces: undefined }
        : write.view;
      await writeWalRow({ shape: "uiViewState", region: write.view.region, revision: write.view.revision, view: walView });
      return c.json({ resolved: true, success: true, shape: type, body: { region: write.view.region, revision: write.view.revision, view: write.view } });
    }

    case "uiViewState":
    case "human_surface:ui_view": {
      await syncWalState();
      // What this surface looks like to a person, measured where it can be:
      // typography, the forms content was drawn in, and the questions rail
      // (how each kind is presented, who reads its answers, what people did).
      // A question writer reads this by shape before it asks.
      // With a region, only that region's view in force: what a writer of views reads before it
      // changes one. It answers as its own shape, flat (as fs_read answers fileContent), so the walk
      // keeps it as a row; nothing at its top level is a stored row's own (seq, writer).
      const named = pointer["region"];
      if (named !== undefined || type === "uiViewState") {
        if (!(VIEW_REGIONS as readonly unknown[]).includes(named)) {
          return c.json({ resolved: false, success: false, shape: type, refusal: "unknown_region", error: `unknown_region: regions: ${VIEW_REGIONS.join(", ")}` }, 422);
        }
        const view = currentView(named as ViewRegion);
        return c.json({ shape: "uiViewState", ...(unnamePeople({ region: view.region, revision: view.revision, view }, sessionOf(c.req.header("Cookie"))?.userId ?? null) as Record<string, unknown>) });
      }
      return c.json({ resolved: true, success: true, shape: type, body: unnamePeople(buildUiView(getRenderPolicy().tokenOverrides, await listedShapes()), sessionOf(c.req.header("Cookie"))?.userId ?? null) });
    }

    case "renderPolicy": {
      // A READ of the behaviour impulse. The surface fetches this every poll,
      // which is what makes the render decision a use-time lookup rather than a
      // build-time constant.
      return c.json({ resolved: true, success: true, shape: type, body: getRenderPolicy() });
    }

    case "renderPolicy_write": {
      // A WRITE. Anything that can author an impulse — the substrate, a human,
      // a future selection activity choosing between renderer arms — can change
      // how the surface renders, without a rebuild and without a deploy.
      const rawForms = optBody(pointer, "formByShape");
      const formByShape: Record<string, string> | undefined = rawForms
        ? Object.fromEntries(
            Object.entries(rawForms).filter(
              (e): e is [string, string] => typeof e[1] === "string",
            ),
          )
        : undefined;
      const maxPreview = pointer["maxPreviewChars"];
      const expanded = pointer["ledgerDefaultExpanded"];
      const rawTokens = optBody(pointer, "tokenOverrides");
      const tokenOverrides: Record<string, string> | undefined = rawTokens
        ? Object.fromEntries(
            Object.entries(rawTokens).filter(
              (e): e is [string, string] => typeof e[1] === "string",
            ),
          )
        : undefined;
      const rawPresentation = pointer["presentation"];
      const presentation =
        rawPresentation === "onepage" || rawPresentation === "stacked" ? rawPresentation : undefined;
      // Attribution. Accepted in both spellings because this vessel's own
      // callers write camelCase while substrate impulses are snake_cased, and a
      // caller whose key spelling is silently dropped is exactly the hollow
      // acceptance this route is being repaired for.
      const assignedBy = optStr(pointer, "assignedBy") ?? optStr(pointer, "assigned_by");
      const assignmentReason = optStr(pointer, "reason");
      // Everything this parser could not use, reported on BOTH outcomes below.
      const rejected: string[] = [];
      const importanceWeights = importanceWeightsPatch(pointer, rejected);
      const visibleSliceSize = visibleSliceSizePatch(pointer, rejected);
      const recheck = recheckPatch(pointer["recheck"], rejected);
      const limits = LIMITS.patch(pointer["limits"], rejected);
      const timeouts = TIMEOUTS.patch(pointer["timeouts"], rejected);
      const write = writeRenderPolicy({
        ...(tokenOverrides ? { tokenOverrides } : {}),
        ...(formByShape ? { formByShape } : {}),
        ...(presentation ? { presentation } : {}),
        ...(typeof maxPreview === "number" || maxPreview === null
          ? { maxPreviewChars: maxPreview as number | null }
          : {}),
        ...(typeof expanded === "boolean" ? { ledgerDefaultExpanded: expanded } : {}),
        ...(importanceWeights ? { importanceWeights } : {}),
        ...(visibleSliceSize !== undefined ? { visibleSliceSize } : {}),
        ...(recheck ? { recheck } : {}),
        ...(limits ? { limits } : {}),
        ...(timeouts ? { timeouts } : {}),
        ...(typeof pointer["note"] === "string" ? { note: pointer["note"] as string } : {}),
        ...(assignedBy ? { assignedBy } : {}),
        ...(assignmentReason ? { reason: assignmentReason } : {}),
      });
      if (!write.changed) {
        // REFUSAL, not a 200 with a bumped revision. The caller is told what was
        // not read (`unread_keys`) as well as what this route does read, because
        // the whole defect being repaired here is a payload silently ignored: a
        // pointer that nests its fields under `policy` used to return 200 while
        // recording nothing, which is indistinguishable from success.
        const unread = Object.keys(pointer).filter(
          (k) =>
            k !== "type" &&
            k !== "assigned_by" &&
            k !== "importance_weights" &&
            k !== "visible_slice_size" &&
            !(RENDER_POLICY_PATCH_KEYS as readonly string[]).includes(k),
        );
        return c.json(
          {
            resolved: false,
            success: false,
            shape: type,
            applied: false,
            error: write.refusal?.reason ?? "this write moved no field",
            accepted_keys: write.refusal?.acceptedKeys ?? RENDER_POLICY_PATCH_KEYS,
            unread_keys: unread,
            // A value this route READ but could not use is not the same thing as
            // a key it never reads; collapsing the two would tell a learner its
            // weights were an unknown field when in fact one entry was junk.
            rejected_values: rejected,
            policy_revision: write.policy.revision,
            policy: write.policy,
          },
          422,
        );
      }
      return c.json({
        resolved: true,
        success: true,
        shape: type,
        body: write.policy,
        changed_fields: write.changedFields,
        // Reported on the SUCCESS path too: a partially-read weight table that
        // still moved a field is applied-but-partial, and that must not be
        // invisible under a green result.
        ...(rejected.length > 0 ? { rejected_values: rejected, partial: true } : {}),
      });
    }

    default:
      // If this line stops compiling, DISCOVERY_SHAPES gained a shape with no
      // case above — the invariant, enforced by the typechecker.
      assertExhaustive(type);
      return c.json(
        {
          resolved: false,
          success: false,
          error: `unhandled shape '${String(type)}'`,
          supported_shapes: DISCOVERY_SHAPES,
        },
        400,
      );
  }
});

export default impulsesRouter;
