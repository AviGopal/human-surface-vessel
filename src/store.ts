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
  tokenOverrides: Record<string, string>;
}
export const DEFAULT_POLICY: RenderPolicy = {
  recheck: { intervalMs: 60_000, frameTtlMs: 300_000 },
  tokenOverrides: {},
};

const questions = new Map<string, Question>();
let policy: RenderPolicy = structuredClone(DEFAULT_POLICY);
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
  policy = {
    recheck: { ...policy.recheck, ...(patch.recheck ?? {}) },
    tokenOverrides: { ...policy.tokenOverrides, ...(patch.tokenOverrides ?? {}) },
  };
  emit("policy", policy);
  return policy;
}
export function counts(): { questions: number; openQuestions: number; subscribers: number } {
  const all = [...questions.values()];
  return { questions: all.length, openQuestions: all.filter((q) => q.open).length, subscribers: listeners.size };
}
export function clearStoreForTests(): void {
  questions.clear();
  policy = structuredClone(DEFAULT_POLICY);
}
