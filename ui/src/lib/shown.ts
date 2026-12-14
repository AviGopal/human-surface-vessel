export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface Shown { readonly id: string; readonly shape: string | null }
export const MIN_VISIBLE_FRACTION = 0.5;
export const SHOWN_MIN_MS = 60_000;
export const SHOWN_SELECTOR = ".sf-row[data-row], [data-solicitation-id]";

const area = (r: Rect) => Math.max(0, r.width) * Math.max(0, r.height);
const intersect = (a: Rect, b: Rect): Rect => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
};

export function shownOn(root: ParentNode, viewport: Rect): Shown[] {
  const out: Shown[] = [], seen = new Set<string>();
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(SHOWN_SELECTOR))) {
    const id = el.getAttribute("data-row") ?? el.getAttribute("data-solicitation-id");
    if (!id || seen.has(id)) continue;
    const b = el.getBoundingClientRect(), own = area(b);
    if (own <= 0 || area(intersect(b, viewport)) / own < MIN_VISIBLE_FRACTION) continue;
    seen.add(id);
    out.push({ id, shape: el.getAttribute("data-shape") });
  }
  return out;
}

export function shownRow(shown: readonly Shown[], win: Window, at: Date, presentation: string | null): Record<string, unknown> {
  const mod = Array.from(win.document.querySelectorAll<HTMLScriptElement>("script[src]")).find((s) => s.type === "module");
  const bundle = mod?.src ? mod.src.split("/").pop() ?? null : null;
  const input_refs = [...new Set(shown.map((s) => s.id).filter((id) => typeof id === "string" && id.length > 0))];
  return {
    shape: "exposure",
    shown: shown.map((s) => ({ id: s.id, shape: s.shape })),
    input_refs,
    at: at.toISOString(),
    viewport: win.innerWidth > 0 && win.innerHeight > 0 ? { width: win.innerWidth, height: win.innerHeight } : null,
    renderer_bundle: bundle,
    presentation,
  };
}

export class ShownGate {
  private last: string | null = null;
  private lastAt: number | null = null;
  check(shown: readonly Shown[], now: number): "same" | "write" | number {
    const key = shown.map((s) => s.id).sort().join("\n");
    if (key === this.last) return "same";
    if (this.lastAt !== null && now - this.lastAt < SHOWN_MIN_MS) return this.lastAt + SHOWN_MIN_MS - now;
    return "write";
  }
  wrote(shown: readonly Shown[], now: number): void {
    this.last = shown.map((s) => s.id).sort().join("\n");
    this.lastAt = now;
  }
}
