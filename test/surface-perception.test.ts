import { describe, expect, test } from "bun:test";
import { applyViewWrite, clearViewsForTests, currentView } from "../src/ui-views.ts";
import { buildUiViewAsync } from "../src/ui-view.ts";
import { runSurfaceWatch, SURFACE_GAP_ID } from "../src/surface-watch.ts";

describe("Gen-2 human-surface-vessel perception and surface_watch", () => {
  test("[MUST-FAIL] buildUiViewAsync measures WAL exposure, engagement, bundle parity, and live entry reads", async () => {
    clearViewsForTests();
    const fakeResolve = async (ptr: Record<string, unknown>) => {
      if (ptr.shape === "exposure") return { ok: true, status: 200, body: [{ id: "e1", seq: 1, shown: [{ id: "r1", shape: "gap" }], viewport: { width: 1280, height: 800 }, at: "2026-12-03T00:00:00Z" }] };
      if (ptr.shape === "outcome") return { ok: true, status: 200, body: [{ id: "o1", seq: 2, r: 1 }] };
      if (ptr.shape === "uiAnswer") return { ok: true, status: 200, body: [{ id: "a1", seq: 3 }] };
      if (ptr.shape === "person_wait") return { ok: true, status: 200, body: [] };
      if (ptr.shape === "gap") return { ok: true, status: 200, body: [{ id: "g1", seq: 4, status: "open" }] };
      return { ok: true, status: 200, body: [] };
    };
    const report = await buildUiViewAsync(fakeResolve);
    expect(typeof report.bundle.source_digest).toBe("string");
    expect(report.bundle.source_digest.length).toBeGreaterThan(10);
    expect(report.exposure.total_rows).toBe(1);
    expect(report.exposure.shown_ids_count).toBe(1);
    expect(report.engagement.person_outcomes).toBe(1);
    expect(report.engagement.ui_answers).toBe(1);
    expect(report.entry_reads.find((e) => e.shape === "gap")?.count).toBe(1);
  });

  test("[MUST-FAIL] surface_watch opens perceptual gap on blind gap filter & missing boundShape/activity_template, then closes after uiView_write", async () => {
    clearViewsForTests();
    applyViewWrite({
      region: "landing",
      entries: [
        { pointer: { type: "uiQuestion", open: true }, form: "questions", field: "questions", title: "Waiting" },
        { pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" }, has: "claim" }, form: "rows", title: "Open problems" },
      ],
    }, "legacy");

    const written: Array<Record<string, unknown>> = [];
    let gapOpen = false;
    const fakeFetch = (async (url: string) => {
      if (url.endsWith("/")) return new Response('<script type="module" src="/assets/app.js"></script>', { status: 200, headers: { "Content-Security-Policy": "default-src 'self'" } });
      return new Response("console.log(1);", { status: 200 });
    }) as typeof fetch;

    const fakeResolve = async (ptr: Record<string, unknown>) => {
      if (ptr.type === "record_write") {
        const row = ptr.row as Record<string, unknown>;
        written.push(row);
        if (row.shape === "gap" && row.gap_id === SURFACE_GAP_ID) gapOpen = row.status === "open";
        return { ok: true, status: 200, body: { ...row, id: `w-${written.length}`, seq: 100 + written.length } };
      }
      if (ptr.shape === "gap" && ptr.has === "claim") return { ok: true, status: 200, body: [] };
      if (ptr.shape === "gap" && ptr.stored === true) return { ok: true, status: 200, body: gapOpen ? [{ id: "sg-1", seq: 101, gap_id: SURFACE_GAP_ID, status: "open" }] : [] };
      if (ptr.shape === "gap") return { ok: true, status: 200, body: [{ id: "g-real", seq: 50, gap_id: "h:1", status: "open" }] };
      if (ptr.shape === "boundShape") return { ok: true, status: 200, body: [{ id: "b-1", seq: 60, shape_name: "hz_test" }] };
      if (ptr.shape === "activity_template") return { ok: true, status: 200, body: [{ id: "t-1", seq: 70, sig: { in: ["gap"], out: ["boundShape"] } }] };
      if (ptr.shape === "selection") return { ok: true, status: 200, body: [{ id: "sel-view-1", seq: 120, a: "call/uiView_write" }] };
      return { ok: true, status: 200, body: [] };
    };

    const r1 = await runSurfaceWatch({ write: true }, { resolveFn: fakeResolve, fetchFn: fakeFetch, bundleCheck: () => ({ matches_source: true, source_digest: "ok", dist_digest: "ok" }) });
    expect(r1.body.ok).toBe(false);
    expect(r1.body.action).toBe("opened");
    expect((r1.body.issues as string[]).some((s) => s.startsWith("blind_open_gaps"))).toBe(true);
    expect((r1.body.issues as string[]).some((s) => s.startsWith("unrepresented_shape:boundShape"))).toBe(true);
    const openedGap = written.find((w) => w.shape === "gap" && w.gap_id === SURFACE_GAP_ID && w.status === "open");
    expect(String(openedGap?.summary ?? "")).not.toContain("uiView_write");
    expect(String(openedGap?.summary ?? "")).not.toContain("human_surface:ui_view");

    const upd = applyViewWrite({
      region: "landing",
      entries: [
        { pointer: { type: "uiQuestion", open: true }, form: "questions", field: "questions", title: "Waiting" },
        { pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }, form: "rows", words: ["claim", "summary", "signature"], title: "Open problems" },
        { pointer: { type: "record_read", shape: "boundShape", latest_by: "shape_name" }, form: "rows", folded: true, title: "Bound shapes" },
        { pointer: { type: "record_read", shape: "activity_template" }, form: "rows", folded: true, title: "Compiled habits" },
      ],
    }, "walk-vessel");
    expect(upd.ok).toBe(true);
    expect(currentView("landing").entries.length).toBe(4);

    const r2 = await runSurfaceWatch({ write: true }, { resolveFn: fakeResolve, fetchFn: fakeFetch, bundleCheck: () => ({ matches_source: true, source_digest: "ok", dist_digest: "ok" }) });
    expect(r2.body.ok).toBe(true);
    expect(r2.body.action).toBe("closed");
    expect(written.some((w) => w.shape === "gapObservation" && w.operational_verified === true)).toBe(true);
  });
});

test("[MUST-FAIL] buildUiViewAsync bounds landing entry reads with the entry's show limit", async () => {
  clearViewsForTests();
  const seen: Array<Record<string, unknown>> = [];
  const fakeResolve = async (ptr: Record<string, unknown>) => {
    if (ptr.type === "record_read") seen.push({ ...ptr });
    return { ok: true, status: 200, body: [] };
  };
  await buildUiViewAsync(fakeResolve);
  expect(seen.find((p) => p.shape === "request")?.limit).toBe(10);
  expect(seen.find((p) => p.shape === "activity_template")?.limit).toBe(12);
});

test("[MUST-FAIL] discovery registration does not auto-chain uiView_write from uiViewState", async () => {
  const { REGISTRATION_PAYLOAD } = await import("../src/discovery-registration.ts");
  expect(REGISTRATION_PAYLOAD.shape_consumes).toEqual({});
});

test("[MUST-FAIL] surface_watch updates open gap on changed issue signature and emits gapObservation for run/ephemeral root selection", async () => {
  const written: Array<Record<string, unknown>> = [];
  const fakeFetch = (async (url: string | URL) => {
    const u = String(url);
    if (u.endsWith("/")) return new Response("<html><script type=\"module\" src=\"/assets/app.js\"></script></html>", { status: 200, headers: { "content-security-policy": "default-src 'self'" } });
    return new Response("console.log(1)", { status: 200 });
  }) as unknown as typeof fetch;
  const freshBundle = () => ({ matches_source: true, source_digest: "abc", dist_digest: "abc" });

  clearViewsForTests();
  applyViewWrite({ region: "landing", entries: [{ pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open", has: "claim" } }, form: "rows" }] }, "test");
  // 1. Issue signature changed while open -> updates gap
  const resUpd = await runSurfaceWatch({ write: true }, {
    fetchFn: fakeFetch,
    bundleCheck: freshBundle,
    resolveFn: async (ptr) => {
      if (ptr.type === "record_write") { written.push(ptr.row as Record<string, unknown>); return { ok: true, status: 200, body: { id: "w-1" } }; }
      if (ptr.shape === "gap" && ptr.stored) return { ok: true, status: 200, body: [{ id: "g-old", seq: 100, gap_id: SURFACE_GAP_ID, status: "open", issues: ["ui_bundle_stale_source_digest"] }] };
      if (ptr.shape === "gap") return { ok: true, status: 200, body: [{ id: "g-other", gap_id: "other", status: "open" }] };
      if (ptr.shape === "boundShape") return { ok: true, status: 200, body: [{ shape_name: "b1" }] };
      return { ok: true, status: 200, body: [] };
    },
  });
  expect(resUpd.body.action).toBe("updated");
  expect(written.some((r) => r.shape === "gap" && r.gap_id === SURFACE_GAP_ID && r.status === "open")).toBe(true);

  applyViewWrite({ region: "landing", entries: [
    { pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }, form: "rows" },
    { pointer: { type: "record_read", shape: "boundShape", latest_by: "shape_name" }, form: "rows", folded: true },
    { pointer: { type: "record_read", shape: "activity_template" }, form: "rows", folded: true },
  ] }, "test");
  // 2. Issues cleared -> resolves run/ephemeral selection by root and emits gapObservation + closed gap
  written.length = 0;
  const resClose = await runSurfaceWatch({ write: true }, {
    fetchFn: fakeFetch,
    bundleCheck: freshBundle,
    resolveFn: async (ptr) => {
      if (ptr.type === "record_write") { written.push(ptr.row as Record<string, unknown>); return { ok: true, status: 200, body: { id: "w-2" } }; }
      if (ptr.shape === "gap" && ptr.stored) return { ok: true, status: 200, body: [{ id: "g-open", seq: 100, gap_id: SURFACE_GAP_ID, status: "open", issues: ["broken_entry_read:gap"] }] };
      if (ptr.shape === "selection") return { ok: true, status: 200, body: [{ id: "sel-eph-1", seq: 150, a: "run/ephemeral", root: "g-open" }] };
      return { ok: true, status: 200, body: [] };
    },
  });
  expect(resClose.body.action).toBe("closed");
  expect(written.some((r) => r.shape === "gapObservation" && r.verified_selection_ref === "sel-eph-1" && r.operational_verified === true)).toBe(true);
  expect(written.some((r) => r.shape === "gap" && r.gap_id === SURFACE_GAP_ID && r.status === "closed")).toBe(true);
});

test("[MUST-FAIL] resolveDiscovery forwards explicit person Authorization header when provided", async () => {
  const { resolveDiscovery } = await import("../src/ui-view.ts");
  const seenAuth: Array<string | null> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seenAuth.push(h.get("authorization"));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const res = await resolveDiscovery({ type: "record_write", row: { shape: "uiAnswer" }, role: "person" }, "ApiKey person-key-123");
    expect(res.ok).toBe(true);
    expect(seenAuth).toEqual(["ApiKey person-key-123"]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("[MUST-FAIL] surface_watch marks infra-only bundle/HTTP issues walkable: false while keeping perceptual view issues walkable: true", async () => {
  clearViewsForTests();
  applyViewWrite({
    region: "landing",
    entries: [
      { pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }, form: "rows" },
      { pointer: { type: "record_read", shape: "boundShape", latest_by: "shape_name" }, form: "rows", folded: true },
      { pointer: { type: "record_read", shape: "activity_template" }, form: "rows", folded: true },
    ],
  }, "test");
  const written: Array<Record<string, unknown>> = [];
  const fakeFetch = (async (url: string | URL) => {
    if (String(url).endsWith("/")) return new Response('<script type="module" src="/assets/app.js"></script>', { status: 200, headers: { "content-security-policy": "default-src 'self'" } });
    return new Response("console.log(1)", { status: 200 });
  }) as unknown as typeof fetch;
  const res = await runSurfaceWatch({ write: true }, {
    fetchFn: fakeFetch,
    bundleCheck: () => ({ matches_source: false, source_digest: "aaa", dist_digest: "bbb" }),
    resolveFn: async (ptr) => {
      if (ptr.type === "record_write") { written.push(ptr.row as Record<string, unknown>); return { ok: true, status: 200, body: { id: "w-infra" } }; }
      return { ok: true, status: 200, body: [] };
    },
  });
  expect(res.body.action).toBe("opened");
  expect(res.body.issues).toEqual(["ui_bundle_stale_source_digest"]);
  const g = written.find((r) => r.shape === "gap" && r.gap_id === SURFACE_GAP_ID);
  expect(g?.walkable).toBe(false);
  expect(g?.goal_vector).toBeUndefined();
});

test("[MUST-FAIL] surface_watch ignores retired, synthetic wh_, bookkeeping, and invalid legacy described schemas", async () => {
  clearViewsForTests();
  applyViewWrite({
    region: "landing",
    entries: [
      { pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }, form: "rows" },
      { pointer: { type: "record_read", shape: "boundShape", latest_by: "shape_name" }, form: "rows", folded: true },
      { pointer: { type: "record_read", shape: "activity_template" }, form: "rows", folded: true },
    ],
  }, "test");
  const fakeFetch = (async (url: string | URL) => {
    if (String(url).endsWith("/")) return new Response('<script type="module" src="/assets/app.js"></script>', { status: 200, headers: { "content-security-policy": "default-src 'self'" } });
    return new Response("console.log(1)", { status: 200 });
  }) as unknown as typeof fetch;
  const schemas = [
    { id: "s1", seq: 1, shape: "shape_schema", role: "owner", target: "outcome", inputs: ["answer"] },
    { id: "s2", seq: 2, shape: "shape_schema", role: "owner", target: "wh_463405b5_out", inputs: ["world_changed"] },
    { id: "s3", seq: 3, shape: "shape_schema", role: "described", target: "retired_shape", inputs: ["world_changed"] },
    { id: "s4", seq: 4, shape: "shape_schema", role: "described", target: "retired_shape", inputs: ["world_changed"], retired: true },
    { id: "s5", seq: 5, shape: "shape_schema", role: "described", target: "bad_hop_lane", inputs: ["hop"] },
    { id: "s6", seq: 6, shape: "shape_schema", role: "described", target: "good_domain_shape", inputs: ["world_changed"] },
  ];
  const res = await runSurfaceWatch({ write: false }, {
    fetchFn: fakeFetch,
    bundleCheck: () => ({ matches_source: true, source_digest: "aaa", dist_digest: "aaa" }),
    resolveFn: async (ptr) => {
      if (ptr.shape === "shape_schema") return { ok: true, status: 200, body: schemas };
      if (ptr.shape === "good_domain_shape") return { ok: true, status: 200, body: [{ id: "gd-1", seq: 10 }] };
      if (ptr.shape === "outcome" || ptr.shape === "wh_463405b5_out" || ptr.shape === "retired_shape" || ptr.shape === "bad_hop_lane") {
        return { ok: true, status: 200, body: [{ id: "x-1", seq: 11 }] };
      }
      return { ok: true, status: 200, body: [] };
    },
  });
  expect(res.body.issues).toEqual(["unrepresented_shape:good_domain_shape(1)"]);
});

test("[MUST-FAIL] surface_watch flags entries bound solely to opaque id fields as walkable perception gaps", async () => {
  clearViewsForTests();
  applyViewWrite({
    region: "landing",
    entries: [
      { pointer: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } }, form: "rows" },
      { pointer: { type: "record_read", shape: "boundShape", latest_by: "shape_name" }, form: "rows", folded: true },
      { pointer: { type: "record_read", shape: "activity_template" }, form: "rows", words: ["id"], folded: true },
    ],
  }, "test");
  const written: Array<Record<string, unknown>> = [];
  const fakeFetch = (async (url: string | URL) => {
    if (String(url).endsWith("/")) return new Response('<script type="module" src="/assets/app.js"></script>', { status: 200, headers: { "content-security-policy": "default-src 'self'" } });
    return new Response("console.log(1)", { status: 200 });
  }) as unknown as typeof fetch;
  const res = await runSurfaceWatch({ write: true }, {
    fetchFn: fakeFetch,
    bundleCheck: () => ({ matches_source: true, source_digest: "aaa", dist_digest: "aaa" }),
    resolveFn: async (ptr) => {
      if (ptr.type === "record_write") { written.push(ptr.row as Record<string, unknown>); return { ok: true, status: 200, body: { id: "w-id" } }; }
      return { ok: true, status: 200, body: [] };
    },
  });
  expect(res.body.ok).toBe(false);
  expect(res.body.issues).toContain("opaque_id_only_entry:activity_template");
  const g = written.find((r) => r.shape === "gap" && r.gap_id === SURFACE_GAP_ID);
  expect(g?.walkable).toBe(true);
});

test("[MUST-FAIL] applyViewWrite preserves entries when dual entries+components are sent and rejects invalid judge readers", () => {
  clearViewsForTests();
  const dual = applyViewWrite({
    region: "landing",
    entries: [
      {
        pointer: { type: "record_read", shape: "world_changed" },
        form: "rows",
        thread: { pointer: { type: "record_read", shape: "answer", refs_to: "$row" }, form: "rows", judge: "outcome" },
      },
    ],
    components: [{ id: "root", component: { Column: { children: { explicitList: [] } } } }],
  } as any, "test");
  expect(dual.ok).toBe(true);
  expect(currentView("landing").entries.length).toBe(1);
  expect((currentView("landing").entries[0] as any)?.thread?.pointer?.refs_to).toBe("$row");

  const badJudge = applyViewWrite({
    region: "landing",
    entries: [{ pointer: { type: "record_read", shape: "world_changed" }, form: "rows", judge: "outcome" }],
  } as any, "test");
  expect(badJudge.ok).toBe(false);
});
