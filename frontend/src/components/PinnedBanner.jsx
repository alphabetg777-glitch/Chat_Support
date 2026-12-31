import { useState } from "react";
import { messagePreview } from "../chat/attachments";
import Icon from "./Icon";

// Pinned messages above the chat: the newest, or all of them when expanded.
export default function PinnedBanner({ pins, onOpen, onUnpin }) {
  const [expanded, setExpanded] = useState(false);
  if (!pins.length) return null;
  return (
    <div className="pinned" role="region" aria-label="Pinned messages">
      <ul>
        {(expanded ? pins : pins.slice(0, 1)).map((m) => (
          <li key={m.id}>
            <Icon name="pin" size={15} />
            <button className="pinned-text" onClick={() => onOpen(m.id)} title="Go to message">{messagePreview(m)}</button>
            <button className="icon-btn" onClick={() => onUnpin(m.id)} aria-label={`Unpin: ${messagePreview(m)}`}><Icon name="close" size={16} /></button>
          </li>
        ))}
      </ul>
      {pins.length > 1 && (
        <button className="btn btn-ghost btn-sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : `${pins.length} pinned`}
        </button>
      )}
    </div>
  );
}
