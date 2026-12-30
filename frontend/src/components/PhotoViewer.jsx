import { createPortal } from "react-dom";
import { useEscape } from "./useEscape";

export default function PhotoViewer({ message: m, onClose }) {
  useEscape(onClose);
  const extension = m.image.match(/\.(\w+)$/)?.[1] || "jpg";
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Photo" onClick={onClose}>
      <img src={m.image} alt="attachment" />
      <div className="lightbox-actions" onClick={(e) => e.stopPropagation()}>
        {!m.pending && <a className="btn btn-outline" href={m.image} download={`photo-${new Date(m.created).toLocaleDateString("en-CA")}-${m.id}.${extension}`}>Download</a>}
        <button className="btn btn-primary" onClick={onClose} autoFocus>Close</button>
      </div>
    </div>,
    document.body,
  );
}
