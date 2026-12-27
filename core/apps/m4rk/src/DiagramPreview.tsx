import { useEffect, useRef, useState } from "react";
import { exportScene } from "@excalidraw/excalidraw/scene/export";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { Spec } from "./api";

export type Preview = {
  kind: "compare" | "revise" | "flow";
  panels: { title: string; details?: string; elements: any[]; spec?: Spec }[];
};

// Render the exact same native shapes without mounting a second editable board
// or dispatching an update to history, autosave or connected peers.
export default function DiagramPreview({ preview, editor, onClose, onApply }: {
  preview: Preview;
  editor: ExcalidrawImperativeAPI;
  onClose: () => void;
  onApply: (specs: Spec[]) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [images, setImages] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const { panels, kind } = preview;
  useEffect(() => {
    const dialog = ref.current!;
    const owner = dialog.ownerDocument.defaultView!;
    const urls: string[] = [];
    let cancelled = false;
    dialog.showModal();
    void Promise.all(panels.map(async ({ elements }) => {
      const blob = await exportScene({
        type: "png",
        data: {
          elements,
          appState: editor.getAppState(),
          files: editor.getFiles(),
        },
        config: { scale: 1 },
      }) as Blob;
      if (cancelled) return "";
      const url = owner.URL.createObjectURL(blob);
      urls.push(url);
      return url;
    })).then(result => {
      if (!cancelled) setImages(result);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      urls.forEach(url => owner.URL.revokeObjectURL(url));
      dialog.close();
    };
  }, [editor, panels]);

  return (
    <dialog ref={ref} className="m4rk-preview" aria-labelledby="preview-title" onCancel={onClose}>
      <header className="m4rk-modal-head">
        <h2 id="preview-title">{kind === "compare" ? "Compare designs" : "Preview changes"}</h2>
        <button className="m4rk-btn ghost" onClick={onClose}>Close</button>
      </header>
      <p className="m4rk-muted">Private preview · Click a diagram to {zoom === null ? "enlarge" : "return"}. The board stays unchanged until you apply.</p>
      {failed ? <p role="alert">Preview could not be rendered. Try a smaller diagram.</p>
        : !images.length ? <p role="status">Rendering preview…</p> :
        <div className="preview-grid">
          {panels.map((panel, i) => zoom !== null && zoom !== i ? null : (
            <section key={i}>
              <h3>{panel.title}</h3>
              <button className="preview-image" onClick={() => setZoom(zoom === i ? null : i)}>
                <img alt={panel.title} src={images[i]} />
              </button>
              {panel.details && <p>{panel.details}</p>}
              {panel.spec && <button className="m4rk-btn primary" onClick={() => onApply([panel.spec!])}>
                {kind === "compare" ? "Place " + (i === 0 ? "A" : "B") : kind === "revise" ? "Apply revision" : "Place flow"}
              </button>}
            </section>
          ))}
        </div>}
      {kind === "compare" && images.length > 0 && zoom === null &&
        <footer><button className="m4rk-btn" onClick={() => onApply(panels.map(p => p.spec!))}>
          Place both side by side
        </button></footer>}
    </dialog>
  );
}
