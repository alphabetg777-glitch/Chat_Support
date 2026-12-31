import Icon from "./Icon";
import MessageStatus from "./MessageStatus";

function pendingLabel(m) {
  if (m.pending === "failed") return m.offline ? "Waiting for connection" : "Not sent";
  return m.progress === null || m.progress === 100 ? "Sending…" : `Sending ${m.progress}%`;
}

// Time, marks and ticks inside a bubble; retrying if it wasn't sent.
export default function MessageFooter({ message: m, own, time, on }) {
  return (
    <span className="meta">
      {m.pending ? pendingLabel(m) : time}
      {m.pending === "failed" && (
        <>
          <button className="msg-retry" onClick={() => on.retry(m.client_id)}>Retry</button>
          <button className="msg-retry" onClick={() => on.discard(m.client_id)}>Discard</button>
        </>
      )}
      {m.automatic && <span>· Automatic reply</span>}
      {m.edited && <span>· Edited</span>}
      {m.pinned && <span role="img" aria-label="Pinned" title="Pinned"><Icon name="pin" size={12} /></span>}
      {m.saved && <span role="img" aria-label="Saved" title="Saved"><Icon name="bookmark" size={12} /></span>}
      {!m.pending && own && <MessageStatus message={m} />}
    </span>
  );
}
