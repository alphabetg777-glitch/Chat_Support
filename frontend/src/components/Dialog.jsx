import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useEscape } from "./useEscape";

// A larger dialog with its own content; Modal is for yes/no questions. Drawn
// outside the chat window, which would otherwise cover part of it.
export default function Dialog({ title, className = "", onClose, children, actions }) {
  const titleId = useId();
  const box = useRef(null);
  useEscape(onClose);

  useEffect(() => {
    const before = document.activeElement;
    if (!box.current.contains(before)) box.current.focus();
    return () => before?.focus?.();
  }, []);

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal dialog ${className}`} ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}>
        <h3 id={titleId}>{title}</h3>
        {children}
        <div className="modal-actions">
          {actions}
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
