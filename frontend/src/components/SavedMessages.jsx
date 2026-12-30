import { useEffect, useState } from "react";
import { messagePreview } from "../chat/attachments";

const PAGE_SIZE = 50; // SAVED_PAGE_SIZE on the server

export default function SavedMessages({ user, load, onOpen, onUnsave, onClose }) {
  const [saved, setSaved] = useState(null); // null while loading
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let closed = false;
    load()
      .then((page) => { if (!closed) { setSaved(page); setHasMore(page.length === PAGE_SIZE); setError(""); } })
      .catch((e) => !closed && setError(e.message));
    return () => { closed = true; };
  }, [load, attempt]);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function loadMore() {
    try {
      const page = await load(saved[saved.length - 1].saved_id);
      setSaved((prev) => [...prev, ...page]);
      setHasMore(page.length === PAGE_SIZE);
    } catch (e) {
      setError(e.message);
    }
  }

  async function unsave(entry) {
    if (await onUnsave(entry.message.id)) setSaved((prev) => prev.filter((s) => s.saved_id !== entry.saved_id));
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal saved" role="dialog" aria-modal="true" aria-labelledby="saved-title" onClick={(e) => e.stopPropagation()}>
        <h3 id="saved-title">Saved messages</h3>
        <p>Only you can see this list. Messages are deleted after 30 days, saved ones too.</p>
        {error && <p role="alert">{error} <button className="btn btn-outline btn-sm" onClick={() => setAttempt((n) => n + 1)}>Retry</button></p>}
        {!saved && !error && <p role="status">Loading…</p>}
        {saved?.length === 0 && <p>Nothing saved yet. Choose “more”, then “Save” on a message.</p>}
        <ul>
          {saved?.map((s) => (
            <li key={s.saved_id}>
              <button className="saved-open" onClick={() => onOpen(s.message)}>
                <small>
                  {s.message.from_admin ? "Support" : user.is_admin ? s.customer : "You"}
                  {user.is_admin && s.message.from_admin && ` to ${s.customer}`}
                  {" · "}{new Date(s.message.created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                </small>
                <span>{messagePreview(s.message)}</span>
              </button>
              <button className="icon-btn" onClick={() => unsave(s)} aria-label="Remove from saved">×</button>
            </li>
          ))}
        </ul>
        <div className="modal-actions">
          {hasMore && <button className="btn btn-outline" onClick={loadMore}>Load more</button>}
          <button className="btn btn-primary" onClick={onClose} autoFocus>Close</button>
        </div>
      </div>
    </div>
  );
}
