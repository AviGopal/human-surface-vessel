import { useEffect, useRef, type RefObject } from "react";
import { writeShown } from "../api/client";
import { ShownGate, shownOn, shownRow } from "../lib/shown";

export function useShownRecorder(root: RefObject<HTMLElement | null>, presentation: string | null, signedIn: boolean): void {
  const gate = useRef(new ShownGate());
  const latest = useRef(presentation);
  latest.current = presentation;

  useEffect(() => {
    const el = root.current;
    if (!signedIn || !el || typeof window === "undefined") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const later = (ms: number) => { if (timer !== null) clearTimeout(timer); timer = setTimeout(measure, ms); };
    function measure(): void {
      timer = null;
      if (stopped || document.visibilityState !== "visible") return;
      const shown = shownOn(el!, { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
      if (shown.length === 0) return;
      const now = Date.now(), due = gate.current.check(shown, now);
      if (due === "same") return;
      if (typeof due === "number") return later(due);
      gate.current.wrote(shown, now);
      void writeShown(shownRow(shown, window, new Date(now), latest.current)).then((ok) => { if (!ok) stopped = true; });
    }
    const settle = () => later(1000);
    const obs = new MutationObserver(settle);
    obs.observe(el, { childList: true, subtree: true });
    window.addEventListener("scroll", settle, { passive: true });
    window.addEventListener("resize", settle);
    document.addEventListener("visibilitychange", settle);
    settle();
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      obs.disconnect();
      window.removeEventListener("scroll", settle);
      window.removeEventListener("resize", settle);
      document.removeEventListener("visibilitychange", settle);
    };
  }, [signedIn, root, presentation !== null]);
}
