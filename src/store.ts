export interface Question {
  id: string;
  prompt: string;
  choices?: string[];
  open: boolean;
  answer?: unknown;
  answeredAt?: number;
  createdAt: number;
  updatedAt: number;
}
export interface RenderPolicy {
  recheck: { intervalMs: number; frameTtlMs: number };
  sessionMs: number;
  tokenOverrides: Record<string, string>;
}
export const DEFAULT_POLICY: RenderPolicy = {
  recheck: { intervalMs: 60_000, frameTtlMs: 300_000 },
  sessionMs: 2_592_000_000,
  tokenOverrides: {},
};

const TEMPLATE_RE = /\{\{[\s\S]*?\}\}/;
const TEST_ORIGIN_RE = /^(__test|test_probe|probe_)/i;
const POLICY_TOP_KEYS = new Set([
  "type", "call_id", "input_refs", "selection_ref", "vessel_id", "target_vessel_id",
  "action", "policy", "recheck", "sessionMs", "tokenOverrides",
]);
const RECHECK_KEYS = new Set(["intervalMs", "frameTtlMs"]);

function findTemplateOrProbe(v: unknown, path = ""): { refusal: "unrendered_template" | "test_origin"; detail: string } | null {
  if (typeof v === "string") {
    if (TEMPLATE_RE.test(v)) return { refusal: "unrendered_template", detail: `${path || "value"} contains an unrendered template token` };
    return null;
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const hit = findTemplateOrProbe(v[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (TEMPLATE_RE.test(k)) return { refusal: "unrendered_template", detail: `key '${k}' contains an unrendered template token` };
      if (TEST_ORIGIN_RE.test(k)) return { refusal: "test_origin", detail: `key '${k}' has test/probe origin` };
      const hit = findTemplateOrProbe(val, path ? `${path}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

const questions = new Map<string, Question>();
let policy: RenderPolicy = structuredClone(DEFAULT_POLICY);
let policyHistory: RenderPolicy[] = [];
type Listener = (ev: { type: string; data: unknown }) => void;
const listeners = new Set<Listener>();

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emit(type: string, data: unknown): void {
  for (const fn of listeners) try { fn({ type, data }); } catch {}
}
export function listQuestions(openOnly?: boolean): Question[] {
  const all = [...questions.values()].sort((a, b) => b.createdAt - a.createdAt);
  return openOnly === true ? all.filter((q) => q.open) : openOnly === false ? all.filter((q) => !q.open) : all;
}
export function getQuestion(id: string): Question | undefined { return questions.get(id); }
export function upsertQuestion(q: Omit<Question, "createdAt" | "updatedAt"> & { createdAt?: number; updatedAt?: number }): Question {
  const now = Date.now(), prev = questions.get(q.id);
  const next: Question = { ...prev, ...q, createdAt: q.createdAt ?? prev?.createdAt ?? now, updatedAt: q.updatedAt ?? now };
  questions.set(next.id, next);
  emit("question", next);
  return next;
}
export function recordAnswer(id: string, answer: unknown, at = Date.now()): Question | null {
  const q = questions.get(id);
  if (!q) return null;
  const next: Question = { ...q, open: false, answer, answeredAt: at, updatedAt: at };
  questions.set(id, next);
  emit("question", next);
  return next;
}
export function getRenderPolicy(): RenderPolicy { return policy; }
export function setRenderPolicy(patch: Partial<RenderPolicy>): RenderPolicy {
  const sessionMs = typeof patch.sessionMs === "number" && Number.isFinite(patch.sessionMs) && patch.sessionMs >= 60_000 && patch.sessionMs <= 7_776_000_000
    ? patch.sessionMs
    : policy.sessionMs;
  policy = {
    recheck: { ...policy.recheck, ...(patch.recheck ?? {}) },
    sessionMs,
    tokenOverrides: { ...policy.tokenOverrides, ...(patch.tokenOverrides ?? {}) },
  };
  emit("policy", policy);
  return policy;
}
export function undoRenderPolicy(): RenderPolicy | null {
  const prev = policyHistory.pop();
  if (!prev) return null;
  policy = structuredClone(prev);
  emit("policy", policy);
  return policy;
}
export function applyRenderPolicyWrite(raw: unknown): { ok: true; policy: RenderPolicy } | { ok: false; refusal: string; detail: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, refusal: "policy", detail: "renderPolicy_write body must be an object" };
  }
  const obj = raw as Record<string, unknown>;
  const unknownTop = Object.keys(obj).filter((k) => !POLICY_TOP_KEYS.has(k));
  if (unknownTop.length > 0) {
    return { ok: false, refusal: "unknown_field", detail: `unknown renderPolicy fields: ${unknownTop.join(", ")}` };
  }
  if (obj.action === "undo") {
    const restored = undoRenderPolicy();
    if (!restored) return { ok: false, refusal: "nothing_to_undo", detail: "no prior renderPolicy revision to restore" };
    return { ok: true, policy: restored };
  }
  if (obj.action === "default") {
    policyHistory.push(structuredClone(policy));
    policy = structuredClone(DEFAULT_POLICY);
    emit("policy", policy);
    return { ok: true, policy };
  }
  const src = obj.policy !== undefined ? obj.policy : obj;
  if (!src || typeof src !== "object" || Array.isArray(src)) {
    return { ok: false, refusal: "policy", detail: "policy must be an object" };
  }
  const srcObj = src as Record<string, unknown>;
  const unknownInner = Object.keys(srcObj).filter((k) => !POLICY_TOP_KEYS.has(k));
  if (unknownInner.length > 0) {
    return { ok: false, refusal: "unknown_field", detail: `unknown renderPolicy fields: ${unknownInner.join(", ")}` };
  }
  const bad = findTemplateOrProbe(srcObj);
  if (bad) return { ok: false, refusal: bad.refusal, detail: bad.detail };

  const patch: Partial<RenderPolicy> = {};
  if (srcObj.recheck !== undefined) {
    if (!srcObj.recheck || typeof srcObj.recheck !== "object" || Array.isArray(srcObj.recheck)) {
      return { ok: false, refusal: "recheck", detail: "recheck must be an object" };
    }
    const rc = srcObj.recheck as Record<string, unknown>;
    const badRc = Object.keys(rc).filter((k) => !RECHECK_KEYS.has(k));
    if (badRc.length > 0) return { ok: false, refusal: "unknown_field", detail: `unknown recheck fields: ${badRc.join(", ")}` };
    const nextRc = { ...policy.recheck };
    if (rc.intervalMs !== undefined) {
      if (typeof rc.intervalMs !== "number" || !Number.isFinite(rc.intervalMs) || rc.intervalMs < 5_000 || rc.intervalMs > 3_600_000) {
        return { ok: false, refusal: "out_of_range", detail: "recheck.intervalMs must be between 5000 and 3600000" };
      }
      nextRc.intervalMs = rc.intervalMs;
    }
    if (rc.frameTtlMs !== undefined) {
      if (typeof rc.frameTtlMs !== "number" || !Number.isFinite(rc.frameTtlMs) || rc.frameTtlMs < 10_000 || rc.frameTtlMs > 86_400_000) {
        return { ok: false, refusal: "out_of_range", detail: "recheck.frameTtlMs must be between 10000 and 86400000" };
      }
      nextRc.frameTtlMs = rc.frameTtlMs;
    }
    patch.recheck = nextRc;
  }
  if (srcObj.sessionMs !== undefined) {
    if (typeof srcObj.sessionMs !== "number" || !Number.isFinite(srcObj.sessionMs) || srcObj.sessionMs < 60_000 || srcObj.sessionMs > 7_776_000_000) {
      return { ok: false, refusal: "out_of_range", detail: "sessionMs must be between 60000 and 7776000000" };
    }
    patch.sessionMs = srcObj.sessionMs;
  }
  if (srcObj.tokenOverrides !== undefined) {
    if (!srcObj.tokenOverrides || typeof srcObj.tokenOverrides !== "object" || Array.isArray(srcObj.tokenOverrides)) {
      return { ok: false, refusal: "tokenOverrides", detail: "tokenOverrides must be a string map" };
    }
    const map = srcObj.tokenOverrides as Record<string, unknown>;
    for (const [k, v] of Object.entries(map)) {
      if (typeof v !== "string") return { ok: false, refusal: "tokenOverrides", detail: `tokenOverrides.${k} must be a string` };
    }
    patch.tokenOverrides = map as Record<string, string>;
  }
  policyHistory.push(structuredClone(policy));
  if (policyHistory.length > 16) policyHistory.shift();
  return { ok: true, policy: setRenderPolicy(patch) };
}
export function counts(): { questions: number; openQuestions: number; subscribers: number } {
  const all = [...questions.values()];
  return { questions: all.length, openQuestions: all.filter((q) => q.open).length, subscribers: listeners.size };
}
export function clearStoreForTests(): void {
  questions.clear();
  policy = structuredClone(DEFAULT_POLICY);
  policyHistory = [];
}
