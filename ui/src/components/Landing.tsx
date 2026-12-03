import { useRef, type ReactNode } from "react";
import type { UiViewState } from "../api/client";
import { Entries } from "./Entries";
import { useShownRecorder } from "../state/shownRecorder";

export function Landing({ view, viewError, signedIn, onAskAbout }: { view: UiViewState | undefined; viewError?: string | null; signedIn: boolean; onAskAbout: (id: string) => void }): ReactNode {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useShownRecorder(rootRef, view?.id ?? null, signedIn);

  if (!view) return <div className="sf-landing"><p className="sf-empty">{viewError ? `View error: ${viewError}` : "Loading view…"}</p></div>;
  return (
    <div className="sf-landing" ref={rootRef} data-view-id={view.id} data-view-revision={view.revision}>
      <div className="sf-view-meta">
        <span>{view.isDefault || view.drawsDefault ? "Default layout" : "Adapted layout"} · {view.id}</span>
        {view.notDrawn ? <span className="sf-warn">Newer layout not used ({view.notDrawn.refusal})</span> : null}
      </div>
      {view.above && view.above.length > 0 ? (
        <div className="sf-above" data-page-own=""><Entries entries={view.above} faces={view.faces} signedIn={signedIn} /></div>
      ) : null}
      <Entries entries={view.entries} faces={view.faces} signedIn={signedIn} onAskAbout={onAskAbout} />
    </div>
  );
}
