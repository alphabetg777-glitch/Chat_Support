import { useState } from "react";
import MessageStatus from "./MessageStatus";

const EMOJIS = ["👍", "❤️", "😂", "🔥", "😮", "😢", "🙏"]; // keep in step with message_actions.py

// A panel opened on the last message would otherwise be below the visible part.
const reveal = (panel) => panel?.scrollIntoView({ block: "nearest" });

function pendingLabel(m) {
  if (m.pending === "failed") return m.offline ? "Waiting for connection" : "Not sent";
  return m.progress === null || m.progress === 100 ? "Sending…" : `Sending ${m.progress}%`;
}

// Time, ticks, actions and reactions of one message. `on` holds the handlers;
// ones that don't apply to this person are left out.
export default function MessageFooter({ message: m, own, user, time, on }) {
  const [panel, setPanel] = useState(null); // null | "react" | "more"
  const toggle = (name) => setPanel(panel === name ? null : name);
  const run = (action) => () => { setPanel(null); action(); };

  const reactions = m.reactions || [];
  const isMine = (r) => r.user_ids.includes(user.id);
  const myEmoji = reactions.find(isMine)?.emoji;
  const react = (emoji) => run(() => on.react(m.id, emoji === myEmoji ? null : emoji));

  function onKeyDown(e) {
    if (e.key !== "Escape" || !panel) return;
    e.stopPropagation(); // Escape would also close the customer's chat window
    setPanel(null);
  }

  return (
    <span className="msg-footer" onKeyDown={onKeyDown}>
      <span className="meta">
        {m.pending ? pendingLabel(m) : time}
        {m.pending === "failed" && (
          <>
            <button className="msg-retry" onClick={() => on.retry(m.client_id)}>Retry</button>
            <button className="msg-retry" onClick={() => on.discard(m.client_id)}>Discard</button>
          </>
        )}
        {m.edited && <span>· edited</span>}
        {m.pinned && <span role="img" aria-label="Pinned" title="Pinned">📌</span>}
        {m.saved && <span role="img" aria-label="Saved" title="Saved">🔖</span>}
        {!m.pending && own && <MessageStatus message={m} />}
        {!m.pending && (
          <span className={panel ? "msg-actions open" : "msg-actions"}>
            <button aria-expanded={panel === "react"} onClick={() => toggle("react")}>react</button>
            <button onClick={run(() => on.reply(m.id))}>reply</button>
            <button aria-expanded={panel === "more"} onClick={() => toggle("more")}>more</button>
          </span>
        )}
      </span>
      {panel === "react" && (
        <span className="msg-panel" ref={reveal} role="group" aria-label="Choose a reaction">
          {EMOJIS.map((emoji) => (
            <button key={emoji} className={emoji === myEmoji ? "emoji mine" : "emoji"} aria-label={`React with ${emoji}`}
              aria-pressed={emoji === myEmoji} onClick={react(emoji)}>{emoji}</button>
          ))}
        </span>
      )}
      {panel === "more" && (
        <span className="msg-panel" ref={reveal} role="group" aria-label="Message actions">
          {m.text && <button onClick={run(() => on.copy(m.text))}>Copy</button>}
          <button onClick={run(() => on.pin(m.id, !m.pinned))}>{m.pinned ? "Unpin" : "Pin"}</button>
          <button onClick={run(() => on.save(m.id, !m.saved))}>{m.saved ? "Unsave" : "Save"}</button>
          {on.edit && m.text && <button onClick={run(() => on.edit(m))}>Edit</button>}
          {on.remove && <button className="danger" onClick={run(() => on.remove(m.id))}>Delete</button>}
        </span>
      )}
      {reactions.length > 0 && (
        <span className="reactions">
          {reactions.map((r) => (
            <button key={r.emoji} className={isMine(r) ? "reaction mine" : "reaction"} onClick={react(r.emoji)}
              aria-pressed={isMine(r)} aria-label={`${r.emoji} ${r.count}${isMine(r) ? ", including you" : ""}`}>
              {r.emoji}{r.count > 1 && ` ${r.count}`}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
