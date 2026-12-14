import { describe, expect, test } from "bun:test";
import { shownRow } from "../ui/src/lib/shown";

describe("human-surface exposure WAL lineage", () => {
  test("[MUST-FAIL] shownRow populates deduplicated input_refs from shown row IDs", () => {
    const fakeWin = {
      innerWidth: 1440,
      innerHeight: 900,
      document: { querySelectorAll: () => [] },
    } as unknown as Window;

    const row = shownRow(
      [
        { id: "ans-1", shape: "answer" },
        { id: "ans-2", shape: "answer" },
        { id: "ans-1", shape: "answer" },
      ],
      fakeWin,
      new Date("2026-12-13T00:00:00Z"),
      "surface",
    );

    expect(row.shape).toBe("exposure");
    expect(row.input_refs).toEqual(["ans-1", "ans-2"]);
  });
});
