import { useRef, useState } from "react";
import { FIND_PAGE_SIZE } from "../chat/ChatStore";
import Dialog from "./Dialog";
import MessageResult from "./MessageResult";

// `conversation` limits the search to one chat; support can widen it to all.
export default function SearchMessages({ user, conversation, search, onOpen, onClose }) {
  const [text, setText] = useState("");
  const [onlyThis, setOnlyThis] = useState(!!conversation);
  const [found, setFound] = useState(null); // { query, within, results, hasMore }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(0); // so a slow answer can't replace a newer one

  async function run(query, within, previous = []) {
    if (query.length < 2) return setError("Type at least 2 characters.");
    const request = ++latest.current;
    setBusy(true);
    setError("");
    try {
      const page = await search(query, within, previous[previous.length - 1]?.message.id);
      if (request !== latest.current) return;
      setFound({ query, within, results: [...previous, ...page], hasMore: page.length === FIND_PAGE_SIZE });
    } catch (e) {
      if (request === latest.current) setError(e.message);
    } finally {
      if (request === latest.current) setBusy(false);
    }
  }

  const within = (only) => (only ? conversation.id : null);

  function changeScope(only) {
    setOnlyThis(only);
    if (found) run(text.trim(), within(only));
  }

  return (
    <Dialog title="Search messages" className="search-dialog" onClose={onClose}
      actions={found?.hasMore && (
        <button className="btn btn-outline" disabled={busy} onClick={() => run(found.query, found.within, found.results)}>Load more</button>
      )}>
      <form role="search" onSubmit={(e) => { e.preventDefault(); run(text.trim(), within(onlyThis)); }}>
        <input className="input" type="search" value={text} onChange={(e) => setText(e.target.value)} maxLength={100} autoFocus
          placeholder="Words or a document name" aria-label="Search messages" />
        <button className="btn btn-primary" disabled={busy}>Search</button>
      </form>
      {user.is_admin && conversation && (
        <div className="favorite-filters" role="group" aria-label="Where to search">
          <button aria-pressed={onlyThis} onClick={() => changeScope(true)}>This chat</button>
          <button aria-pressed={!onlyThis} onClick={() => changeScope(false)}>All chats</button>
        </div>
      )}
      <p role="status">
        {error || (busy ? "Searching…" : !found ? "Messages from the last 30 days." : !found.results.length ? `Nothing found for “${found.query}”.` : "")}
      </p>
      <ul className="results">
        {found?.results.map((r) => (
          <li key={r.message.id}><MessageResult user={user} customer={r.customer} message={r.message} query={found.query} onOpen={onOpen} /></li>
        ))}
      </ul>
    </Dialog>
  );
}
