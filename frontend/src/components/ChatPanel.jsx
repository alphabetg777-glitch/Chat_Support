import { useEffect, useRef, useState } from "react";
import Avatar from "./Avatar";
import { useToast } from "./Toast";

const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Today";
  if (same(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function timeLabel(iso) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export default function ChatPanel({ user, conversation, messages, onSend, onEdit, onDelete, onBack, onToggleOpen, online, onClose }) {
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState("");
  const [image, setImage] = useState(null);
  const [lightbox, setLightbox] = useState(null);
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);
  const boxRef = useRef(null);
  const fileRef = useRef(null);
  const toast = useToast();

  useEffect(() => {
    const container = bottomRef.current?.parentElement;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages]);

  async function submit(e) {
    e?.preventDefault();
    const text = draft.trim();
    if ((!text && !image) || sending) return;
    setSending(true);
    try {
      if (await onSend(text, image)) {
        setDraft("");
        setImage(null);
        if (boxRef.current) boxRef.current.style.height = "auto";
      }
    } finally {
      setSending(false);
    }
  }

  function pick(e) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (!IMAGE_TYPES.has(f.type)) {
      toast("Only JPEG, PNG, GIF and WebP images are allowed.", "error");
      return;
    }
    if (f.size > MAX_IMAGE_SIZE) {
      toast("Images can be up to 20 MB.", "error");
      return;
    }
    setImage(f);
  }

  function composerKey(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  function grow(e) {
    e.target.style.height = "auto";
    e.target.style.height = Math.min(e.target.scrollHeight, 140) + "px";
  }

  function startEdit(m) {
    setEditingId(m.id);
    setEditText(m.text);
  }

  function saveEdit() {
    const text = editText.trim();
    if (text) onEdit(editingId, text);
    setEditingId(null);
  }

  // group consecutive same-sender messages; insert day separators
  const blocks = [];
  let lastDay = null, group = null;
  messages.forEach((m) => {
    const day = dayLabel(m.created);
    if (day !== lastDay) {
      blocks.push({ type: "day", key: `day-${m.created}`, label: day });
      lastDay = day;
      group = null;
    }
    if (!group || group.from_admin !== m.from_admin) {
      group = { type: "group", key: `g-${m.id}`, from_admin: m.from_admin, msgs: [] };
      blocks.push(group);
    }
    group.msgs.push(m);
  });

  const talkingTo = user.is_admin ? conversation?.customer : "Support team";

  return (
    <section className="chat-main">
      <div className="chat-head">
        {onBack && <button className="icon-btn back-btn" onClick={onBack} aria-label="Back">←</button>}
        <Avatar name={talkingTo || "?"} size={36} />
        <div className="who">
          <strong>{talkingTo}</strong>
          <small>
            {online ? "Online" : "Offline"}
            {" · "}
            {conversation?.is_open ? "Conversation open" : "Conversation closed"}
          </small>
        </div>
        {onClose && <button className="icon-btn" onClick={onClose} aria-label="Minimize support chat">×</button>}
        {onToggleOpen && (
          <button className="btn btn-outline btn-sm" onClick={onToggleOpen}>
            {conversation?.is_open ? "Close chat" : "Reopen chat"}
          </button>
        )}
      </div>

      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <span className="glyph">💬</span>
            <strong>No messages yet</strong>
            <span>Say hello to get the conversation started.</span>
          </div>
        )}
        {blocks.map((b) =>
          b.type === "day" ? (
            <div className="day-sep" key={b.key}>{b.label}</div>
          ) : (
            <div key={b.key} className={b.from_admin === user.is_admin ? "msg-group own" : "msg-group"}>
              {b.msgs.map((m, i) => (
                <div key={m.id} className={b.from_admin === user.is_admin ? "msg-row own" : "msg-row"}>
                  {b.from_admin !== user.is_admin &&
                    (i === b.msgs.length - 1
                      ? <Avatar name={talkingTo || "?"} size={26} />
                      : <span className="avatar-gap" />)}
                  <p className={`msg${m.image && !m.text ? " img-only" : ""}`}>
                    {editingId === m.id ? (
                      <span className="msg-edit-box">
                        <textarea
                          value={editText}
                          autoFocus
                          rows={3}
                          maxLength={2000}
                          onChange={(e) => setEditText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(); }
                            if (e.key === "Escape") setEditingId(null);
                          }}
                        />
                        <span className="row">
                          <button className="btn btn-primary btn-sm" onClick={saveEdit}>Save</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => setEditingId(null)}>Cancel</button>
                        </span>
                      </span>
                    ) : (
                      <>
                        {m.image && (
                          <img
                            className="msg-img"
                            src={m.image}
                            alt="attachment"
                            loading="lazy"
                            onClick={() => setLightbox(m.image)}
                          />
                        )}
                        {m.text}
                        <span className="meta">
                          {timeLabel(m.created)}
                          {m.edited && <span>· edited</span>}
                          {user.is_admin && m.text && (
                            <button className="msg-edit" onClick={() => startEdit(m)}>edit</button>
                          )}
                          {user.is_admin && onDelete && (
                            <button className="msg-delete" onClick={() => onDelete(m.id)}>delete</button>
                          )}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              ))}
            </div>
          )
        )}
        <div ref={bottomRef} />
      </div>

      {image && (
        <div className="attach-preview">
          <img src={URL.createObjectURL(image)} alt="to send" />
          <span>{image.name}</span>
          <button className="icon-btn" onClick={() => setImage(null)} aria-label="Remove" disabled={sending}>✕</button>
        </div>
      )}

      <form className="composer" onSubmit={submit}>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden onChange={pick} />
        <button type="button" className="attach" onClick={() => fileRef.current?.click()} aria-label="Attach image" disabled={sending}>🖼️</button>
        <textarea
          ref={boxRef}
          rows={1}
          value={draft}
          onChange={(e) => { setDraft(e.target.value); grow(e); }}
          onKeyDown={composerKey}
          placeholder="Type a message…"
          maxLength={2000}
        />
        {draft.length > 1800 && <span className="count">{2000 - draft.length}</span>}
        <button className="send" disabled={sending || (!draft.trim() && !image)} aria-label="Send">➤</button>
      </form>

      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="attachment" />
        </div>
      )}
    </section>
  );
}
