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

export const CATALOG_ID = "human-surface.v1";
export const PRIMITIVE_TYPES = ["Stack", "Row", "Card", "Heading", "Text", "Mark", "Fold", "List", "Link", "PageFrame"] as const;
export type PrimitiveType = (typeof PRIMITIVE_TYPES)[number];

type Plain = string | number | boolean;
export type ReportPointer = Readonly<Record<string, Plain | Readonly<Record<string, Plain>>>> & { readonly type: string };
export type MarkBinding = { readonly field: string; readonly states: Readonly<Record<string, string>>; readonly label?: string; readonly absent?: { readonly state: string; readonly label: string } };
export type GradedRead = { readonly pointer: ReportPointer };
export type PathBinding = { readonly path: string };
export type ViewReads = Readonly<Record<string, ReportPointer>>;

export type A2uiComponent = {
  readonly id: string;
  readonly component: PrimitiveType;
  readonly children?: readonly string[];
  readonly text?: string | PathBinding;
  readonly words?: readonly string[];
  readonly level?: 1 | 2 | 3;
  readonly gap?: "sm" | "md" | "lg";
  readonly open?: boolean;
  readonly summary?: string | PathBinding;
  readonly count?: PathBinding;
  readonly data?: PathBinding;
  readonly item?: string;
  readonly empty?: string;
  readonly hideWhenEmpty?: boolean;
  readonly show?: number;
  readonly newest?: boolean;
  readonly judge?: JudgeKind;
  readonly about?: boolean;
  readonly question?: boolean;
  readonly mark?: MarkBinding;
  readonly marks?: readonly MarkBinding[];
  readonly pointer?: ReportPointer;
  readonly href?: string | PathBinding;
  readonly frameSource?: PathBinding;
};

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
  readonly hideWhenEmpty?: true;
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

const WALK_GRADES: GradedRead = { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "outcome" } };
const LAND_GRADES: GradedRead = { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "land_verdict" } };

const CHANGES_WAITING: ViewEntry = {
  pointer: { type: "record_read", shape: "person_wait" },
  form: "rows", show: 10, newest: true, title: "Changes waiting on you", hideWhenEmpty: true,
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
      { pointer: { type: "uiQuestion", open: true }, form: "questions", field: "questions", title: "Waiting on you", hideWhenEmpty: true },
      {
        pointer: { type: "record_read", shape: "gitDiff", where: { role: "walk" } }, form: "rows", show: 6, newest: true,
        title: "Pending diffs", words: ["repo", "diff"], judge: "land", graded: LAND_GRADES, hideWhenEmpty: true,
      },
      {
        pointer: { type: "record_read", shape: "world_changed", where: { role: "person" } }, form: "rows", show: 8, newest: true, title: "Threads", words: ["what"], about: true,
        empty: "No threads yet — ask a question or describe a task above.",
        marks: [{ field: "role", states: { person: "You", operator: "Operator" } }],
        thread: [
          { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "answer", where: { role: "described" } }, form: "rows", show: 1, newest: true, words: ["text"], judge: "outcome", graded: WALK_GRADES, about: true, hideWhenEmpty: true },
          { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "gitDiff", where: { role: "walk" } }, form: "rows", show: 1, newest: true, words: ["repo", "diff"], judge: "land", graded: LAND_GRADES, hideWhenEmpty: true },
          { pointer: { type: "record_read", root: ROW_BINDING, calls: "all", output: false }, form: "rows", show: 12, words: ["type", "state"], title: "Steps", folded: true, hideWhenEmpty: true },
        ],
      },
      {
        pointer: { type: "record_read", shape: "world_changed", where: { role: "detector" } }, form: "rows", show: 6, newest: true, title: "Background watches", words: ["what"], about: true, folded: true,
        marks: [{ field: "role", states: { detector: "Horizon" } }],
        thread: [
          { pointer: { type: "record_read", refs_to: ROW_BINDING, shape: "answer", where: { role: "described" } }, form: "rows", show: 1, newest: true, words: ["text"], judge: "outcome", graded: WALK_GRADES, about: true, hideWhenEmpty: true },
          { pointer: { type: "record_read", root: ROW_BINDING, calls: "all", output: false }, form: "rows", show: 12, words: ["type", "state"], title: "Steps", folded: true, hideWhenEmpty: true },
        ],
      },
      { pointer: { type: "record_read", shape: "request", where: { role: "described" } }, form: "rows", show: 10, newest: true, words: ["why", "none"], title: "Live planner trace", empty: "No planner decisions recorded yet." },
      {
        pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }, form: "rows", show: 12, newest: true,
        words: ["summary", "claim", "signature"],
        marks: [{ field: "severity", states: { critical: "Critical", high: "High", medium: "Open", low: "Low" } }],
        about: true, title: "Open problems",
      },
      { pointer: { type: "record_read", shape: "boundShape", latest_by: "shape_name" }, form: "rows", show: 12, newest: true, words: ["shape_name", "target", "description"], title: "Bound capabilities", folded: true },
      { pointer: { type: "record_read", shape: "activity_template" }, form: "rows", show: 12, newest: true, title: "Compiled habits", folded: true },
    ],
  },
};

export interface StoredView {
  id: string;
  region: ViewRegion;
  revision: number;
  catalogId: string;
  reads: ViewReads;
  components: readonly A2uiComponent[];
  entries: readonly ViewEntry[];
  faces: Faces;
  notDrawn: { id: string; refusal: string; detail: string } | null;
  writtenBy: string | null;
  writtenAt: number;
  undoOf: number | null;
  restoreOf: number | null;
  isDefault: boolean;
  isComponentView?: boolean;
}

const ALLOWED_READS = new Set<string>(VIEW_READS);
const ALLOWED_FORMS = new Set<string>(ENTRY_FORMS);
const ALLOWED_PRIMITIVES = new Set<string>(PRIMITIVE_TYPES);
const TEMPLATE_RE = /\{\{[\s\S]*?\}\}/;
const TEST_ORIGIN_RE = /^(__test|test_probe|probe_)/i;
const JSON_POINTER_RE = /^\/(?:[^~]|~0|~1)*$/;
const SCRIPT_MARKUP_RE = /<\s*script\b|javascript:|on[a-z]+\s*=/i;
const VIEW_WRITE_KEYS = new Set([
  "type", "call_id", "input_refs", "selection_ref", "vessel_id", "target_vessel_id", "client_claim",
  "region", "variant", "catalogId", "reads", "components", "entries", "faces", "action",
]);

function checkNoTemplateOrProbe(v: unknown, path = ""): { refusal: string; detail: string } | null {
  if (typeof v === "string") {
    if (TEMPLATE_RE.test(v)) return { refusal: "unrendered_template", detail: `${path || "value"} contains an unrendered template token` };
    if (SCRIPT_MARKUP_RE.test(v)) return { refusal: "unsafe_markup", detail: `${path || "value"} contains disallowed script or event handler markup` };
    return null;
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const hit = checkNoTemplateOrProbe(v[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (TEMPLATE_RE.test(k)) return { refusal: "unrendered_template", detail: `key '${k}' contains an unrendered template token` };
      if ((k === "id" || k === "variant" || k === "title") && typeof val === "string" && TEST_ORIGIN_RE.test(val.trim())) {
        return { refusal: "test_origin", detail: `${path ? `${path}.` : ""}${k} '${val}' has test/probe origin` };
      }
      const hit = checkNoTemplateOrProbe(val, path ? `${path}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

function isPathBinding(v: unknown): v is PathBinding {
  return Boolean(v && typeof v === "object" && !Array.isArray(v) && typeof (v as { path?: unknown }).path === "string");
}

export function entriesToA2ui(entries: readonly ViewEntry[]): { catalogId: string; reads: ViewReads; components: A2uiComponent[] } {
  const reads: Record<string, ReportPointer> = {};
  const components: A2uiComponent[] = [];
  const rootChildren: string[] = [];

  entries.forEach((e, idx) => {
    const readKey = `e${idx}`;
    reads[readKey] = e.pointer;
    const shape = e.pointer.type === "record_read" ? String(e.pointer.shape ?? "records") : e.pointer.type;
    const title = e.title ?? shape;
    const itemId = `item_${idx}`;
    const listId = `list_${idx}`;
    const secId = `sec_${idx}`;

    components.push({
      id: itemId,
      component: "Text",
      words: e.words,
      marks: e.marks,
      judge: e.judge,
      about: e.about,
      question: e.form === "questions",
    });
    components.push({
      id: listId,
      component: "List",
      data: { path: `/reads/${readKey}` },
      item: itemId,
      show: e.show,
      newest: e.newest,
      empty: e.empty,
      hideWhenEmpty: e.hideWhenEmpty,
    });
    if (e.folded) {
      components.push({
        id: secId,
        component: "Fold",
        summary: title,
        count: { path: `/reads/${readKey}` },
        open: false,
        children: [listId],
      });
    } else {
      const headId = `head_${idx}`;
      components.push({ id: headId, component: "Heading", level: 2, text: title, count: { path: `/reads/${readKey}` } });
      components.push({ id: secId, component: "Card", hideWhenEmpty: e.hideWhenEmpty, data: { path: `/reads/${readKey}` }, children: [headId, listId] });
    }
    rootChildren.push(secId);
  });

  components.unshift({ id: "root", component: "Stack", gap: "md", children: rootChildren });
  return { catalogId: CATALOG_ID, reads, components };
}

export function readsToSummaryEntries(reads: ViewReads, components: readonly A2uiComponent[]): ViewEntry[] {
  const foldedReads = new Set<string>();
  const byId = new Map(components.map((c) => [c.id, c]));
  const collectFolded = (id: string, inFold: boolean, seen = new Set<string>()): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const c = byId.get(id);
    if (!c) return;
    const nextFold = inFold || (c.component === "Fold" && c.open !== true);
    if (nextFold && c.data?.path.startsWith("/reads/")) {
      const key = c.data.path.slice("/reads/".length).split("/")[0];
      if (key) foldedReads.add(key);
    }
    for (const ch of c.children ?? []) collectFolded(ch, nextFold, seen);
  };
  const root = byId.get("root") ?? components[0];
  if (root) collectFolded(root.id, false);

  return Object.entries(reads).map(([k, pointer]) => ({
    pointer,
    form: pointer.type === "uiQuestion" ? "questions" : "rows",
    title: k,
    ...(foldedReads.has(k) ? { folded: true as const } : {}),
  }));
}

export function validateEntries(raw: unknown): { ok: true; entries: ViewEntry[] } | { ok: false; refusal: string; detail: string } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) return { ok: false, refusal: "entries", detail: "entries must be an array of 1 to 16 items" };
  const checkEntry = (item: unknown, path: string): { ok: false; refusal: string; detail: string } | null => {
    const e = item as Record<string, unknown> | null;
    if (!e || typeof e !== "object" || Array.isArray(e)) return { ok: false, refusal: "entry", detail: `${path} must be an object` };
    const p = e.pointer as Record<string, unknown> | null;
    if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.type !== "string" || !ALLOWED_READS.has(p.type)) {
      return { ok: false, refusal: "pointer", detail: `${path}.pointer.type must be one of ${VIEW_READS.join(", ")}` };
    }
    if (typeof e.form !== "string" || !ALLOWED_FORMS.has(e.form)) return { ok: false, refusal: "form", detail: `${path}.form must be one of ${ENTRY_FORMS.join(", ")}` };
    if (e.judge !== undefined) {
      const j = String(e.judge);
      const allowed = VERDICT_READERS.filter((r) => r.judge === j).map((r) => r.shape);
      const sh = p.type === "record_read" ? String(p.shape ?? "") : "";
      if (allowed.length === 0 || !allowed.includes(sh)) {
        return { ok: false, refusal: "judge", detail: `${path}.judge '${j}' is only read on shape ${allowed.length > 0 ? allowed.join(" or ") : "none"}, not '${sh || p.type}'` };
      }
    }
    if (e.thread !== undefined) {
      const ths = Array.isArray(e.thread) ? e.thread : [e.thread];
      for (let ti = 0; ti < ths.length; ti++) {
        const bad = checkEntry(ths[ti], `${path}.thread[${ti}]`);
        if (bad) return bad;
      }
    }
    return null;
  };
  for (let i = 0; i < raw.length; i++) {
    const bad = checkEntry(raw[i], `entries[${i}]`);
    if (bad) return bad;
  }
  return { ok: true, entries: raw as ViewEntry[] };
}

export function validateComponents(
  rawComponents: unknown,
  rawReads: unknown,
): { ok: true; components: A2uiComponent[]; reads: ViewReads } | { ok: false; refusal: string; detail: string } {
  if (!Array.isArray(rawComponents) || rawComponents.length === 0 || rawComponents.length > 64) {
    return { ok: false, refusal: "components", detail: "components must be a non-empty array of at most 64 primitives" };
  }
  const reads: Record<string, ReportPointer> = {};
  if (rawReads !== undefined) {
    if (!rawReads || typeof rawReads !== "object" || Array.isArray(rawReads)) {
      return { ok: false, refusal: "reads", detail: "reads must be a map of key to read pointer" };
    }
    for (const [k, v] of Object.entries(rawReads as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9_-]{1,48}$/.test(k)) return { ok: false, refusal: "reads", detail: `invalid reads key '${k}'` };
      const p = v as Record<string, unknown> | null;
      if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.type !== "string" || !ALLOWED_READS.has(p.type)) {
        return { ok: false, refusal: "pointer", detail: `reads.${k}.type must be one of ${VIEW_READS.join(", ")}` };
      }
      reads[k] = p as ReportPointer;
    }
  }
  const byId = new Map<string, A2uiComponent>();
  for (let i = 0; i < rawComponents.length; i++) {
    const c = rawComponents[i] as Record<string, unknown> | null;
    if (!c || typeof c !== "object" || Array.isArray(c)) {
      return { ok: false, refusal: "component", detail: `components[${i}] must be an object` };
    }
    if (typeof c.id !== "string" || !c.id.trim()) {
      return { ok: false, refusal: "component", detail: `components[${i}].id must be a non-empty string` };
    }
    if (byId.has(c.id)) {
      return { ok: false, refusal: "duplicate_id", detail: `duplicate component id '${c.id}'` };
    }
    if (typeof c.component !== "string" || !ALLOWED_PRIMITIVES.has(c.component)) {
      return { ok: false, refusal: "unknown_primitive", detail: `components[${i}].component '${String(c.component)}' is not in catalog ${CATALOG_ID}` };
    }
    for (const field of ["text", "summary", "count", "data", "href", "frameSource"] as const) {
      const val = c[field];
      if (isPathBinding(val)) {
        if (!JSON_POINTER_RE.test(val.path)) {
          return { ok: false, refusal: "invalid_binding", detail: `components[${i}].${field}.path '${val.path}' is not a valid RFC 6901 JSON Pointer` };
        }
        if (val.path.startsWith("/reads/")) {
          const rKey = val.path.slice("/reads/".length).split("/")[0] ?? "";
          if (!Object.hasOwn(reads, rKey)) {
            return { ok: false, refusal: "unresolved_binding", detail: `components[${i}].${field}.path references undeclared read '${rKey}'` };
          }
        }
      }
    }
    if (c.pointer !== undefined) {
      const p = c.pointer as Record<string, unknown> | null;
      if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.type !== "string" || !ALLOWED_READS.has(p.type)) {
        return { ok: false, refusal: "pointer", detail: `components[${i}].pointer.type must be one of ${VIEW_READS.join(", ")}` };
      }
    }
    byId.set(c.id, c as unknown as A2uiComponent);
  }
  for (const c of byId.values()) {
    for (const ch of c.children ?? []) {
      if (!byId.has(ch)) return { ok: false, refusal: "missing_child", detail: `component '${c.id}' references missing child '${ch}'` };
    }
    if (c.item !== undefined && !byId.has(c.item)) {
      return { ok: false, refusal: "missing_child", detail: `component '${c.id}' references missing item '${c.item}'` };
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const hasCycle = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    const node = byId.get(id);
    for (const next of [...(node?.children ?? []), ...(node?.item ? [node.item] : [])]) {
      if (hasCycle(next)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  for (const id of byId.keys()) {
    if (hasCycle(id)) return { ok: false, refusal: "cycle", detail: `component graph contains a cycle at '${id}'` };
  }
  return { ok: true, components: rawComponents as A2uiComponent[], reads };
}

const history = new Map<ViewRegion, StoredView[]>();
const invalidFallback = new Map<ViewRegion, { id: string; refusal: string; detail: string }>();

function defaultView(region: ViewRegion): StoredView {
  const d = DEFAULT_VIEWS[region];
  const a2ui = entriesToA2ui(d.entries);
  return {
    id: `${region}@0`, region, revision: 0, catalogId: a2ui.catalogId, reads: a2ui.reads, components: a2ui.components,
    entries: d.entries, faces: d.faces, notDrawn: invalidFallback.get(region) ?? null,
    writtenBy: null, writtenAt: 0, undoOf: null, restoreOf: null, isDefault: true, isComponentView: false,
  };
}

export function currentView(region: ViewRegion): StoredView {
  const list = history.get(region);
  const base = list && list.length > 0 ? list[list.length - 1]! : defaultView(region);
  const fb = invalidFallback.get(region) ?? base.notDrawn;
  return fb === base.notDrawn ? base : { ...base, notDrawn: fb };
}

export function clearViewsForTests(): void {
  history.clear();
  invalidFallback.clear();
}

export function recordInvalidLoadedView(region: ViewRegion, id: string, refusal: string, detail: string): void {
  invalidFallback.set(region, { id, refusal, detail });
}

export function loadViewRevision(v: StoredView): void {
  const list = history.get(v.region) ?? [];
  if (list.some((x) => x.revision === v.revision)) return;
  list.push(v);
  list.sort((a, b) => a.revision - b.revision);
  history.set(v.region, list);
  invalidFallback.delete(v.region);
}

export function applyViewWrite(body: Record<string, unknown>, writtenBy: string | null): { ok: true; view: StoredView } | { ok: false; status: number; refusal: string; detail: string } {
  const unknownKeys = Object.keys(body).filter((k) => !VIEW_WRITE_KEYS.has(k));
  if (unknownKeys.length > 0) {
    return { ok: false, status: 422, refusal: "unknown_field", detail: `unknown uiView_write fields: ${unknownKeys.join(", ")}` };
  }
  const bad = checkNoTemplateOrProbe(body);
  if (bad) return { ok: false, status: 422, refusal: bad.refusal, detail: bad.detail };

  const region = body.region as ViewRegion;
  if (!VIEW_REGIONS.includes(region)) return { ok: false, status: 400, refusal: "region", detail: `region must be one of ${VIEW_REGIONS.join(", ")}` };
  const cur = currentView(region);
  const nextRev = cur.revision + 1;

  if (body.action === "default") {
    const d = DEFAULT_VIEWS[region];
    const a2ui = entriesToA2ui(d.entries);
    const v: StoredView = {
      id: `${region}@${nextRev}`, region, revision: nextRev, catalogId: a2ui.catalogId, reads: a2ui.reads, components: a2ui.components,
      entries: d.entries, faces: d.faces, notDrawn: null, writtenBy, writtenAt: Date.now(),
      undoOf: null, restoreOf: 0, isDefault: true, isComponentView: false,
    };
    loadViewRevision(v);
    return { ok: true, view: v };
  }

  if (body.action === "undo") {
    const list = history.get(region) ?? [];
    const prev = list.length >= 2 ? list[list.length - 2]! : defaultView(region);
    if (list.length === 0) return { ok: false, status: 422, refusal: "nothing_to_undo", detail: "no previous view revision to restore" };
    const v: StoredView = {
      ...prev,
      id: `${region}@${nextRev}`,
      revision: nextRev,
      notDrawn: null,
      writtenBy,
      writtenAt: Date.now(),
      undoOf: cur.revision,
      restoreOf: prev.revision,
    };
    loadViewRevision(v);
    return { ok: true, view: v };
  }

  const faces = body.faces && typeof body.faces === "object" && !Array.isArray(body.faces) ? { ...DEFAULT_FACES, ...(body.faces as Faces) } : cur.faces;

  if (body.components !== undefined && body.entries === undefined) {
    if (body.catalogId !== undefined && body.catalogId !== CATALOG_ID) {
      return { ok: false, status: 422, refusal: "catalogId", detail: `catalogId must be '${CATALOG_ID}'` };
    }
    const val = validateComponents(body.components, body.reads);
    if (!val.ok) return { ok: false, status: 422, refusal: val.refusal, detail: val.detail };
    if (
      cur.isComponentView &&
      JSON.stringify(val.components) === JSON.stringify(cur.components) &&
      JSON.stringify(val.reads) === JSON.stringify(cur.reads) &&
      cur.notDrawn === null
    ) {
      return { ok: false, status: 422, refusal: "unchanged", detail: "components match the view already in force" };
    }
    const entries = readsToSummaryEntries(val.reads, val.components);
    const v: StoredView = {
      id: `${region}@${nextRev}`, region, revision: nextRev, catalogId: CATALOG_ID,
      reads: val.reads, components: val.components, entries, faces, notDrawn: null,
      writtenBy, writtenAt: Date.now(), undoOf: null, restoreOf: null, isDefault: false, isComponentView: true,
    };
    loadViewRevision(v);
    return { ok: true, view: v };
  }

  const val = validateEntries(body.entries);
  if (!val.ok) return { ok: false, status: 422, refusal: val.refusal, detail: val.detail };
  if (!cur.isComponentView && JSON.stringify(val.entries) === JSON.stringify(cur.entries) && cur.notDrawn === null) {
    return { ok: false, status: 422, refusal: "unchanged", detail: "entries match the view already in force" };
  }
  const a2ui = entriesToA2ui(val.entries);
  const v: StoredView = {
    id: `${region}@${nextRev}`, region, revision: nextRev, catalogId: a2ui.catalogId, reads: a2ui.reads, components: a2ui.components,
    entries: val.entries, faces, notDrawn: null, writtenBy, writtenAt: Date.now(), undoOf: null, restoreOf: null, isDefault: false, isComponentView: false,
  };
  loadViewRevision(v);
  return { ok: true, view: v };
}

export const VIEW_SHAPE_ANSWERS: Record<string, string> = {
  uiQuestion_write: "uiQuestion",
  uiQuestion: "uiQuestion",
  human_input: "uiAnswer",
  renderPolicy: "renderPolicy",
  renderPolicy_write: "renderPolicy",
  "human_surface:ui_view": "uiViewState",
  uiViewState: "uiViewState",
  uiView_write: "uiViewState",
  surface_watch: "surfaceWatchState",
};
export const VIEW_SHAPE_CHANGES: Record<string, string> = {
  uiQuestion_write: "uiQuestion",
  renderPolicy_write: "renderPolicy",
  uiView_write: "uiViewState",
};
export function viewShapeDescriptions(): Record<string, string> {
  return {
    uiQuestion_write: "Ask a person a question on the human surface (prompt required; optional id, choices).",
    uiQuestion: "Read open or specific questions currently presented on the human surface.",
    human_input: "Record a person's answer to an open uiQuestion (requires question_id and answer; person credential required).",
    renderPolicy: "Read the active human-surface renderPolicy (recheck interval, frame TTL, sessionMs, tokenOverrides).",
    renderPolicy_write: "Update, reset, or undo the human-surface renderPolicy (checked for ranges, template tokens, and known keys).",
    uiView_write: `Write, reset, or undo a landing view revision (region: "landing", either A2UI v0.9 components + reads under catalogId "${CATALOG_ID}" or entries: 1..8 {pointer, form, ...}, or action: "default"|"undo").`,
    uiViewState: "Read the active declarative view state (A2UI components, reads, entries, revision) for a surface region.",
    "human_surface:ui_view": "Read measured human-surface perception: active views, live entry_reads counts, WAL exposure and engagement, and UI bundle digest parity.",
    surface_watch: "Deterministic perceptual health check for human-surface-vessel: verifies :8310 bundle parity, live entry reads, open-gap visibility, and learned-shape coverage.",
  };
}
export function viewShapeInputs(): Record<string, unknown> {
  const personOrGap = [{ role: "person" }, { role: "owner" }, { shape: "gap" }];
  const watchScope = [{ shape: "arm" }, { shape: "gap" }, { role: "owner" }];
  return {
    uiQuestion_write: {
      type: "object", required: ["prompt"],
      "x-mutates": true,
      "x-requires-any": personOrGap,
      properties: {
        id: { type: "string", minLength: 1 },
        prompt: { type: "string", minLength: 1 },
        choices: { type: "array", items: { type: "string" } },
      },
    },
    uiQuestion: {
      type: "object",
      "x-pure-read": true,
      "x-introspection": true,
      "x-requires-any": personOrGap,
      properties: {
        id: { type: "string" },
        question_id: { type: "string" },
        open: { type: "boolean" },
      },
    },
    human_input: {
      type: "object", required: ["question_id", "answer"],
      "x-mutates": true,
      "x-requires-any": personOrGap,
      properties: {
        question_id: { type: "string", minLength: 1 },
        answer: { type: "string" },
      },
    },
    renderPolicy: { type: "object", "x-pure-read": true, "x-introspection": true, "x-requires-any": personOrGap, properties: {} },
    renderPolicy_write: {
      type: "object",
      "x-mutates": true,
      "x-requires-any": personOrGap,
      properties: {
        action: { type: "string", enum: ["undo", "default"] },
        policy: { type: "object" },
        recheck: { type: "object", properties: { intervalMs: { type: "number" }, frameTtlMs: { type: "number" } } },
        sessionMs: { type: "number" },
        tokenOverrides: { type: "object" },
      },
    },
    uiView_write: {
      type: "object", required: ["region"],
      "x-mutates": true,
      "x-requires-any": personOrGap,
      properties: {
        region: { type: "string", enum: [...VIEW_REGIONS] },
        action: { type: "string", enum: ["default", "undo"] },
        catalogId: { type: "string", enum: [CATALOG_ID] },
        reads: { type: "object" },
        components: { type: "array", minItems: 1, maxItems: 64, items: { type: "object", required: ["id", "component"] } },
        entries: { type: "array", minItems: 1, maxItems: 8, items: { type: "object", required: ["pointer", "form"] } },
        faces: { type: "object" },
      },
    },
    "human_surface:ui_view": { type: "object", "x-pure-read": true, "x-introspection": true, "x-requires-any": personOrGap, properties: {} },
    uiViewState: { type: "object", "x-pure-read": true, "x-introspection": true, "x-requires-any": personOrGap, properties: { region: { type: "string", enum: [...VIEW_REGIONS] } } },
    surface_watch: { type: "object", "x-introspection": true, "x-mutates": true, "x-requires-any": watchScope, properties: { write: { type: "boolean" } } },
  };
}
