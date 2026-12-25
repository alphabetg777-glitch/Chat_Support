import { useState } from "react";
import Avatar from "./Avatar";

export default function ConversationList({ chats, activeId, unread, online, onSelect }) {
  const [q, setQ] = useState("");
  const filtered = chats
    .filter((c) => c.customer.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => (a.is_open === b.is_open ? 0 : a.is_open ? -1 : 1));

  return (
    <aside className="chat-list">
      <div className="search">
        <input
          className="input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search conversations…"
        />
      </div>
      <div className="items">
        {filtered.length === 0 && (
          <p className="muted">
            {q ? "No conversations match your search." : "No conversations yet."}
          </p>
        )}
        {filtered.map((c) => (
          <button
            key={c.id}
            className={c.id === activeId ? "convo active" : c.is_open ? "convo" : "convo closed"}
            onClick={() => onSelect(c.id)}
          >
            <Avatar name={c.customer} size={38} />
            <span className="info">
              <span className="top">
                <strong>
                  <span className={online?.has(c.customer_id) ? "dot on" : "dot"} title={online?.has(c.customer_id) ? "Online" : "Offline"} />
                  {c.customer}
                </strong>
                <span className={`badge ${c.is_open ? "badge-open" : "badge-closed"}`}>
                  {c.is_open ? "open" : "closed"}
                </span>
              </span>
              <p className="preview">{c.last || "No messages yet"}</p>
            </span>
            {unread[c.id] > 0 && <span className="unread">{unread[c.id]}</span>}
          </button>
        ))}
      </div>
    </aside>
  );
}
