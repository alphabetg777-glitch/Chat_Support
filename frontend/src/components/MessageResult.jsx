import { messagePreview } from "../chat/attachments";

const LEAD = 30; // characters shown before the match

function Highlighted({ text, query }) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text;
  const start = at > LEAD ? at - LEAD : 0;
  return (
    <>
      {start > 0 && "…"}{text.slice(start, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}
    </>
  );
}

// One message in a list of saved or found messages.
export default function MessageResult({ user, customer, message: m, query, onOpen }) {
  // A match can be in the text or in a document's name.
  const inText = query && m.text.toLowerCase().includes(query.toLowerCase());
  const text = query && !inText && m.file ? `📄 ${m.file.name}` : messagePreview(m);
  return (
    <button className="result-open" onClick={() => onOpen(m)}>
      <small>
        {m.from_admin ? "Support" : user.is_admin ? customer : "You"}
        {user.is_admin && m.from_admin && ` to ${customer}`}
        {" · "}{new Date(m.created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
      </small>
      <span>{query ? <Highlighted text={text} query={query} /> : text}</span>
    </button>
  );
}
