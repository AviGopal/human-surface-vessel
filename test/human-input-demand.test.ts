/**
 * Regression: when a person answers a uiQuestion (human_input), the uiAnswer
 * WAL row must cite the uiQuestion WAL row it answers (input_refs), and the
 * surface must emit a world_changed demand linked to that question so the
 * walk wakes; a bare uiAnswer wakes 0 episodes.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { restoreNativeGlobals, testAuth } from "./setup.ts";
import { impulsesRouter } from "../src/routes/impulses.ts";
import { clearStoreForTests } from "../src/store.ts";
import { DISCOVERY_ENDPOINT, PORT } from "../src/config.ts";

await restoreNativeGlobals();
const realFetch = globalThis.fetch;
const written: Array<Record<string, unknown>> = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (!String(input).startsWith(DISCOVERY_ENDPOINT.replace(/\/+$/, ""))) return Response.json({});
  const parsed = JSON.parse(String(init?.body ?? "{}")) as { pointer?: Record<string, unknown> };
  const ptr = parsed.pointer ?? {};
  if (ptr.type === "record_read" && ptr.shape === "uiQuestion") {
    return Response.json({ resolved: true, shape: "recordReadResult", rows: [{ id: "qq-demand-1", shape: "uiQuestion", question_id: "q-demand-1", open: true, seq: 1 }] });
  }
  if (ptr.type === "record_write") {
    const row = ptr.row as Record<string, unknown>;
    written.push(row);
    return Response.json({ resolved: true, shape: "record_write", body: { ...row, id: `w-${written.length}`, seq: 100 + written.length } });
  }
  return Response.json({ resolved: true, shape: String(ptr.shape ?? ptr.type ?? ""), body: [] });
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const app = new Hono();
app.route("/", impulsesRouter);
const own = `http://127.0.0.1:${PORT + 11_000}`;
const post = (pointer: unknown) => app.request(`${own}/resolve`, { method: "POST", body: JSON.stringify({ pointer }), headers: { "Content-Type": "application/json", ...testAuth() } });

describe("human_input preserves provenance and wakes the walk with a demand", () => {
  test("must-fail: answering a uiQuestion writes a uiAnswer citing the uiQuestion WAL row and a linked world_changed demand", async () => {
    clearStoreForTests();
    written.length = 0;
    const asked = await post({ type: "uiQuestion_write", id: "q-demand-1", prompt: "What should the walk wake on?" });
    expect(asked.status).toBe(200);
    expect(written.some((r) => r.shape === "uiQuestion" && r.question_id === "q-demand-1")).toBe(true);

    written.length = 0;
    const res = await post({ type: "human_input", question_id: "q-demand-1", answer: "the waking demand row" });
    expect(res.status).toBe(200);

    const answer = written.find((r) => r.shape === "uiAnswer");
    expect(answer).toBeDefined();
    expect(answer?.question_id).toBe("q-demand-1");
    expect(answer?.input_refs).toEqual(["qq-demand-1"]);

    const demand = written.find((r) => r.shape === "world_changed");
    expect(demand).toBeDefined();
    expect(demand?.question_id).toBe("q-demand-1");
    expect(demand?.input_refs).toEqual(["qq-demand-1"]);
    expect(String(demand?.what ?? "")).toContain("q-demand-1");
  });
});
