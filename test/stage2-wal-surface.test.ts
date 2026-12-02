import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { restoreNativeGlobals, testAuth } from "./setup.ts";
await restoreNativeGlobals();

// Stand up a local discovery+records WAL stub BEFORE importing src/config.ts
const walRows: Array<Record<string, unknown>> = [];
let seq = 0;
const stub = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/v1/auth/resolve") {
      const body = (await req.json()) as { impulse?: { pointer?: { apiKey?: string } } };
      const k = body?.impulse?.pointer?.apiKey;
      if (k === "person-key-good" || k === "person-key-noisy") {
        const uid = k === "person-key-good" ? "users:u_good" : "users:u_noisy";
        return Response.json({ success: true, data: { authenticated: true, scopes: ["read", "write"], keyId: uid, userId: uid } });
      }
      return Response.json({ success: true, data: { authenticated: false } });
    }
    if (url.pathname === "/resolve") {
      const body = (await req.json()) as { pointer?: Record<string, unknown> };
      const p = body?.pointer ?? {};
      if (p["type"] === "record_write") {
        const row = (p["row"] ?? {}) as Record<string, unknown>;
        seq += 1;
        const stored = { ...row, seq, id: `row-${seq}`, t: new Date().toISOString(), writer: String(p["writer"] ?? "person"), role: String(p["role"] ?? "person") };
        walRows.push(stored);
        return Response.json(stored);
      }
      if (p["type"] === "record_read") {
        let out = [...walRows];
        if (typeof p["shape"] === "string") out = out.filter((r) => r["shape"] === p["shape"]);
        if (Array.isArray(p["ids"])) {
          const set = new Set(p["ids"].map(String));
          out = out.filter((r) => set.has(String(r["id"])));
        }
        if (typeof p["refs_to"] === "string") {
          const ref = p["refs_to"];
          out = out.filter((r) => Array.isArray(r["input_refs"]) && (r["input_refs"] as unknown[]).map(String).includes(ref));
        }
        if (p["where"] && typeof p["where"] === "object") {
          for (const [k, v] of Object.entries(p["where"] as Record<string, unknown>)) {
            out = out.filter((r) => String(r[k]) === String(v));
          }
        }
        if (typeof p["after_seq"] === "number") out = out.filter((r) => Number(r["seq"]) > (p["after_seq"] as number));
        return Response.json(out);
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/registry/shapes") return Response.json({ shapes: ["record_read", "record_write", "uiQuestion"] });
    return new Response("not found", { status: 404 });
  },
});

const ORIGIN = `http://127.0.0.1:${stub.port}`;
const origDisc = process.env.DISCOVERY_ENDPOINT;
const origId = process.env.IDENTITY_VESSEL_URL;
process.env.DISCOVERY_ENDPOINT = ORIGIN;
process.env.IDENTITY_VESSEL_URL = ORIGIN;

// Dynamic import with query cache-bust so config.ts binds our stub DISCOVERY_ENDPOINT
const { DISCOVERY_SHAPES, VESSEL_ID } = await import("../src/config.ts?stage2");
const { REGISTRATION_PAYLOAD } = await import("../src/discovery-registration.ts?stage2");
const { impulsesRouter, resetWalSyncForTest } = await import("../src/routes/impulses.ts?stage2");
const { proxyRouter } = await import("../src/routes/proxy.ts?stage2");
const { resetViewsForTest } = await import("../src/ui-views.ts?stage2");
const { resetStoreForTest } = await import("../src/store.ts?stage2");
const { resetPersonSessions } = await import("../src/person-session.ts?stage2");

afterAll(() => {
  stub.stop(true);
  if (origDisc === undefined) delete process.env.DISCOVERY_ENDPOINT; else process.env.DISCOVERY_ENDPOINT = origDisc;
  if (origId === undefined) delete process.env.IDENTITY_VESSEL_URL; else process.env.IDENTITY_VESSEL_URL = origId;
});

beforeEach(() => {
  walRows.length = 0;
  seq = 0;
  resetViewsForTest();
  resetStoreForTest();
  resetWalSyncForTest();
  resetPersonSessions();
});

const resolve = (pointer: Record<string, unknown>) =>
  impulsesRouter.request("/v2/impulses/resolve", {
    method: "POST",
    headers: { "content-type": "application/json", ...testAuth() },
    body: JSON.stringify({ pointer }),
  });

describe("Stage 2A WAL-native human-surface-vessel invariants", () => {
  test("[MUST-FAIL] discovery registration has no stateful_data_owner_pin, declares uiViewState input, and leaks no user_id", () => {
    const p = REGISTRATION_PAYLOAD as Record<string, unknown>;
    expect(p["shape_policies"]).toBeUndefined();
    expect((p["shape_consumes"] as Record<string, unknown>)?.["uiView_write"]).toEqual([{ shape: "uiViewState", binds: { region: "region" } }]);
    expect(JSON.stringify(p)).not.toContain("user_id");
    expect(DISCOVERY_SHAPES as readonly string[]).not.toContain("interactorObservation");
  });

  test("[MUST-FAIL] uiQuestion, uiAnswer, and uiViewState replicate through records WAL with zero local JSONL files", async () => {
    const qRes = await resolve({ type: "uiQuestion_write", id: "wal-q-1", title: "Verify WAL sync?", body: "Check cross-replica sync", kind: "question" });
    expect(qRes.status).toBe(200);
    const aRes = await resolve({ type: "uiFeedback", panel_id: "wal-q-1", panel_revision: 1, response_id: "wal-r-1", kind: "answer", value: "synced" });
    expect(aRes.status).toBe(200);
    const entry = { pointer: { type: "record_read", shape: "answer" }, form: "rows", title: "Synced" };
    const vRes = await resolve({ type: "uiView_write", region: "landing", entries: [entry] });
    expect(vRes.status).toBe(200);

    // Repeat identical uiView_write is refused HTTP 422 unchanged
    const dupRes = await resolve({ type: "uiView_write", region: "landing", entries: [entry] });
    expect(dupRes.status).toBe(422);
    expect(await dupRes.json()).toMatchObject({ resolved: false, refusal: "unchanged" });

    // Simulate a fresh second replica (wipe local memory + WAL watermarks) and read back from WAL
    resetViewsForTest();
    resetStoreForTest();
    resetWalSyncForTest();

    const readQ = await (await resolve({ type: "uiQuestion", id: "wal-q-1" })).json() as any;
    expect(readQ.body.questions).toHaveLength(1);
    expect(readQ.body.questions[0].answered).toBe(true);
    expect(readQ.body.questions[0].answers[0].value).toBe("synced");

    const readV = await (await proxyRouter.request("/api/ui-view?region=landing")).json() as any;
    expect(readV.revision).toBe(1);
    expect(readV.entries).toEqual([entry]);

    const ws = process.env.WORKSPACE_ROOT!;
    expect(existsSync(join(ws, "state", "human-surface", "ui-views.jsonl"))).toBe(false);
    expect(existsSync(join(ws, "interactor-log"))).toBe(false);
  });

  test("[MUST-FAIL] proxy record_write stamps vessel_id and refuses r=1 contradicting a failed detector with interventionRefused WAL row", async () => {
    const signIn = await proxyRouter.request(`${ORIGIN}/api/session/key`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ key: "person-key-noisy" }),
    });
    expect(signIn.status).toBe(200);
    const cookie = (signIn.headers.get("Set-Cookie") ?? "").split(";")[0]!;

    // Seed a failed detector check in WAL
    walRows.push({ shape: "gapObservation", id: "det-fail-1", seq: ++seq, role: "detector", writer: "world-horizon", r: 0, after: "failed", input_refs: ["target-1"] });

    // Attempt r=1 override citing the failed detector row -> HTTP 422 + interventionRefused WAL row (no r field!)
    const bad = await proxyRouter.request(`${ORIGIN}/api/discovery/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: ORIGIN, Cookie: cookie },
      body: JSON.stringify({ pointer: { type: "record_write", row: { shape: "outcome", r: 1, input_refs: ["target-1"] } } }),
    });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: "intervention_refused", refusal: "contradicts_failed_detector", vessel_id: VESSEL_ID });

    const refusedRows = walRows.filter((r) => r["shape"] === "interventionRefused");
    expect(refusedRows).toHaveLength(1);
    expect(refusedRows[0]!["vessel_id"]).toBe(VESSEL_ID);
    expect(refusedRows[0]!["r"]).toBeUndefined();
    expect(walRows.some((r) => r["shape"] === "outcome" && r["r"] === 1)).toBe(false);

    // Non-contradicting write succeeds and carries vessel_id stamp
    const ok = await proxyRouter.request(`${ORIGIN}/api/discovery/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: ORIGIN, Cookie: cookie },
      body: JSON.stringify({ pointer: { type: "record_write", row: { shape: "outcome", r: 0, input_refs: ["target-1"] } } }),
    });
    expect(ok.status).toBe(200);
    const written = walRows.find((r) => r["shape"] === "outcome" && r["r"] === 0);
    expect(written?.["vessel_id"]).toBe(VESSEL_ID);
  });
});
