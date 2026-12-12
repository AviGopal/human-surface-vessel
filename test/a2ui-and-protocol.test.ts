import { describe, expect, test } from "bun:test";
import { DISCOVERY_SHAPES } from "../src/config.ts";
import { REGISTRATION_PAYLOAD } from "../src/discovery-registration.ts";
import { app } from "../src/index.ts";
import { applyRenderPolicyWrite, clearStoreForTests, DEFAULT_POLICY, getRenderPolicy } from "../src/store.ts";
import { applyViewWrite, CATALOG_ID, clearViewsForTests, currentView, recordInvalidLoadedView, validateComponents } from "../src/ui-views.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readBoxInput } from "../ui/src/api/client.ts";
import { formatRowDetails, formatRowSummary } from "../ui/src/lib/formatRow.ts";
import { resolveJsonPointer } from "../ui/src/components/Primitives.tsx";

describe("A2UI v0.9 protocol, write checks, undo, session policy, and 9-shape inputs", () => {
  test("[MUST-FAIL] all 9 DISCOVERY_SHAPES have declared shape_inputs and shape_descriptions", () => {
    const inputs = Object.keys(REGISTRATION_PAYLOAD.shape_inputs).sort();
    const descs = Object.keys(REGISTRATION_PAYLOAD.shape_descriptions).sort();
    const expected = [...DISCOVERY_SHAPES].sort();
    expect(inputs).toEqual(expected);
    expect(descs).toEqual(expected);
  });

  test("[MUST-FAIL] accepts valid A2UI v0.9 components + RFC 6901 bindings, supports undo, and falls back safely on invalid views", () => {
    clearViewsForTests();
    const res = applyViewWrite({
      region: "landing",
      catalogId: CATALOG_ID,
      reads: {
        asks: { type: "record_read", shape: "world_changed" },
        gaps: { type: "record_read", shape: "gap", latest_by: "gap_id", where: { status: "open" } },
      },
      components: [
        { id: "root", component: "Stack", children: ["sec_asks", "sec_gaps"] },
        { id: "sec_asks", component: "Card", children: ["h_asks", "l_asks"] },
        { id: "h_asks", component: "Heading", level: 2, text: "Threads", count: { path: "/reads/asks" } },
        { id: "l_asks", component: "List", data: { path: "/reads/asks" }, item: "t_ask", newest: true, show: 5 },
        { id: "t_ask", component: "Text", text: { path: "/what" }, about: true },
        { id: "sec_gaps", component: "Card", children: ["h_gaps", "l_gaps"] },
        { id: "h_gaps", component: "Heading", level: 2, text: "Open problems", count: { path: "/reads/gaps" } },
        { id: "l_gaps", component: "List", data: { path: "/reads/gaps" }, item: "t_gap" },
        { id: "t_gap", component: "Text", text: { path: "/summary" }, judge: "outcome" },
      ],
    }, "walk-vessel");

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.view.isComponentView).toBe(true);
    expect(res.view.catalogId).toBe(CATALOG_ID);
    expect(res.view.entries.length).toBe(2);

    // RFC 6901 pointer decoding (including ~0 and ~1 escapes)
    expect(resolveJsonPointer({ reads: { asks: [{ what: "hello" }] }, "a/b": { "c~d": 42 } }, "/reads/asks/0/what")).toBe("hello");
    expect(resolveJsonPointer({ "a/b": { "c~d": 42 } }, "/a~1b/c~0d")).toBe(42);

    // Undo restores default view cleanly
    const undone = applyViewWrite({ region: "landing", action: "undo" }, "person");
    expect(undone.ok).toBe(true);
    if (undone.ok) {
      expect(undone.view.undoOf).toBe(res.view.revision);
      expect(undone.view.isDefault).toBe(true);
    }

    // Fail-safe fallback marks notDrawn without losing the active valid view
    recordInvalidLoadedView("landing", "landing@99", "unknown_primitive", "bad widget");
    const cur = currentView("landing");
    expect(cur.notDrawn?.refusal).toBe("unknown_primitive");
    expect(cur.entries.length).toBeGreaterThan(0);
  });

  test("[MUST-FAIL] uiView_write refuses template tokens, unknown primitives, bad pointers, cycles, unknown fields, and test origins", () => {
    clearViewsForTests();
    const tpl = applyViewWrite({ region: "landing", entries: [{ pointer: { type: "record_read", shape: "gap" }, form: "rows", title: "{{bad}}" }] }, "walk");
    expect(tpl.ok).toBe(false);
    if (!tpl.ok) expect(tpl.refusal).toBe("unrendered_template");

    const unk = applyViewWrite({ region: "landing", mysteryField: 123, action: "default" }, "walk");
    expect(unk.ok).toBe(false);
    if (!unk.ok) expect(unk.refusal).toBe("unknown_field");

    const probe = applyViewWrite({ region: "landing", variant: "test_probe_1", action: "default" }, "walk");
    expect(probe.ok).toBe(false);
    if (!probe.ok) expect(probe.refusal).toBe("test_origin");

    const badPrim = validateComponents([{ id: "root", component: "ScriptTag" }], {});
    expect(badPrim.ok).toBe(false);
    if (!badPrim.ok) expect(badPrim.refusal).toBe("unknown_primitive");

    const badPtr = validateComponents([{ id: "root", component: "List", data: { path: "/reads/missing" } }], {});
    expect(badPtr.ok).toBe(false);
    if (!badPtr.ok) expect(badPtr.refusal).toBe("unresolved_binding");

    const cyc = validateComponents([
      { id: "a", component: "Stack", children: ["b"] },
      { id: "b", component: "Stack", children: ["a"] },
    ], {});
    expect(cyc.ok).toBe(false);
    if (!cyc.ok) expect(cyc.refusal).toBe("cycle");
  });

  test("[MUST-FAIL] renderPolicy defaults sessionMs to 30 days, validates writes, and supports undo", () => {
    clearStoreForTests();
    expect(DEFAULT_POLICY.sessionMs).toBe(2_592_000_000);
    expect(getRenderPolicy().sessionMs).toBe(2_592_000_000);

    const badRange = applyRenderPolicyWrite({ sessionMs: 100 });
    expect(badRange.ok).toBe(false);
    if (!badRange.ok) expect(badRange.refusal).toBe("out_of_range");

    const badField = applyRenderPolicyWrite({ unusedKnob: true });
    expect(badField.ok).toBe(false);
    if (!badField.ok) expect(badField.refusal).toBe("unknown_field");

    const badTpl = applyRenderPolicyWrite({ tokenOverrides: { accent: "{{color}}" } });
    expect(badTpl.ok).toBe(false);
    if (!badTpl.ok) expect(badTpl.refusal).toBe("unrendered_template");

    const updated = applyRenderPolicyWrite({ sessionMs: 86_400_000 });
    expect(updated.ok).toBe(true);
    expect(getRenderPolicy().sessionMs).toBe(86_400_000);

    const reverted = applyRenderPolicyWrite({ action: "undo" });
    expect(reverted.ok).toBe(true);
    expect(getRenderPolicy().sessionMs).toBe(2_592_000_000);
  });

  test("[MUST-FAIL] readBoxInput reads the same words differently by context and refuses bare unfinished prefixes", () => {
    expect(readBoxInput("wrong:", null).kind).toBe("unfinished");
    expect(readBoxInput("hard to read:", null).kind).toBe("unfinished");
    expect(readBoxInput("undo", null).kind).toBe("undo");
    expect(readBoxInput("Seattle", null)).toEqual({ kind: "ask", text: "Seattle", echo: "New ask" });
    expect(readBoxInput("Seattle", { kind: "question", id: "q1", label: "City?" })).toEqual({ kind: "answer", questionId: "q1", answer: "Seattle", echo: "Answer" });
    expect(readBoxInput("skip", { kind: "question", id: "q1", label: "City?" })).toEqual({ kind: "answer", questionId: "q1", answer: "declined", echo: "Declined" });
    expect(readBoxInput("Right", { kind: "outcome", id: "a1", label: "Ans", judge: "outcome", row: { id: "a1" } }).kind).toBe("verdict");
    expect(readBoxInput("Wrong: missing error check", { kind: "outcome", id: "a1", label: "Ans", judge: "outcome", row: { id: "a1" } })).toEqual({
      kind: "verdict", judge: "outcome", row: { id: "a1" }, r: 0, why: "missing error check", followup: "missing error check", echo: "Verdict · wrong + follow-up",
    });
    expect(readBoxInput("Right, also add a test", { kind: "land", id: "d1", label: "Diff", judge: "land", row: { id: "d1", repo: "walk-vessel", tree: "a".repeat(40) } })).toEqual({
      kind: "verdict", judge: "land", row: { id: "d1", repo: "walk-vessel", tree: "a".repeat(40) }, r: 1, why: "also add a test", followup: "also add a test", echo: "Verdict · right + follow-up",
    });
    expect(readBoxInput("and Madrid?", { kind: "outcome", id: "a1", label: "Ans", judge: "outcome", row: { id: "a1" } })).toEqual({ kind: "followup", text: "and Madrid?", cites: ["a1"], echo: "Follow-up" });
  });

  test("[MUST-FAIL] UI dist bundle matches ui/src source digest when ui/src is present", async () => {
    const { bundleStatus } = await import("../src/ui-view.ts");
    const st = bundleStatus();
    expect(st.matches_source).toBe(true);
  });

  test("[MUST-FAIL] refuseForeignOriginWrites allows mapped host-port same-origin writes and refuses cross-port and cross-site origins", async () => {
    const okRes = await app.request("http://127.0.0.1:18310/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "127.0.0.1:18310", Origin: "http://127.0.0.1:18310" },
      body: JSON.stringify({}),
    });
    expect(okRes.status).toBe(400);
    expect(await okRes.json()).toEqual({ error: "key_required" });

    const crossPort = await app.request("http://127.0.0.1:18310/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "127.0.0.1:18310", Origin: "http://127.0.0.1:3000" },
      body: JSON.stringify({}),
    });
    expect(crossPort.status).toBe(403);
    expect(await crossPort.json()).toEqual({ error: "foreign_origin_refused" });

    const crossSite = await app.request("http://127.0.0.1:18310/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "127.0.0.1:18310", Origin: "https://evil.example" },
      body: JSON.stringify({}),
    });
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual({ error: "foreign_origin_refused" });
  });

  test("[MUST-FAIL] formatRowSummary renders activity_template, request, gitDiff, and details legibly; styles enforce dark-OS contrast; client_claim is accepted", () => {
    const tpl = formatRowSummary({
      id: "f9f1725c33f15b98fd292028b91fd8a94ef3ff63dfbec88d6db1de9de39b6d0c",
      shape: "activity_template",
      sig: { in: ["gap"], out: ["gitWorktree"] },
      calls: [{ shape: "git_worktree" }],
      own_stats: { n: 4, rate: 0.75 },
    }, ["id"]);
    expect(tpl.headline).toBe("When gap → git_worktree ⇒ gitWorktree");
    expect(tpl.subline).toBe("4 runs · 75% success");
    expect(tpl.headline).not.toContain("f9f1725c");

    const req = formatRowSummary({
      shape: "request",
      pointer: { type: "git_worktree", repo: "walk-vessel" },
      why: "Create worktree to fix stall check",
      producer: "google/gemini-3.8-flash",
      root: "5faadf264eb4faa4",
    });
    expect(req.headline).toBe("Next: git_worktree — Create worktree to fix stall check");
    expect(req.subline).toContain("google/gemini-3.8-flash");

    const gd = formatRowSummary({
      shape: "gitDiff",
      repo: "human-surface-vessel",
      tree: "abcdef1234567890",
      diff: "+color: var(--fg);\n-old",
    });
    expect(gd.headline).toContain("human-surface-vessel");
    expect(gd.diff).toBe("+color: var(--fg);\n-old");

    const details = formatRowDetails({
      id: "abc",
      seq: 42,
      sig: { in: ["gap"], out: ["gitWorktree"] },
      input_refs: ["ref1", "ref2"],
      uses: ["u1"],
      diff: "+line",
    }, true);
    expect(details.sig).toEqual({ in: ["gap"], out: ["gitWorktree"] });
    expect("input_refs" in details).toBe(false);
    expect("uses" in details).toBe(false);
    expect("diff" in details).toBe(false);

    const css = readFileSync(resolve(import.meta.dir, "../ui/src/styles.css"), "utf8");
    expect(css).toContain("color-scheme: light");
    expect(css).toMatch(/button\s*\{[^}]*color:\s*var\(--fg\)/);

    clearViewsForTests();
    const withClaim = applyViewWrite({ region: "landing", action: "default", client_claim: "mcp" }, "operator");
    expect(withClaim.ok).toBe(true);
  });
});
