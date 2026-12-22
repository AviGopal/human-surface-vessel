import { describe, expect, test } from "bun:test";
import { clearViewsForTests } from "../src/ui-views.ts";
import { runSurfaceWatch } from "../src/surface-watch.ts";

describe("surface-watch extraTargets intermediate described sub-step shapes", () => {
  test("[MUST-FAIL] surface_watch ignores intermediate target_inspect_*/activity_template_* described sub-step schemas", async () => {
    clearViewsForTests();
    const fakeFetch = (async (url: string) => {
      if (String(url).endsWith("/")) return new Response('<script type="module" src="/assets/app.js"></script>', { status: 200, headers: { "Content-Security-Policy": "default-src 'self'" } });
      return new Response("console.log(1);", { status: 200 });
    }) as typeof fetch;
    const freshBundle = () => ({ matches_source: true, source_digest: "ok", dist_digest: "ok" });
    const fakeResolve = async (ptr: Record<string, unknown>) => {
      if (ptr.type === "record_write") return { ok: true, status: 200, body: { ...(ptr.row as Record<string, unknown>), id: "w-1", seq: 200 } };
      if (ptr.shape === "gap") return { ok: true, status: 200, body: [] };
      if (ptr.shape === "boundShape") return { ok: true, status: 200, body: [] };
      if (ptr.shape === "activity_template") return { ok: true, status: 200, body: [] };
      if (ptr.shape === "shape_schema") return { ok: true, status: 200, body: [
        { id: "sch-1", seq: 10, target: "target_inspect_concept_write", role: "described", inputs: [{ shape: "world_changed" }] },
        { id: "sch-2", seq: 11, target: "activity_template_topstories_bound_shape", role: "described", inputs: [{ shape: "world_changed" }] },
        { id: "sch-3", seq: 12, target: "target_descriptor_topstories", role: "described", inputs: [{ shape: "world_changed" }] },
      ] };
      if (ptr.shape === "target_inspect_concept_write" || ptr.shape === "activity_template_topstories_bound_shape" || ptr.shape === "target_descriptor_topstories") return { ok: true, status: 200, body: [{ id: "row-1", seq: 12 }] };
      return { ok: true, status: 200, body: [] };
    };
    const r = await runSurfaceWatch({ write: false }, { resolveFn: fakeResolve, fetchFn: fakeFetch, bundleCheck: freshBundle });
    const issues = (r.body.issues as string[]) ?? [];
    expect(issues.some((s) => s.startsWith("unrepresented_shape:target_inspect_"))).toBe(false);
    expect(issues.some((s) => s.startsWith("unrepresented_shape:activity_template_"))).toBe(false);
    expect(issues.some((s) => s.startsWith("unrepresented_shape:target_descriptor_"))).toBe(false);
  });
});
