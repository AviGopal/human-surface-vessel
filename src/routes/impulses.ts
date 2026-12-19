import { Hono } from "hono";
import { DISCOVERY_SHAPES, VESSEL_ID } from "../config.ts";
import { applyRenderPolicyWrite, emit, getQuestion, getRenderPolicy, listQuestions, recordAnswer, setRenderPolicy, upsertQuestion } from "../store.ts";
import { applyViewWrite, CATALOG_ID, currentView, entriesToA2ui, loadViewRevision, readsToSummaryEntries, recordInvalidLoadedView, validateComponents, validateEntries, VIEW_REGIONS, type StoredView, type ViewRegion } from "../ui-views.ts";
import { buildUiViewAsync, resolveDiscovery, unwrapRows } from "../ui-view.ts";
import { runSurfaceWatch } from "../surface-watch.ts";
import { admittedCaller, requireCaller } from "../inbound-auth.ts";

export const impulsesRouter = new Hono();

async function writeWal(
  row: Record<string, unknown>,
  role = "operator",
  authOverride?: string,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  return resolveDiscovery({ type: "record_write", row: { input_refs: [], ...row }, writer: VESSEL_ID, role }, authOverride);
}

export async function syncViewsFromWal(): Promise<void> {
  const res = await resolveDiscovery({ type: "record_read", shape: "uiViewState" });
  if (!res.ok) return;
  for (const r of unwrapRows(res.body)) {
    const region = r.region as ViewRegion;
    if (!VIEW_REGIONS.includes(region)) continue;
    const rev = Number(r.revision ?? 0);
    if (!Number.isInteger(rev) || rev < 0) continue;
    const vid = typeof r.id === "string" && r.id.includes("@") ? r.id : `${region}@${rev}`;
    const faces = (r.faces && typeof r.faces === "object" ? r.faces : {}) as StoredView["faces"];
    const baseMeta = {
      id: vid,
      region,
      revision: rev,
      faces,
      notDrawn: (r.not_drawn ?? r.notDrawn ?? null) as StoredView["notDrawn"],
      writtenBy: typeof r.written_by === "string" ? r.written_by : typeof r.writer === "string" ? r.writer : null,
      writtenAt: typeof r.written_at === "number" ? r.written_at : Date.parse(String(r.t ?? "")) || Date.now(),
      undoOf: typeof r.undo_of === "number" ? r.undo_of : null,
      restoreOf: typeof r.restore_of === "number" ? r.restore_of : null,
      isDefault: r.is_default === true,
    };
    if (r.is_component_view === true || (Array.isArray(r.components) && !Array.isArray(r.entries))) {
      const val = validateComponents(r.components, r.reads);
      if (!val.ok) {
        recordInvalidLoadedView(region, vid, val.refusal, val.detail);
        continue;
      }
      loadViewRevision({
        ...baseMeta,
        catalogId: typeof r.catalogId === "string" ? r.catalogId : CATALOG_ID,
        reads: val.reads,
        components: val.components,
        entries: readsToSummaryEntries(val.reads, val.components),
        isComponentView: true,
      });
      continue;
    }
    if (!Array.isArray(r.entries)) continue;
    const val = validateEntries(r.entries);
    if (!val.ok) {
      recordInvalidLoadedView(region, vid, val.refusal, val.detail);
      continue;
    }
    const a2ui = entriesToA2ui(val.entries);
    loadViewRevision({
      ...baseMeta,
      catalogId: a2ui.catalogId,
      reads: a2ui.reads,
      components: a2ui.components,
      entries: val.entries,
      isComponentView: false,
    });
  }
}

export async function syncWalState(): Promise<void> {
  await syncViewsFromWal();
  const [qRes, aRes, pRes] = await Promise.all([
    resolveDiscovery({ type: "record_read", shape: "uiQuestion" }),
    resolveDiscovery({ type: "record_read", shape: "uiAnswer" }),
    resolveDiscovery({ type: "record_read", shape: "renderPolicy" }),
  ]);
  for (const r of unwrapRows(qRes.body)) {
    if (typeof r.question_id === "string" && typeof r.prompt === "string") {
      upsertQuestion({ id: r.question_id, prompt: r.prompt, choices: Array.isArray(r.choices) ? r.choices.map(String) : undefined, open: r.open !== false, createdAt: Date.parse(String(r.t ?? "")) || Date.now() });
    }
  }
  for (const r of unwrapRows(aRes.body)) {
    if (typeof r.question_id === "string") recordAnswer(r.question_id, r.answer, Date.parse(String(r.t ?? "")) || Date.now());
  }
  const latestPol = unwrapRows(pRes.body).at(-1);
  if (latestPol && typeof latestPol.policy === "object" && latestPol.policy !== null) setRenderPolicy(latestPol.policy as Record<string, unknown>);
}

function extractPointer(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const raw = (b.impulse as Record<string, unknown> | undefined)?.pointer ?? b.pointer ?? b;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

impulsesRouter.post("/resolve", requireCaller("/v2/impulses/resolve"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const pointer = extractPointer(body);
  if (!pointer || typeof pointer.type !== "string") return c.json({ error: "Missing pointer.type" }, 400);
  const type = pointer.type;
  const caller = admittedCaller(c);

  switch (type) {
    case "uiQuestion": {
      const id = typeof pointer.id === "string" ? pointer.id : typeof pointer.question_id === "string" ? pointer.question_id : "";
      if (id) {
        const q = getQuestion(id);
        return q ? c.json({ resolved: true, shape: "uiQuestion", question: q }) : c.json({ error: "not_found" }, 404);
      }
      const open = typeof pointer.open === "boolean" ? pointer.open : undefined;
      return c.json({ resolved: true, shape: "uiQuestion", questions: listQuestions(open) });
    }
    case "uiQuestion_write": {
      const prompt = typeof pointer.prompt === "string" ? pointer.prompt.trim() : "";
      if (!prompt || /\{\{.*\}\}/.test(prompt)) return c.json({ error: "prompt is required and must not contain template placeholders" }, 422);
      const id = typeof pointer.id === "string" && pointer.id.trim() ? pointer.id.trim() : `q-${crypto.randomUUID().slice(0, 8)}`;
      const choices = Array.isArray(pointer.choices) ? pointer.choices.map(String) : undefined;
      const q = upsertQuestion({ id, prompt, choices, open: true });
      await writeWal({ shape: "uiQuestion", question_id: q.id, prompt: q.prompt, ...(choices ? { choices } : {}), open: true });
      return c.json({ resolved: true, shape: "uiQuestion", question: q });
    }
    case "human_input": {
      const id = typeof pointer.question_id === "string" ? pointer.question_id : typeof pointer.id === "string" ? pointer.id : "";
      const answer = pointer.answer ?? pointer.value;
      if (!id || answer === undefined) return c.json({ error: "question_id and answer are required" }, 422);
      if (!getQuestion(id)) return c.json({ error: "question not found" }, 404);
      const inboundAuth = c.req.header("authorization") ?? undefined;
      // Provenance: cite the uiQuestion WAL row this answer answers so the
      // uiAnswer links into the asking episode instead of floating rootless.
      let qRef: string | undefined;
      const qRead = await resolveDiscovery({ type: "record_read", shape: "uiQuestion", where: { question_id: id }, limit: 1 });
      if (qRead.ok) {
        const rid = unwrapRows(qRead.body).at(-1)?.id;
        if (typeof rid === "string") qRef = rid;
      }
      const walRes = await writeWal({ shape: "uiAnswer", question_id: id, answer, ...(qRef ? { input_refs: [qRef] } : {}) }, "person", inboundAuth);
      if (walRes.status === 401 || walRes.status === 403) {
        return c.json({ error: "person_credential_required", detail: walRes.body }, walRes.status as 403);
      }
      const q = recordAnswer(id, answer);
      // Demand: uiAnswer alone is not an active ask root, so a person answering
      // a uiQuestion wakes 0 episodes. Emit a world_changed demand linked to
      // the answered question so the walk wakes when a person answers.
      await writeWal({ shape: "world_changed", what: `person answered uiQuestion ${id}`, question_id: id, ...(qRef ? { input_refs: [qRef] } : {}) }, "person", inboundAuth);
      return c.json({ resolved: true, shape: "uiAnswer", question: q });
    }
    case "renderPolicy":
      return c.json({ resolved: true, shape: "renderPolicy", policy: getRenderPolicy() });
    case "renderPolicy_write": {
      const res = applyRenderPolicyWrite(pointer);
      if (!res.ok) return c.json({ error: res.detail, refusal: res.refusal }, 422);
      await writeWal({ shape: "renderPolicy", policy: res.policy, written_by: caller?.label ?? VESSEL_ID });
      return c.json({ resolved: true, shape: "renderPolicy", policy: res.policy });
    }
    case "human_surface:ui_view": {
      await syncViewsFromWal();
      return c.json({ resolved: true, success: true, shape: "human_surface:ui_view", body: await buildUiViewAsync() });
    }
    case "uiViewState": {
      await syncViewsFromWal();
      const region = (typeof pointer.region === "string" ? pointer.region : "landing") as ViewRegion;
      if (!VIEW_REGIONS.includes(region)) return c.json({ error: `unknown region ${region}` }, 400);
      const v = currentView(region);
      return c.json({ resolved: true, shape: "uiViewState", ...v, not_drawn: v.notDrawn, written_by: v.writtenBy, written_at: v.writtenAt, undo_of: v.undoOf, restore_of: v.restoreOf, is_default: v.isDefault, is_component_view: v.isComponentView === true });
    }
    case "uiView_write": {
      await syncViewsFromWal();
      const res = applyViewWrite(pointer, caller?.label ?? VESSEL_ID);
      if (!res.ok) return c.json({ error: res.detail, refusal: res.refusal }, res.status as 422);
      const v = res.view;
      const selRef = typeof pointer.selection_ref === "string" && pointer.selection_ref ? pointer.selection_ref : undefined;
      const inputRefs = Array.isArray(pointer.input_refs)
        ? [...new Set(pointer.input_refs.filter((x): x is string => typeof x === "string" && x.length > 0))]
        : undefined;
      await writeWal({ shape: "uiViewState", region: v.region, revision: v.revision, catalogId: v.catalogId, reads: v.reads, components: v.components, entries: v.entries, faces: v.faces, not_drawn: v.notDrawn, written_by: v.writtenBy, written_at: v.writtenAt, undo_of: v.undoOf, restore_of: v.restoreOf, is_default: v.isDefault, is_component_view: v.isComponentView === true, ...(selRef ? { selection_ref: selRef } : {}), ...(inputRefs && inputRefs.length > 0 ? { input_refs: inputRefs } : {}) });
      emit("view", { id: v.id, region: v.region, revision: v.revision });
      return c.json({ resolved: true, shape: "uiViewState", ...v, not_drawn: v.notDrawn, written_by: v.writtenBy, written_at: v.writtenAt, undo_of: v.undoOf, restore_of: v.restoreOf, is_default: v.isDefault, is_component_view: v.isComponentView === true });
    }
    case "surface_watch": {
      await syncViewsFromWal();
      const out = await runSurfaceWatch(pointer);
      return c.json(out.body, out.status as 200);
    }
    default:
      return c.json({ error: `Unsupported shape: ${type}`, supported: [...DISCOVERY_SHAPES] }, 400);
  }
});
