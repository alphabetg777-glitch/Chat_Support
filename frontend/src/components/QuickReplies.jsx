import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";

// Support's saved answers, edited in the Django admin. Picking one puts it in
// the message box, to change or send.
export default function QuickReplies({ load, onPick }) {
  const [open, setOpen] = useState(false);
  const [replies, setReplies] = useState(null); // null while loading
  const [error, setError] = useState("");
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function toggle() {
    setOpen(!open);
    if (open) return;
    setError("");
    load().then(setReplies).catch((e) => setError(e.message));
  }

  return (
    <div className="quick-replies" ref={ref} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <button type="button" className="attach" onClick={toggle} aria-expanded={open} aria-label="Quick replies" title="Quick replies"><Icon name="zap" size={22} /></button>
      {open && (
        <div className="quick-list" role="group" aria-label="Quick replies">
          {error && <p role="alert">{error}</p>}
          {!replies && !error && <p role="status">Loading…</p>}
          {replies?.length === 0 && <p>No quick replies yet. Add them in the Django admin.</p>}
          {replies?.map((r) => (
            <button type="button" key={r.id} onClick={() => { setOpen(false); onPick(r.text); }}>
              <strong>{r.title}</strong><small>{r.text}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
