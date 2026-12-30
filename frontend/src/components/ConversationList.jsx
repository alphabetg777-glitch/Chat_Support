import { previewText } from "../chat/attachments";
import { useState } from "react";
import Avatar from "./Avatar";

export default function ConversationList({ chats, activeId, unread, online, onSelect, favoriteIds, favoritePending, onFavorite }) {
  const [q, setQ] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const filtered = chats
    .filter((c) => c.customer.toLowerCase().includes(q.trim().toLowerCase()))
    .filter((c) => !favoritesOnly || favoriteIds.has(c.customer_id))
    .sort((a, b) => (a.is_open === b.is_open ? 0 : a.is_open ? -1 : 1));

  return (
    <aside className="chat-list">
      <div className="search">
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search conversations…" aria-label="Search conversations" />
        <div className="favorite-filters" aria-label="Conversation filters">
          <button aria-pressed={!favoritesOnly} onClick={() => setFavoritesOnly(false)}>All customers</button>
          <button aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(true)}>Favorites</button>
        </div>
      </div>
      <div className="items">
        {filtered.length === 0 && <p className="muted">{favoritesOnly ? "No favorite conversations match." : q ? "No conversations match your search." : "No conversations yet."}</p>}
        {filtered.map((c) => (
          <div key={c.id} className={c.id === activeId ? "convo active" : c.is_open ? "convo" : "convo closed"}>
            <button className="convo-select" onClick={() => onSelect(c.id)} aria-current={c.id === activeId ? "true" : undefined}>
              <Avatar name={c.customer} size={38} />
              <span className="info">
                <span className="top">
                  <strong><span className={online?.has(c.customer_id) ? "dot on" : "dot"} title={online?.has(c.customer_id) ? "Online" : "Offline"} />{c.customer}</strong>
                  <span className={`badge ${c.is_open ? "badge-open" : "badge-closed"}`}>{c.is_open ? "open" : "closed"}</span>
                </span>
                <span className="preview">{previewText(c.last, c.last_kind, "No messages yet")}</span>
              </span>
              {unread[c.id] > 0 && <span className="unread">{unread[c.id]}</span>}
            </button>
            <button className="favorite-star" aria-pressed={favoriteIds.has(c.customer_id)} aria-label={`${favoriteIds.has(c.customer_id) ? "Unfavorite" : "Favorite"} ${c.customer}`} disabled={favoritePending.has(c.customer_id)} onClick={() => onFavorite(c.customer_id)}>{favoriteIds.has(c.customer_id) ? "★" : "☆"}</button>
          </div>
        ))}
      </div>
    </aside>
  );
}
