import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { linkExpired } from "../chat/attachments";
import { copyText } from "../chat/copyText";
import { lastSeenLabel } from "../chat/lastSeen";
import { quoteFrom } from "../chat/messageList";
import Avatar from "./Avatar";
import Composer from "./Composer";
import DocumentMessage from "./DocumentMessage";
import Gallery from "./Gallery";
import MessageFooter from "./MessageFooter";
import MessageQuote from "./MessageQuote";
import Modal from "./Modal";
import PhotoViewer from "./PhotoViewer";
import PinnedBanner from "./PinnedBanner";
import { useToast } from "./Toast";
import VoiceMessage from "./VoiceMessage";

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

const NEAR = 80; // px from an edge that counts as being there

// Follow new messages while the reader is at the bottom; otherwise keep what
// they are reading in place, including when older messages load above it.
// `live` is false while showing a stretch of history that ends before the
// newest message; there, reaching the bottom loads more.
function useChatScroll(conversationId, messages, live, onLoadOlder, onLoadNewer) {
  const boxRef = useRef(null);
  const seen = useRef({});
  const follow = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  function toBottom() {
    const box = boxRef.current;
    follow.current = true;
    setAtBottom(true);
    box.scrollTop = box.scrollHeight;
  }

  useLayoutEffect(() => {
    const box = boxRef.current;
    const prev = seen.current;
    const last = messages[messages.length - 1];
    const now = {
      conversationId,
      first: messages.length ? keyOf(messages[0]) : null,
      last: last ? keyOf(last) : null,
      height: box.scrollHeight,
    };
    seen.current = now;
    const switched = prev.conversationId !== conversationId;
    const sentByMe = last?.pending && now.last !== prev.last;
    if (switched || sentByMe) follow.current = true;
    if (follow.current) box.scrollTop = box.scrollHeight;
    else if (now.first !== prev.first && now.last === prev.last) box.scrollTop += now.height - prev.height;
  });

  // Opening the widget, the phone keyboard and window resizes change the height.
  useEffect(() => {
    const box = boxRef.current;
    const observer = new ResizeObserver(() => {
      if (follow.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  function onScroll() {
    const box = boxRef.current;
    if (!box.clientHeight) return; // hidden
    const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR;
    follow.current = nearEnd && live;
    setAtBottom(follow.current);
    if (nearEnd && !live) onLoadNewer();
    else if (box.scrollTop < NEAR && !follow.current) onLoadOlder();
  }

  function onImageLoad() {
    if (follow.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }

  // Returns false if the message isn't loaded.
  function jumpTo(id) {
    const row = boxRef.current.querySelector(`[data-message="${id}"]`);
    if (!row) return false;
    follow.current = false;
    row.scrollIntoView({ block: "center" });
    row.animate([{ background: "var(--accent-border)" }, { background: "transparent" }], 1500);
    return true;
  }

  return { boxRef, atBottom, toBottom, jumpTo, onScroll, onImageLoad };
}

// Stays the same when a message being sent becomes a saved one.
const keyOf = (m) => m.client_id || m.id;

export default function ChatPanel({
  user, conversation, messages, loaded, failed, hasMore, reconnecting, online, lastSeen,
  onSend, onRetry, onDiscard, onLoadOlder, onReload, onEdit, onDelete, onBack, onToggleOpen, onClose,
  typing, onTyping, onStopTyping, onAtBottom,
  hasNewer, pins, focus, onFocused, onGoTo, onGoLive, onLoadNewer, onReact, onPin, onSave, onRefreshLink, onScreen, onSearch, onLoadMedia, onCall, inCall,
}) {
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState("");
  const [photo, setPhoto] = useState(null); // the message whose photo is open
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [untrusted, setUntrusted] = useState(null); // a customer's document support is about to open
  const [drafts] = useState(() => new Map()); // unsent text per conversation
  const [replyIds, setReplyIds] = useState({}); // conversation id -> message being replied to
  const toast = useToast();
  const { boxRef, atBottom, toBottom, jumpTo, onScroll, onImageLoad } =
    useChatScroll(conversation.id, messages, !hasNewer, onLoadOlder, onLoadNewer);

  useEffect(() => onAtBottom(atBottom), [atBottom, onAtBottom]);

  // After useChatScroll's own effect, so this has the last word on position.
  useLayoutEffect(() => {
    if (focus?.conversation !== conversation.id) return;
    jumpTo(focus.id);
    onFocused();
  });

  const byId = new Map(messages.map((m) => [m.id, m]));
  const replyMessage = byId.get(replyIds[conversation.id]);
  const setReply = (id) => setReplyIds((prev) => ({ ...prev, [conversation.id]: id }));

  function sideName(fromAdmin) {
    if (fromAdmin) return user.is_admin ? "Support" : "Support team";
    return user.is_admin ? conversation.customer : "You";
  }

  // The loaded original is fresher than the copy that came with the reply.
  function quoteOf(m) {
    const original = byId.get(m.reply.id);
    return original ? quoteFrom(original) : m.reply;
  }

  function goTo(id) {
    if (!jumpTo(id)) onGoTo(conversation.id, id);
  }

  async function copy(text) {
    if (await copyText(text)) toast("Copied.");
    else toast("Couldn't copy the message.", "error");
  }

  function openDocument(m) {
    if (user.is_admin && !m.from_admin) setUntrusted(m);
    else download(m);
  }

  async function download(m) {
    setUntrusted(null);
    let url = m.file.url;
    if (linkExpired(url)) url = await onRefreshLink(conversation.id, m.id, url);
    if (!url || linkExpired(url)) return toast("Couldn't get the document. Check your connection and try again.", "error");
    const link = document.createElement("a");
    link.href = url;
    link.download = m.file.name;
    link.click();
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

  const handlers = {
    retry: onRetry, discard: onDiscard, reply: setReply, react: onReact, pin: onPin, save: onSave, copy,
    edit: user.is_admin ? startEdit : undefined,
    remove: user.is_admin ? onDelete : undefined,
  };

  // group consecutive same-sender messages; insert day separators
  const blocks = [];
  let lastDay = null, group = null;
  messages.forEach((m) => {
    const day = dayLabel(m.created);
    if (day !== lastDay) {
      blocks.push({ type: "day", key: `day-${keyOf(m)}`, label: day });
      lastDay = day;
      group = null;
    }
    if (!group || group.from_admin !== m.from_admin) {
      group = { type: "group", key: `g-${keyOf(m)}`, from_admin: m.from_admin, msgs: [] };
      blocks.push(group);
    }
    group.msgs.push(m);
  });

  const talkingTo = user.is_admin ? conversation.customer : "Support team";

  return (
    <section className="chat-main">
      <div className="chat-head">
        {onBack && <button className="icon-btn back-btn" onClick={onBack} aria-label="Back">←</button>}
        <Avatar name={talkingTo || "?"} size={36} />
        <div className="who">
          <strong>{talkingTo}</strong>
          <small>
            {reconnecting ? "Reconnecting…" : online ? "Online" : lastSeen ? lastSeenLabel(lastSeen) : "Offline"}
            {" · "}
            {conversation.is_open ? "Conversation open" : "Conversation closed"}
          </small>
        </div>
        {onCall && (
          <button className="icon-btn" onClick={() => onCall(conversation.id)} disabled={!online || inCall} aria-label="Start an audio call"
            title={online ? "Start an audio call" : "The customer isn't online"}>📞</button>
        )}
        <button className="icon-btn" onClick={onSearch} aria-label="Search this chat" title="Search this chat">🔍</button>
        <button className="icon-btn" onClick={() => setGalleryOpen(true)} aria-label="Photos, files and links" title="Photos, files and links">🗂️</button>
        {onClose && <button className="icon-btn" onClick={onClose} aria-label="Minimize support chat">×</button>}
        {onToggleOpen && (
          <button className="btn btn-outline btn-sm" onClick={onToggleOpen}>
            {conversation.is_open ? "Close chat" : "Reopen chat"}
          </button>
        )}
      </div>

      <PinnedBanner pins={pins} onOpen={goTo} onUnpin={(id) => onPin(id, false)} />

      <div className="messages" ref={boxRef} onScroll={onScroll}>
        {hasMore && <button className="btn btn-ghost btn-sm load-older" onClick={onLoadOlder}>Load older messages</button>}
        {!loaded && messages.length === 0 && (
          <div className="empty" role="status">
            {failed
              ? <><span>Couldn't load messages.</span><button className="btn btn-outline btn-sm" onClick={onReload}>Retry</button></>
              : <span>Loading messages…</span>}
          </div>
        )}
        {loaded && messages.length === 0 && (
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
                <div key={keyOf(m)} data-message={m.id} className={b.from_admin === user.is_admin ? "msg-row own" : "msg-row"}>
                  {b.from_admin !== user.is_admin &&
                    (i === b.msgs.length - 1
                      ? <Avatar name={talkingTo || "?"} size={26} />
                      : <span className="avatar-gap" />)}
                  <p className={`msg${m.image && !m.text ? " img-only" : ""}${m.pending ? ` ${m.pending}` : ""}`}>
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
                        {m.reply && (
                          <MessageQuote quote={quoteOf(m)} name={sideName(quoteOf(m).from_admin)} onClick={() => goTo(m.reply.id)} />
                        )}
                        {m.image && (
                          <img
                            className="msg-img"
                            src={m.image}
                            alt="attachment"
                            loading="lazy"
                            onLoad={onImageLoad}
                            onError={() => !m.pending && onRefreshLink(conversation.id, m.id, m.image)}
                            onClick={() => setPhoto(m)}
                          />
                        )}
                        {m.audio && <VoiceMessage audio={m.audio} onLinkExpired={() => onRefreshLink(conversation.id, m.id, m.audio.url)} />}
                        {m.file && <DocumentMessage file={m.file} onOpen={() => openDocument(m)} />}
                        {m.text}
                        <MessageFooter message={m} own={b.from_admin === user.is_admin} user={user} time={timeLabel(m.created)} on={handlers} />
                      </>
                    )}
                  </p>
                </div>
              ))}
            </div>
          )
        )}
        {typing && (
          <div className="typing" role="status">
            {talkingTo} is {typing === "recording" ? "recording audio" : "typing"}<span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>
          </div>
        )}
        {(!atBottom || hasNewer) && <button className="btn btn-outline btn-sm to-latest" onClick={() => { if (hasNewer) onGoLive(); toBottom(); }}>↓ Latest messages</button>}
      </div>

      <Composer key={conversation.id} drafts={drafts} conversationId={conversation.id} onSend={onSend}
        replyTo={replyMessage && { message: replyMessage, quote: quoteFrom(replyMessage), name: sideName(replyMessage.from_admin) }}
        onCancelReply={() => setReply(null)} onTyping={onTyping} onStopTyping={onStopTyping} onScreen={onScreen} />

      {galleryOpen && (
        <Gallery load={onLoadMedia} onPhoto={setPhoto} onDocument={openDocument} onClose={() => setGalleryOpen(false)}
          onGoTo={(id) => { setGalleryOpen(false); goTo(id); }} />
      )}

      {untrusted && (
        <Modal title="Open a customer's document?" confirmLabel="Download" onConfirm={() => download(untrusted)} onClose={() => setUntrusted(null)}>
          “{untrusted.file.name}” was sent by {conversation.customer} and has not been scanned for viruses. Only open it if you
          expected it, and don't turn on editing or follow links inside unless you trust them.
        </Modal>
      )}

      {photo && <PhotoViewer message={photo} onClose={() => setPhoto(null)} />}
    </section>
  );
}
