export interface FormattedRow {
  headline: string;
  subline?: string;
  diff?: string;
  pill?: string;
}

const HEX_ID_RE = /^[0-9a-f]{32,}$/i;
const HIDDEN_DETAIL_KEYS = new Set(["input_refs", "uses", "evidence_refs"]);

function cleanLongArrayText(raw: string): string {
  const m = /\[[\s\S]{80,}/.exec(raw);
  if (!m) return raw;
  const bracketPart = m[0];
  const commas = (bracketPart.match(/,/g) ?? []).length;
  const count = commas > 0 ? commas + 1 : 1;
  return `${raw.slice(0, m.index).replace(/[:\s]+$/, "")} (${count}+ items updated)`;
}

export function formatRowSummary(row: Record<string, unknown>, words?: string[]): FormattedRow {
  const shape = typeof row.shape === "string" ? row.shape : "";

  if (shape === "activity_template" || (row.sig && typeof row.sig === "object") || Array.isArray(row.calls)) {
    const sig = (row.sig && typeof row.sig === "object" ? row.sig : {}) as { in?: unknown; out?: unknown };
    const inShapes = Array.isArray(sig.in) && sig.in.length > 0 ? sig.in.map(String).join(" + ") : "any input";
    const outShapes = Array.isArray(sig.out) && sig.out.length > 0 ? sig.out.map(String).join(", ") : "";
    const calls = Array.isArray(row.calls)
      ? row.calls.map((c) => {
          if (!c || typeof c !== "object") return String(c);
          const sh = String((c as { shape?: unknown }).shape ?? "step");
          return sh === "activity_template" ? "composed habit" : sh;
        })
      : [];
    const steps = calls.length > 0 ? calls.join(" → ") : "direct";
    const stats = (row.own_stats && typeof row.own_stats === "object" ? row.own_stats : null) as { n?: unknown; rate?: unknown } | null;
    let subline = "newly compiled";
    if (stats && typeof stats.n === "number") {
      const pct = typeof stats.rate === "number" ? Math.round(stats.rate * 100) : 50;
      subline = `${stats.n} run${stats.n === 1 ? "" : "s"} · ${pct}% success`;
    }
    return {
      headline: `When ${inShapes} → ${steps}${outShapes ? ` ⇒ ${outShapes}` : ""}`,
      subline,
    };
  }

  if (shape === "request" || (row.why !== undefined && (row.pointer !== undefined || row.none !== undefined))) {
    const ptr = (row.pointer && typeof row.pointer === "object" ? row.pointer : null) as { type?: unknown } | null;
    const ptrType = typeof ptr?.type === "string" && ptr.type ? ptr.type : "";
    const actionLabel = ptrType ? `Next: ${ptrType}` : row.none ? "Concluded" : "Step";
    const reason = String(row.why || row.none || "").trim();
    const subParts = [
      typeof row.producer === "string" && row.producer ? row.producer : "",
      typeof row.root === "string" && row.root ? `thread ${row.root.slice(0, 8)}` : "",
    ].filter(Boolean);
    return {
      headline: reason ? `${actionLabel} — ${reason}` : actionLabel,
      subline: subParts.length > 0 ? subParts.join(" · ") : undefined,
    };
  }

  if (shape === "gitDiff" || typeof row.diff === "string") {
    const repo = typeof row.repo === "string" && row.repo ? row.repo : "repository";
    const msg = typeof row.message === "string" && row.message.trim() ? row.message.trim() : "Proposed code change";
    const tree = typeof row.tree === "string" && row.tree ? `tree ${row.tree.slice(0, 8)}` : "";
    const badge = (label: string, obj: unknown): string => {
      if (!obj || typeof obj !== "object") return "";
      const o = obj as { ran?: unknown; passed?: unknown };
      if (o.ran !== true) return "";
      return o.passed === true ? `${label} ✓` : `${label} ✗`;
    };
    const subParts = [
      tree,
      badge("typecheck", row.typecheck),
      badge("suite", row.suite),
      badge("check", row.check),
      row.truncated === true ? "diff summarized" : "",
    ].filter(Boolean);
    return {
      headline: `${repo} — ${msg}`,
      subline: subParts.length > 0 ? subParts.join(" · ") : undefined,
      diff: typeof row.diff === "string" ? row.diff : undefined,
    };
  }

  if (shape === "boundShape" || typeof row.shape_name === "string") {
    const name = String(row.shape_name ?? "");
    const target = typeof row.target === "string" && row.target ? ` → ${row.target}` : "";
    const desc = typeof row.description === "string" && row.description.trim() ? row.description.trim() : undefined;
    return { headline: `${name}${target}`, subline: desc };
  }

  if (shape === "gap" || typeof row.gap_id === "string") {
    const prefix = typeof row.repo === "string" && row.repo ? `${row.repo}: ` : "";
    const text = String(row.summary || row.claim || row.signature || row.gap_id || "Open problem");
    const cat = typeof row.category === "string" && row.category ? row.category.replace(/_/g, " ") : "";
    const gid = typeof row.gap_id === "string" ? row.gap_id : "";
    const subParts = [cat, gid].filter(Boolean);
    const pill = row.infra === true ? "Infra diagnostic" : row.walkable === true ? "Actionable" : undefined;
    return {
      headline: `${prefix}${text}`,
      subline: subParts.length > 0 ? subParts.join(" · ") : undefined,
      pill,
    };
  }

  if (shape === "world_changed" || typeof row.what === "string") {
    const rawWhat = String(row.what ?? "");
    return { headline: cleanLongArrayText(rawWhat) };
  }

  if (shape === "hop" || (typeof row.type === "string" && typeof row.state === "string")) {
    const tool = String(row.pointer_type || row.type || shape || "step");
    const st = String(row.state || row.phase || "");
    return { headline: st ? `${tool} (${st})` : tool };
  }

  const defaultKeys = ["what", "text", "summary", "claim", "signature", "shape_name", "prompt", "why", "r"];
  const onlyOpaqueId = Array.isArray(words) && words.length > 0 && words.every((w) => w === "id");
  const keys = !words || words.length === 0 || onlyOpaqueId ? defaultKeys : words;
  const parts = keys
    .map((k) => row[k])
    .filter((v) => v !== undefined && v !== null && v !== "" && !(typeof v === "string" && HEX_ID_RE.test(v)))
    .map((v) => (typeof v === "string" ? cleanLongArrayText(v) : JSON.stringify(v)));
  if (parts.length > 0) return { headline: parts.join(" · ") };

  const fallback = typeof row.id === "string" && HEX_ID_RE.test(row.id)
    ? `${shape || "record"} #${row.seq ?? row.id.slice(0, 8)}`
    : JSON.stringify(row).slice(0, 240);
  return { headline: fallback };
}

export function formatRowDetails(row: Record<string, unknown>, omitDiff = false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (HIDDEN_DETAIL_KEYS.has(k)) continue;
    if (omitDiff && k === "diff") continue;
    if (v === undefined) continue;
    out[k] = v;
  }
  return out;
}
