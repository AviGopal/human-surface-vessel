import { resolve } from "node:path";
import { PORT, VESSEL_ID } from "./config.ts";
import { buildUiViewAsync, bundleStatus, resolveDiscovery, unwrapRows } from "./ui-view.ts";

const UI_DIR = resolve(import.meta.dir, "../ui");
export const SURFACE_GAP_ID = "surface:perception:landing";

export async function ensureUiBundleFresh(): Promise<boolean> {
  const st = bundleStatus();
  if (st.matches_source) return true;
  try {
    const proc = Bun.spawn(["bun", "run", "build"], { cwd: UI_DIR, stdout: "pipe", stderr: "pipe" });
    const code = await proc.exited;
    return code === 0 && bundleStatus().matches_source;
  } catch { return false; }
}

export async function writeDetectorRow(row: Record<string, unknown>, resolveFn = resolveDiscovery): Promise<boolean> {
  const r = await resolveFn({ type: "record_write", row: { input_refs: [], ...row }, writer: VESSEL_ID, role: "detector" });
  return r.ok;
}

export async function runSurfaceWatch(
  pointer: Record<string, unknown> = {},
  deps?: { resolveFn?: typeof resolveDiscovery; fetchFn?: typeof fetch; bundleCheck?: typeof bundleStatus },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const resolveFn = deps?.resolveFn ?? resolveDiscovery;
  const fetchFn = deps?.fetchFn ?? fetch;
  const doWrite = pointer.write !== false;

  const report = await buildUiViewAsync(resolveFn);
  const bundle = deps?.bundleCheck ? deps.bundleCheck() : report.bundle;
  const issues: string[] = [];

  if (!bundle.matches_source) issues.push("ui_bundle_stale_source_digest");
  try {
    const hr = await fetchFn(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(4000) });
    const html = hr.ok ? await hr.text() : "";
    const hasCsp = Boolean(hr.headers.get("content-security-policy"));
    const m = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
    if (!hr.ok || !hasCsp || !m) issues.push("surface_html_or_csp_invalid");
    else {
      const ar = await fetchFn(`http://127.0.0.1:${PORT}${m[1]}`, { signal: AbortSignal.timeout(4000) });
      if (!ar.ok) issues.push(`surface_asset_status_${ar.status}`);
    }
  } catch {
    issues.push("surface_http_unreachable");
  }

  const landing = report.views.landing;
  if (landing?.not_drawn) issues.push(`view_not_drawn:${landing.not_drawn.refusal}`);
  if (landing?.reads && landing.components && Object.keys(landing.reads).length > 0 && landing.components.length > 0) {
    const compJson = JSON.stringify(landing.components);
    for (const key of Object.keys(landing.reads)) {
      if (!compJson.includes(`/reads/${key}`)) issues.push(`unbound_view_read:${key}`);
    }
  }
  for (const er of report.entry_reads) if (!er.ok) issues.push(`broken_entry_read:${er.shape}`);
  for (const e of landing?.entries ?? []) {
    if (Array.isArray(e.words) && e.words.length > 0 && e.words.every((w) => w === "id")) {
      const sh = e.pointer.type === "record_read" ? String(e.pointer.shape ?? "record_read") : e.pointer.type;
      issues.push(`opaque_id_only_entry:${sh}`);
    }
  }

  const [openGapsRes, boundRes, tplRes, allGapsRes, schemaRes] = await Promise.all([
    resolveFn({ type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }),
    resolveFn({ type: "record_read", shape: "boundShape", latest_by: "shape_name" }),
    resolveFn({ type: "record_read", shape: "activity_template" }),
    resolveFn({ type: "record_read", shape: "gap", stored: true }),
    resolveFn({ type: "record_read", shape: "shape_schema" }),
  ]);

  const openGaps = unwrapRows(openGapsRes.body).filter((g) => g.gap_id !== SURFACE_GAP_ID);
  const gapEntry = report.entry_reads.find((e) => e.shape === "gap");
  if (openGaps.length > 0 && (!gapEntry || gapEntry.count === 0)) {
    issues.push(`blind_open_gaps:wal_has_${openGaps.length}_but_view_draws_0`);
  }

  const drawnShapes = new Set<string>();
  const collectEntryShapes = (entries: ReadonlyArray<{ pointer: Record<string, unknown>; thread?: unknown }> | undefined): void => {
    for (const e of entries ?? []) {
      const sh = e.pointer.type === "record_read" ? String(e.pointer.shape ?? "") : String(e.pointer.type ?? "");
      if (sh) drawnShapes.add(sh);
      if (e.thread) collectEntryShapes(Array.isArray(e.thread) ? e.thread : [e.thread as { pointer: Record<string, unknown>; thread?: unknown }]);
    }
  };
  collectEntryShapes(landing?.entries);
  for (const p of Object.values(landing?.reads ?? {})) {
    const sh = p.type === "record_read" ? String(p.shape ?? "") : String(p.type ?? "");
    if (sh) drawnShapes.add(sh);
  }
  const boundRows = unwrapRows(boundRes.body);
  const learnedTemplates = unwrapRows(tplRes.body).filter((t) => Array.isArray((t.sig as { in?: unknown } | undefined)?.in) && ((t.sig as { in: unknown[] }).in.length > 0));
  if (boundRows.length > 0 && !drawnShapes.has("boundShape")) issues.push(`unrepresented_shape:boundShape(${boundRows.length})`);
  if (learnedTemplates.length > 0 && !drawnShapes.has("activity_template")) issues.push(`unrepresented_shape:activity_template(${learnedTemplates.length})`);
  const BOOKKEEPING_SHAPES = new Set([
    "selection", "hop", "failure", "request", "rhythm", "prior", "channel", "arm",
    "failure_rule", "stall_rule", "credits", "shape_schema", "renderPolicy",
    "uiViewState", "exposure", "repository", "gap", "gapObservation", "boundShape",
    "activity_template", "change_wanted", "land_verdict", "person_wait",
    "outcome", "due", "attempt_explanation", "interpolate", "llm_completion",
  ]);
  const SYNTH_BENCH_RE = /^(?:wh|z)_[0-9a-f]{8}_/;
  const INTERMEDIATE_DESC_RE = /^(?:target_inspect|activity_template|target_descriptor)_/;
  const VALID_DESC_TARGET_RE = /^[a-z][a-z0-9_]{2,63}$/;
  const HEX_ID_RE = /^[0-9a-f]{16,}$/i;
  const BAD_DESC_INPUTS = new Set(["cwd", "string", "number", "object", "array", "pool", "repo"]);
  const latestSchemas = new Map<string, Record<string, unknown>>();
  for (const s of unwrapRows(schemaRes.body).sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0))) {
    const tgt = typeof s.target === "string" ? s.target : "";
    if (!tgt) continue;
    latestSchemas.set(`${tgt}|${String(s.variant ?? "")}`, s);
  }
  const extraTargets = [...new Set(
    [...latestSchemas.values()]
      .filter((s) => {
        if (s.retired === true || s.role === "walk") return false;
        const tgt = typeof s.target === "string" ? s.target : "";
        if (!tgt || BOOKKEEPING_SHAPES.has(tgt) || drawnShapes.has(tgt) || SYNTH_BENCH_RE.test(tgt) || INTERMEDIATE_DESC_RE.test(tgt)) return false;
        if (s.role === "described") {
          if (!VALID_DESC_TARGET_RE.test(tgt)) return false;
          const ins = [s.inputs ?? []].flat().map((e) => typeof e === "object" && e !== null ? String((e as { shape?: unknown }).shape ?? "") : String(e ?? "")).filter(Boolean);
          if (ins.length === 0 || ins.some((sh) => BOOKKEEPING_SHAPES.has(sh) || HEX_ID_RE.test(sh) || BAD_DESC_INPUTS.has(sh))) return false;
        }
        return true;
      })
      .map((s) => String(s.target)),
  )];
  if (extraTargets.length > 0) {
    const extraReads = await Promise.all(extraTargets.map((sh) => resolveFn({ type: "record_read", shape: sh })));
    extraTargets.forEach((sh, i) => {
      const n = unwrapRows(extraReads[i]?.body).length;
      if (n > 0) issues.push(`unrepresented_shape:${sh}(${n})`);
    });
  }

  const surfGaps = unwrapRows(allGapsRes.body)
    .filter((g) => g.gap_id === SURFACE_GAP_ID)
    .sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const prevGap = surfGaps.at(-1);
  const lastClosedSeq = Number(surfGaps.filter((g) => g.status === "closed").at(-1)?.seq ?? 0);
  const firstOpenSeq = Number(surfGaps.find((g) => g.status === "open" && Number(g.seq ?? 0) > lastClosedSeq)?.seq ?? prevGap?.seq ?? 0);
  const issueSig = (xs: unknown): string => Array.isArray(xs) ? xs.map((x) => String(x).replace(/\(\d+\)|_\d+_/g, "")).join("|") : "";

  const PERCEPTUAL_PREFIXES = ["view_not_drawn:", "broken_entry_read:", "blind_open_gaps:", "unrepresented_shape:", "opaque_id_only_entry:"];
  const hasPerceptualIssue = issues.some((iss) => PERCEPTUAL_PREFIXES.some((p) => iss.startsWith(p)));

  let action = "unchanged";
  if (issues.length > 0 && doWrite && (prevGap?.status !== "open" || issueSig(prevGap.issues) !== issueSig(issues))) {
    const ok = await writeDetectorRow({
      shape: "gap", gap_id: SURFACE_GAP_ID, status: "open", walkable: hasPerceptualIssue,
      category: "surface_perception", severity: "medium",
      ...(hasPerceptualIssue ? { goal_vector: { uiViewState: 1 } } : {}),
      issues,
      summary: `Human surface landing view has perceptual blind spots (${issues.join(", ")}).`,
    }, resolveFn);
    if (ok) action = prevGap?.status === "open" ? "updated" : "opened";
  } else if (issues.length === 0 && doWrite && prevGap?.status === "open") {
    const epGapIds = surfGaps
      .filter((g) => g.status === "open" && Number(g.seq ?? 0) >= firstOpenSeq && typeof g.id === "string" && g.id !== "")
      .map((g) => String(g.id));
    const [selBatches, failRes] = await Promise.all([
      epGapIds.length > 0
        ? Promise.all(epGapIds.map((gid) => resolveFn({ type: "record_read", shape: "selection", where: { root: gid } })))
        : Promise.all([resolveFn({ type: "record_read", shape: "selection", where: { a: "call/uiView_write" } })]),
      resolveFn({ type: "record_read", shape: "failure", after_seq: firstOpenSeq }),
    ]);
    const failedSels = new Set(
      unwrapRows(failRes.body)
        .filter((f) => f.role === "walk" && f.kind !== "skip" && typeof f.selection_ref === "string")
        .map((f) => String(f.selection_ref)),
    );
    const allEpSels = selBatches
      .flatMap((res) => unwrapRows(res.body))
      .filter((s) => Number(s.seq ?? 0) > firstOpenSeq && !failedSels.has(String(s.id ?? "")))
      .sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
    const isMutatingCall = (a: unknown): boolean => typeof a === "string" && (a.startsWith("call/") || a.startsWith("run/"));
    const viewSel = allEpSels.filter((s) => isMutatingCall(s.a)).at(-1) ?? allEpSels.at(-1);
    if (viewSel?.id) {
      await writeDetectorRow({
        shape: "gapObservation", gap_id: SURFACE_GAP_ID, operational_verified: true,
        verified_selection_ref: String(viewSel.id), before: "failed", after: "passed",
        input_refs: [String(prevGap.id), String(viewSel.id)],
      }, resolveFn);
    }
    const ok = await writeDetectorRow({
      shape: "gap", gap_id: SURFACE_GAP_ID, status: "closed", walkable: false,
      category: "surface_perception", closed_reason: "surface_view_verified_live",
    }, resolveFn);
    if (ok) action = "closed";
  }

  return {
    status: 200,
    body: {
      shape: "surfaceWatchState",
      ok: issues.length === 0,
      issues,
      action,
      view_id: landing?.id ?? null,
      bundle_ok: report.bundle.matches_source,
      entry_reads: report.entry_reads,
      exposure: report.exposure,
    },
  };
}
