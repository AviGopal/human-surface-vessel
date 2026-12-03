export const VIEW_REGIONS = ["landing"] as const;
export type ViewRegion = (typeof VIEW_REGIONS)[number];
export const VIEW_READS = ["record_read", "uiQuestion"] as const;
export const ENTRY_FORMS = ["fields", "rows", "questions"] as const;
export type EntryForm = (typeof ENTRY_FORMS)[number];
export const JUDGE_KINDS = ["outcome", "land"] as const;
export type JudgeKind = (typeof JUDGE_KINDS)[number];
export const ROW_BINDING = "$row";
export const FACES = ["serif", "sans", "mono"] as const;
export type Face = (typeof FACES)[number];
export type Faces = Readonly<Record<string, Face>>;
export const DEFAULT_FACES: Faces = { person: "serif", walk: "sans", described: "sans", owner: "sans", operator: "sans", detector: "mono", records: "mono" };

type Plain = string | number | boolean;
export type ReportPointer = Readonly<Record<string, Plain | Readonly<Record<string, Plain>>>> & { readonly type: string };
export type MarkBinding = { readonly field: string; readonly states: Readonly<Record<string, string>>; readonly label?: string; readonly absent?: { readonly state: string; readonly label: string } };
export type GradedRead = { readonly pointer: ReportPointer };
export type ViewEntry = {
  readonly pointer: ReportPointer;
  readonly form: EntryForm;
  readonly title?: string;
  readonly field?: string;
  readonly show?: number;
  readonly judge?: JudgeKind;
  readonly empty?: string;
  readonly note?: string;
  readonly words?: readonly string[];
  readonly marks?: readonly MarkBinding[];
  readonly thread?: ViewEntry | readonly ViewEntry[];
  readonly newest?: true;
  readonly folded?: true;
  readonly strip?: { readonly hours: number };
  readonly graded?: GradedRead;
  readonly about?: true;
};
export type VerdictReader = { readonly judge: JudgeKind; readonly shape: string; readonly read_by: string; readonly needs: Readonly<Record<string, Plain>>; readonly after: "standing" | "gap" | "record" };
export const VERDICT_READERS: readonly VerdictReader[] = [
  { judge: "outcome", shape: "answer", read_by: "records fold", needs: { role: "described" }, after: "standing" },
  { judge: "outcome", shape: "gap", read_by: "gap release", needs: { waits_for: "person" }, after: "gap" },
  { judge: "land", shape: "gitDiff", read_by: "git_land", needs: { role: "walk" }, after: "record" },
];

const DAY = { hours: 24 } as const;
const WALK_GRADES: GradedRead = { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "outcome", where: { role: "described" } } };
const LAND_GRADES: GradedRead = { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "land_verdict", where: { role: "described" } } };

const CHANGES_WAITING: ViewEntry = {
  pointer: { type: "record_read", shape: "person_wait" },
  form: "rows", show: 10, newest: true, title: "Changes waiting on you",
  thread: [
    { pointer: { type: "record_read", where: { id: "$row.root" } }, form: "rows", show: 1, words: ["what", "claim", "summary"] },
    {
      pointer: { type: "record_read", refs_to: "$row.root", shape: "gitDiff", where: { role: "walk", tree: "$row.tree" } },
      form: "rows", show: 1, newest: true, words: ["repo", "diff"], judge: "land", graded: LAND_GRADES, empty: "Not checked yet: no change to grade.",
    },
  ],
};
export const PAGE_ENTRIES: readonly ViewEntry[] = [CHANGES_WAITING];

export const DEFAULT_VIEWS: Record<ViewRegion, { entries: readonly ViewEntry[]; faces: Faces }> = {
  landing: {
    faces: DEFAULT_FACES,
    entries: [
      { pointer: { type: "uiQuestion", open: true }, form: "questions", field: "questions", title: "Waiting on you" },
      { pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }, form: "rows", show: 6, newest: true, words: ["claim", "summary", "signature"], judge: "outcome", title: "Open problems" },
      {
        pointer: { type: "record_read", shape: "world_changed" }, form: "rows", show: 3, newest: true, title: "Asked of me", words: ["what"], about: true,
        thread: [
          { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "answer", where: { role: "described" } }, form: "rows", show: 1, newest: true, words: ["text"], judge: "outcome", graded: WALK_GRADES },
          { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "gitDiff", where: { role: "walk" } }, form: "rows", show: 1, newest: true, words: ["repo", "diff"], judge: "land", graded: LAND_GRADES },
          { pointer: { type: "record_read", root: ROW_BINDING, calls: "all", output: false }, form: "rows", show: 12, words: ["type", "state"], title: "What I did", folded: true },
        ],
      },
      { pointer: { type: "record_read", shape: "answer", where: { role: "described" } }, form: "rows", show: 10, newest: true, judge: "outcome", graded: WALK_GRADES, title: "My answers", words: ["text"], folded: true, strip: DAY },
      { pointer: { type: "record_read", shape: "outcome" }, form: "rows", show: 10, newest: true, title: "Outcomes", words: ["r"], folded: true, strip: DAY },
    ],
  },
};

export interface StoredView {
  id: string;
  region: ViewRegion;
  revision: number;
  entries: readonly ViewEntry[];
  faces: Faces;
  notDrawn: { id: string; refusal: string; detail: string } | null;
  writtenBy: string | null;
  writtenAt: number;
  undoOf: number | null;
  restoreOf: number | null;
  isDefault: boolean;
}

const history = new Map<ViewRegion, StoredView[]>();
function defaultView(region: ViewRegion): StoredView {
  const d = DEFAULT_VIEWS[region];
  return { id: `${region}@0`, region, revision: 0, entries: d.entries, faces: d.faces, notDrawn: null, writtenBy: null, writtenAt: 0, undoOf: null, restoreOf: null, isDefault: true };
}
export function currentView(region: ViewRegion): StoredView {
  const list = history.get(region);
  return list && list.length > 0 ? list[list.length - 1]! : defaultView(region);
}
export function clearViewsForTests(): void { history.clear(); }

const ALLOWED_READS = new Set<string>(VIEW_READS);
const ALLOWED_FORMS = new Set<string>(ENTRY_FORMS);
export function validateEntries(raw: unknown): { ok: true; entries: ViewEntry[] } | { ok: false; refusal: string; detail: string } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) return { ok: false, refusal: "entries", detail: "entries must be an array of 1 to 8 items" };
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i] as Record<string, unknown> | null;
    if (!e || typeof e !== "object" || Array.isArray(e)) return { ok: false, refusal: "entry", detail: `entries[${i}] must be an object` };
    const p = e.pointer as Record<string, unknown> | null;
    if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.type !== "string" || !ALLOWED_READS.has(p.type)) {
      return { ok: false, refusal: "pointer", detail: `entries[${i}].pointer.type must be one of ${VIEW_READS.join(", ")}` };
    }
    if (typeof e.form !== "string" || !ALLOWED_FORMS.has(e.form)) return { ok: false, refusal: "form", detail: `entries[${i}].form must be one of ${ENTRY_FORMS.join(", ")}` };
  }
  return { ok: true, entries: raw as ViewEntry[] };
}

export function loadViewRevision(v: StoredView): void {
  const list = history.get(v.region) ?? [];
  if (list.some((x) => x.revision === v.revision)) return;
  list.push(v);
  list.sort((a, b) => a.revision - b.revision);
  history.set(v.region, list);
}

export function applyViewWrite(body: Record<string, unknown>, writtenBy: string | null): { ok: true; view: StoredView } | { ok: false; status: number; refusal: string; detail: string } {
  const region = body.region as ViewRegion;
  if (!VIEW_REGIONS.includes(region)) return { ok: false, status: 400, refusal: "region", detail: `region must be one of ${VIEW_REGIONS.join(", ")}` };
  const cur = currentView(region);
  const nextRev = cur.revision + 1;
  if (body.action === "default") {
    const d = DEFAULT_VIEWS[region];
    const v: StoredView = { id: `${region}@${nextRev}`, region, revision: nextRev, entries: d.entries, faces: d.faces, notDrawn: null, writtenBy, writtenAt: Date.now(), undoOf: null, restoreOf: 0, isDefault: true };
    loadViewRevision(v);
    return { ok: true, view: v };
  }
  const val = validateEntries(body.entries);
  if (!val.ok) return { ok: false, status: 422, refusal: val.refusal, detail: val.detail };
  if (JSON.stringify(val.entries) === JSON.stringify(cur.entries) && cur.notDrawn === null) {
    return { ok: false, status: 422, refusal: "unchanged", detail: "entries match the view already in force" };
  }
  const faces = body.faces && typeof body.faces === "object" && !Array.isArray(body.faces) ? { ...DEFAULT_FACES, ...(body.faces as Faces) } : cur.faces;
  const v: StoredView = { id: `${region}@${nextRev}`, region, revision: nextRev, entries: val.entries, faces, notDrawn: null, writtenBy, writtenAt: Date.now(), undoOf: null, restoreOf: null, isDefault: false };
  loadViewRevision(v);
  return { ok: true, view: v };
}

export const VIEW_SHAPE_ANSWERS: Record<string, string> = {
  "human_surface:ui_view": "uiViewState",
  uiViewState: "uiViewState",
  uiView_write: "uiViewState",
  surface_watch: "surfaceWatchState",
};
export const VIEW_SHAPE_CHANGES: Record<string, string> = { uiView_write: "uiViewState" };
export function viewShapeDescriptions(): Record<string, string> {
  return {
    uiView_write: `Write a landing view revision (region: "landing", entries: 1..8 {pointer: {type: "record_read"|"uiQuestion", ...}, form: "rows"|"fields"|"questions", title?, show?, words?, folded?, newest?, judge?, strip?}).`,
    "human_surface:ui_view": "Read measured human-surface perception: active views, live entry_reads counts, WAL exposure and engagement, and UI bundle digest parity.",
    surface_watch: "Deterministic perceptual health check for human-surface-vessel: verifies :8310 bundle parity, live entry reads, open-gap visibility, and learned-shape coverage.",
  };
}
export function viewShapeInputs(): Record<string, unknown> {
  return {
    uiView_write: {
      type: "object", required: ["region"],
      properties: {
        region: { type: "string", enum: [...VIEW_REGIONS] },
        action: { type: "string", enum: ["default"] },
        entries: { type: "array", minItems: 1, maxItems: 8, items: { type: "object", required: ["pointer", "form"] } },
        faces: { type: "object" },
      },
    },
    "human_surface:ui_view": { type: "object", properties: {} },
    uiViewState: { type: "object", properties: { region: { type: "string", enum: [...VIEW_REGIONS] } } },
    surface_watch: { type: "object", properties: { write: { type: "boolean" } } },
  };
}
