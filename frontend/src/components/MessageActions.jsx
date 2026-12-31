import { useEffect, useRef, useState } from "react";
import { isMine } from "../chat/messageList";
import Icon from "./Icon";

const EMOJIS = ["👍", "❤️", "😂", "🔥", "😮", "😢", "🙏"]; // keep in step with message_actions.py
const CUSTOMER_EDIT_TIME = 15 * 60_000; // CUSTOMER_EDIT_TIME on the server

// A menu opened on the last message would otherwise be below the visible part.
const reveal = (menu) => menu?.scrollIntoView({ block: "nearest" });

// Beside a bubble: react, reply, and a menu with the rest. Touch screens only
// get the menu button; there, swiping the bubble replies. `on` holds the
// handlers; ones that don't apply to this person are left out.
export default function MessageActions({ message: m, own, user, on }) {
  const [menu, setMenu] = useState(null); // null, or { full, canEdit }
  const ref = useRef(null);

  useEffect(() => {
    if (!menu) return;
    const outside = (e) => !ref.current?.contains(e.target) && setMenu(null);
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);

  function toggle(full) {
    if (menu?.full === full) return setMenu(null);
    const inTime = user.is_admin || Date.now() - new Date(m.created) < CUSTOMER_EDIT_TIME;
    setMenu({ full, canEdit: own && !!m.text && !m.call && inTime });
  }

  const run = (action) => () => { setMenu(null); action(); };
  const myEmoji = m.reactions?.find((r) => isMine(r, user))?.emoji;

  return (
    <div className="msg-tools" ref={ref} onKeyDown={(e) => { if (e.key === "Escape") setMenu(null); }}>
      <div className={menu ? "msg-actions open" : "msg-actions"}>
        <button className="hover-only" aria-label="React" title="React" aria-expanded={menu?.full === false} onClick={() => toggle(false)}><Icon name="smile" size={18} /></button>
        <button className="hover-only" aria-label="Reply" title="Reply" onClick={run(() => on.reply(m.id))}><Icon name="reply" size={18} /></button>
        <button aria-label="More actions" title="More" aria-expanded={menu?.full === true} onClick={() => toggle(true)}><Icon name="more" size={18} /></button>
      </div>
      {menu && (
        <div className="msg-menu" ref={reveal} role="group" aria-label="Message actions">
          <div className="emoji-row">
            {EMOJIS.map((emoji) => (
              <button key={emoji} className={emoji === myEmoji ? "mine" : undefined} aria-label={`React with ${emoji}`} aria-pressed={emoji === myEmoji}
                onClick={run(() => on.react(m.id, emoji === myEmoji ? null : emoji))}>{emoji}</button>
            ))}
          </div>
          {menu.full && (
            <>
              <button onClick={run(() => on.reply(m.id))}><Icon name="reply" size={17} />Reply</button>
              {menu.canEdit && <button onClick={run(() => on.edit(m))}><Icon name="edit" size={17} />Edit</button>}
              {m.text && <button onClick={run(() => on.copy(m.text))}><Icon name="copy" size={17} />Copy</button>}
              <button onClick={run(() => on.pin(m.id, !m.pinned))}><Icon name="pin" size={17} />{m.pinned ? "Unpin" : "Pin"}</button>
              <button onClick={run(() => on.save(m.id, !m.saved))}><Icon name="bookmark" size={17} />{m.saved ? "Unsave" : "Save"}</button>
              {on.remove && <button className="danger" onClick={run(() => on.remove(m.id))}><Icon name="trash" size={17} />Delete</button>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
