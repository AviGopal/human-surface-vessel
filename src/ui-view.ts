import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DISCOVERY_ENDPOINT, METABOB_API_KEY, VESSEL_ID } from "./config.ts";
import { listQuestions } from "./store.ts";
import { VIEW_REGIONS, currentView, type ViewEntry } from "./ui-views.ts";

const DIGEST_FILE = ".source-digest";
const UI_DIR = resolve(import.meta.dir, "../ui");
const DIST_DIGEST = join(UI_DIR, "dist", DIGEST_FILE);

function sourceDigest(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string): void => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else { h.update(full.slice(dir.length)); h.update(readFileSync(full)); }
    }
  };
  walk(join(dir, "src"));
  for (const f of ["index.html", "package.json"]) { const full = join(dir, f); if (existsSync(full)) h.update(readFileSync(full)); }
  return h.digest("hex");
}

export interface BundleStatus {
  matches_source: boolean;
  source_digest: string;
  dist_digest: string | null;
}

export function bundleStatus(): BundleStatus {
  const dist = existsSync(DIST_DIGEST) ? readFileSync(DIST_DIGEST, "utf8").trim() : null;
  if (!existsSync(join(UI_DIR, "src")) && existsSync(join(UI_DIR, "dist", "index.html"))) {
    const baked = dist && dist.length > 0 ? dist : sourceDigest(UI_DIR);
    return { matches_source: true, source_digest: baked, dist_digest: baked };
  }
  const src = sourceDigest(UI_DIR);
  return { matches_source: dist !== null && dist === src, source_digest: src, dist_digest: dist };
}

export async function resolveDiscovery(
  pointer: Record<string, unknown>,
  authOverride?: string,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const auth = authOverride?.trim() || (METABOB_API_KEY ? `ApiKey ${METABOB_API_KEY}` : "");
  if (auth) headers.Authorization = auth;
  try {
    const r = await fetch(`${DISCOVERY_ENDPOINT}/resolve`, { method: "POST", headers, body: JSON.stringify({ pointer }), signal: AbortSignal.timeout(8000) });
    const body = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: { error: String(err) } };
  }
}

export const unwrapRows = (body: unknown): Array<Record<string, unknown>> => {
  if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
  const b = body as { content?: unknown; rows?: unknown; questions?: unknown } | null;
  if (Array.isArray(b?.content)) return b.content as Array<Record<string, unknown>>;
  if (Array.isArray(b?.rows)) return b.rows as Array<Record<string, unknown>>;
  if (Array.isArray(b?.questions)) return b.questions as Array<Record<string, unknown>>;
  return [];
};

export interface EntryReadMeasurement {
  title: string;
  shape: string;
  ok: boolean;
  count: number;
  folded: boolean;
}

export interface UiViewReport {
  surface: string;
  bundle: BundleStatus;
  exposure: { total_rows: number; last_at: string | null; shown_ids_count: number; viewport: { width: number; height: number } | null };
  engagement: { person_outcomes: number; ui_answers: number; open_questions: number; open_person_waits: number };
  entry_reads: EntryReadMeasurement[];
  views: Record<string, { id: string; revision: number; entries: readonly ViewEntry[]; faces: Readonly<Record<string, string>>; not_drawn: { id: string; refusal: string; detail: string } | null; written_by: string | null; written_at: number | null; is_default: boolean }>;
}

export function buildUiView(): UiViewReport {
  const views: UiViewReport["views"] = {};
  for (const region of VIEW_REGIONS) {
    const v = currentView(region);
    views[region] = { id: v.id, revision: v.revision, entries: v.entries, faces: v.faces, not_drawn: v.notDrawn, written_by: v.writtenBy, written_at: v.revision > 0 ? v.writtenAt : null, is_default: v.isDefault };
  }
  return {
    surface: VESSEL_ID,
    bundle: bundleStatus(),
    exposure: { total_rows: 0, last_at: null, shown_ids_count: 0, viewport: null },
    engagement: { person_outcomes: 0, ui_answers: 0, open_questions: listQuestions(true).length, open_person_waits: 0 },
    entry_reads: [],
    views,
  };
}

export async function buildUiViewAsync(resolveFn = resolveDiscovery): Promise<UiViewReport> {
  const base = buildUiView();
  const [expRes, outRes, ansRes, waitRes] = await Promise.all([
    resolveFn({ type: "record_read", shape: "exposure" }),
    resolveFn({ type: "record_read", shape: "outcome", where: { role: "person" } }),
    resolveFn({ type: "record_read", shape: "uiAnswer" }),
    resolveFn({ type: "record_read", shape: "person_wait" }),
  ]);
  const exps = unwrapRows(expRes.body);
  const lastExp = exps.at(-1);
  const shown = Array.isArray(lastExp?.shown) ? lastExp.shown : [];
  const vp = lastExp?.viewport && typeof lastExp.viewport === "object" ? (lastExp.viewport as { width?: unknown; height?: unknown }) : null;
  base.exposure = {
    total_rows: exps.length,
    last_at: typeof lastExp?.at === "string" ? lastExp.at : typeof lastExp?.t === "string" ? lastExp.t : null,
    shown_ids_count: shown.length,
    viewport: typeof vp?.width === "number" && typeof vp?.height === "number" ? { width: vp.width, height: vp.height } : null,
  };
  base.engagement = {
    person_outcomes: unwrapRows(outRes.body).length,
    ui_answers: unwrapRows(ansRes.body).length,
    open_questions: listQuestions(true).length,
    open_person_waits: unwrapRows(waitRes.body).length,
  };
  const landing = currentView("landing");
  base.entry_reads = await Promise.all(
    landing.entries.map(async (e): Promise<EntryReadMeasurement> => {
      const shape = e.pointer.type === "record_read" ? String(e.pointer.shape ?? "record_read") : e.pointer.type;
      const title = e.title ?? shape;
      if (e.pointer.type === "uiQuestion") {
        const qs = listQuestions(e.pointer.open === true ? true : undefined);
        return { title, shape, ok: true, count: qs.length, folded: e.folded === true };
      }
      const res = await resolveFn({ ...e.pointer });
      return { title, shape, ok: res.ok, count: res.ok ? unwrapRows(res.body).length : 0, folded: e.folded === true };
    }),
  );
  return base;
}
