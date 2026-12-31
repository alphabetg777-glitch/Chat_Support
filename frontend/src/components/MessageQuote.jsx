import { previewText } from "../chat/attachments";

// The quoted message, above a bubble or the composer. `quote.id` is null
// once the original is deleted or removed from this person's view.
export default function MessageQuote({ quote, name, onClick }) {
  if (!quote.id) return <span className="quote removed">Original message removed</span>;
  const content = (
    <>
      {name && <strong>{name}</strong>}
      <span className="quote-text">{previewText(quote.text, quote.kind, "…")}</span>
    </>
  );
  return onClick
    ? <button type="button" className="quote" onClick={onClick} title="Go to message">{content}</button>
    : <span className="quote">{content}</span>;
}
