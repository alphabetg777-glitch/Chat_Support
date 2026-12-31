import { useEffect, useState } from "react";
import { FIND_PAGE_SIZE } from "../chat/ChatStore";
import CallMessage from "./CallMessage";
import Dialog from "./Dialog";
import DocumentMessage from "./DocumentMessage";

const TABS = [["photos", "Photos"], ["files", "Files"], ["links", "Links"], ["calls", "Calls"]];
const EMPTY = { photos: "No photos in this chat.", files: "No documents in this chat.", links: "No links in this chat.", calls: "No calls in this chat." };

const dateOf = (m) => new Date(m.created).toLocaleDateString(undefined, { dateStyle: "medium" });

// A chat's photos, documents, links and calls. Voice notes are left out.
export default function Gallery({ user, load, onPhoto, onDocument, onGoTo, onClose }) {
  const [kind, setKind] = useState("photos");
  const [pages, setPages] = useState({}); // kind -> { items, hasMore }, once loaded
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const page = pages[kind];
  const missing = !page;

  useEffect(() => {
    if (!missing) return;
    let left = false;
    load(kind)
      .then((items) => !left && setPages((prev) => ({ ...prev, [kind]: { items, hasMore: items.length === FIND_PAGE_SIZE } })))
      .catch((e) => !left && setError(e.message));
    return () => { left = true; };
  }, [load, kind, missing, attempt]);

  async function loadMore() {
    const last = page.items[page.items.length - 1].id;
    try {
      const items = await load(kind, last);
      setPages((prev) => {
        const now = prev[kind];
        if (now.items[now.items.length - 1].id !== last) return prev; // pressed twice
        return { ...prev, [kind]: { items: [...now.items, ...items], hasMore: items.length === FIND_PAGE_SIZE } };
      });
    } catch (e) {
      setError(e.message);
    }
  }

  const shown = kind === "links" ? page?.items.filter((m) => m.links.length) : page?.items;
  const from = (m) => (
    <small>
      {m.from_admin ? "Support" : "Customer"} · {dateOf(m)} · <button className="link-btn" onClick={() => onGoTo(m.id)}>Show in chat</button>
    </small>
  );

  return (
    <Dialog title="Photos, files, links and calls" className="gallery" onClose={onClose}
      actions={page?.hasMore && <button className="btn btn-outline" onClick={loadMore}>Load more</button>}>
      <div className="favorite-filters" role="group" aria-label="What to show">
        {TABS.map(([key, label]) => (
          <button key={key} aria-pressed={kind === key} onClick={() => { setKind(key); setError(""); }}>{label}</button>
        ))}
      </div>
      {error && (
        <p role="alert">{error} <button className="btn btn-outline btn-sm" onClick={() => { setError(""); setAttempt((n) => n + 1); }}>Retry</button></p>
      )}
      {!page && !error && <p role="status">Loading…</p>}
      {shown?.length === 0 && !page.hasMore && <p>{EMPTY[kind]}</p>}
      <div className="gallery-items">
        {kind === "photos" && shown?.length > 0 && (
          <div className="photo-grid">
            {shown.map((m) => (
              <button key={m.id} onClick={() => onPhoto(m)} aria-label={`Photo from ${m.from_admin ? "support" : "customer"}, ${dateOf(m)}`}>
                <img src={m.image} alt="" loading="lazy" />
              </button>
            ))}
          </div>
        )}
        {kind === "files" && shown?.map((m) => (
          <div className="gallery-row" key={m.id}><DocumentMessage file={m.file} onOpen={() => onDocument(m)} />{from(m)}</div>
        ))}
        {kind === "calls" && shown?.map((m) => (
          <div className="gallery-row" key={m.id}>
            <CallMessage call={m.call} own={user.is_admin} />
            <small>{new Date(m.created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · <button className="link-btn" onClick={() => onGoTo(m.id)}>Show in chat</button></small>
          </div>
        ))}
        {kind === "links" && shown?.map((m) => (
          <div className="gallery-row" key={m.id}>
            {m.links.map((link) => <a key={link} href={link} target="_blank" rel="noopener noreferrer nofollow">{link}</a>)}
            {from(m)}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
