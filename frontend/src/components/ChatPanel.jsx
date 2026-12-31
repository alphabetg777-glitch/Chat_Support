import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { linkExpired } from "../chat/attachments";
import { copyText } from "../chat/copyText";
import { lastSeenLabel } from "../chat/lastSeen";
import { isMine, quoteFrom } from "../chat/messageList";
import Avatar from "./Avatar";
import CallMessage from "./CallMessage";
import Composer from "./Composer";
import DocumentMessage from "./DocumentMessage";
import Gallery from "./Gallery";
import Icon from "./Icon";
import MessageActions from "./MessageActions";
import MessageFooter from "./MessageFooter";
import MessageQuote from "./MessageQuote";
import Modal from "./Modal";
import PhotoViewer from "./PhotoViewer";
import PinnedBanner from "./PinnedBanner";
import SwipeToReply from "./SwipeToReply";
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
  onSend, onRetry, onDiscard, onLoadOlder, onReload, onEdit, onDelete, onBack, onToggleOpen,
  typing, onTyping, onStopTyping, onAtBottom,
  hasNewer, pins, focus, onFocused, onGoTo, onGoLive, onLoadNewer, onReact, onPin, onSave, onRefreshLink, onScreen, onSearch, onLoadMedia, onCall, inCall, onLoadQuickReplies,
}) {
  const [editingId, setEditingId] = useState(null);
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

  function startReply(id) {
    setEditingId(null);
    setReply(id);
  }

  function startEdit(m) {
    setReply(null);
    setEditingId(m.id);
  }

  // "You replied to Support team"
  function replyLabel(m) {
    const who = m.from_admin === user.is_admin ? "You" : sideName(m.from_admin);
    const quote = quoteOf(m);
    if (!quote.id) return `${who} replied`;
    const whose = quote.from_admin === user.is_admin ? "you" : sideName(quote.from_admin);
    if (quote.from_admin === m.from_admin) return `${who} replied to ${who === "You" ? "yourself" : "their own message"}`;
    return `${who} replied to ${whose}`;
  }

  const handlers = {
    retry: onRetry, discard: onDiscard, reply: startReply, react: onReact, pin: onPin, save: onSave, copy,
    edit: startEdit,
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
        {onBack && <button className="icon-btn back-btn" onClick={onBack} aria-label="Back"><Icon name="back" /></button>}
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
          <button className="icon-btn" onClick={() => onCall(conversation.id)} disabled={inCall} aria-label="Start an audio call"
            title={online ? "Start an audio call" : "The customer is offline. They'll be notified, and see a missed call if they don't answer."}><Icon name="phone" /></button>
        )}
        <button className="icon-btn" onClick={onSearch} aria-label="Search this chat" title="Search this chat"><Icon name="search" /></button>
        <button className="icon-btn" onClick={() => setGalleryOpen(true)} aria-label="Photos, files, links and calls" title="Photos, files, links and calls"><Icon name="gallery" /></button>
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
            <span className="glyph"><Icon name="chat" size={40} /></span>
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
                  <div className="msg-stack">
                    {m.reply && (
                      <>
                        <small className="reply-label"><Icon name="reply" size={13} />{replyLabel(m)}</small>
                        <MessageQuote quote={quoteOf(m)} onClick={() => goTo(m.reply.id)} />
                      </>
                    )}
                    <SwipeToReply className="msg-line" own={b.from_admin === user.is_admin} onReply={m.pending ? undefined : () => startReply(m.id)}>
                      <div className={`msg${m.image && !m.text ? " img-only" : ""}${m.pending ? ` ${m.pending}` : ""}${m.id === editingId ? " editing" : ""}`}>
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
                        {m.call
                          ? <CallMessage call={m.call} own={b.from_admin === user.is_admin} onCall={onCall && !inCall ? () => onCall(conversation.id) : undefined} />
                          : m.text}
                        <MessageFooter message={m} own={b.from_admin === user.is_admin} time={timeLabel(m.created)} on={handlers} />
                      </div>
                      {!m.pending && <MessageActions message={m} own={b.from_admin === user.is_admin} user={user} on={handlers} />}
                    </SwipeToReply>
                    {m.reactions?.length > 0 && (
                      <div className="reactions">
                        {m.reactions.map((r) => (
                          <button key={r.emoji} className={isMine(r, user) ? "reaction mine" : "reaction"} aria-pressed={isMine(r, user)}
                            aria-label={`${r.emoji} ${r.count}${isMine(r, user) ? ", including you" : ""}`}
                            onClick={() => onReact(m.id, isMine(r, user) ? null : r.emoji)}>
                            {r.emoji}{r.count > 1 && ` ${r.count}`}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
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
        replyTo={replyMessage && { message: replyMessage, quote: quoteFrom(replyMessage), name: replyMessage.from_admin === user.is_admin ? "yourself" : sideName(replyMessage.from_admin) }}
        editing={byId.get(editingId)} onSaveEdit={(text) => onEdit(editingId, text)} onCancelEdit={() => setEditingId(null)}
        onCancelReply={() => setReply(null)} onTyping={onTyping} onStopTyping={onStopTyping} onScreen={onScreen} onLoadQuickReplies={onLoadQuickReplies} />

      {galleryOpen && (
        <Gallery user={user} load={onLoadMedia} onPhoto={setPhoto} onDocument={openDocument} onClose={() => setGalleryOpen(false)}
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
