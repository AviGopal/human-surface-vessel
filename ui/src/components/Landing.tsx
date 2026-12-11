import { useRef, type ReactNode } from "react";
import type { BoxContext, UiViewState } from "../api/client";
import { Entries } from "./Entries";
import { A2uiRenderer } from "./Primitives";
import { useShownRecorder } from "../state/shownRecorder";

export function Landing({
  view,
  viewError,
  signedIn,
  refreshKey,
  onSelectContext,
}: {
  view: UiViewState | undefined;
  viewError?: string | null;
  signedIn: boolean;
  refreshKey: number;
  onSelectContext: (ctx: BoxContext, prefill?: string) => void;
}): ReactNode {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useShownRecorder(rootRef, view?.id ?? null, signedIn);

  if (!view) return <div className="sf-landing"><p className="sf-empty">{viewError ? `View error: ${viewError}` : "Loading…"}</p></div>;
  return (
    <div className="sf-landing" ref={rootRef} data-view-id={view.id} data-view-revision={view.revision}>
      {view.notDrawn ? (
        <div className="sf-view-meta">
          <span className="sf-mark sf-mark-warn"><span className="sf-dot" aria-hidden="true" />Fallback view ({view.notDrawn.refusal})</span>
        </div>
      ) : null}
      {view.above && view.above.length > 0 ? (
        <div className="sf-above" data-page-own="">
          <Entries entries={view.above} faces={view.faces} signedIn={signedIn} refreshKey={refreshKey} onSelectContext={onSelectContext} />
        </div>
      ) : null}
      {view.isComponentView && view.components && view.components.length > 0 ? (
        <A2uiRenderer components={view.components} reads={view.reads ?? {}} faces={view.faces} signedIn={signedIn} refreshKey={refreshKey} onSelectContext={onSelectContext} />
      ) : (
        <Entries entries={view.entries} faces={view.faces} signedIn={signedIn} refreshKey={refreshKey} onSelectContext={onSelectContext} />
      )}
    </div>
  );
}
