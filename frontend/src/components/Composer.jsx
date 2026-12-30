import { useEffect, useRef, useState } from "react";
import MessageQuote from "./MessageQuote";
import { useToast } from "./Toast";

const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

// Separate from the message list so typing doesn't re-render the conversation.
export default function Composer({ conversationId, drafts, onSend, replyTo, onCancelReply, onTyping, onStopTyping }) {
  const [draft, setDraft] = useState(drafts.get(conversationId) || "");
  const [image, setImage] = useState(null); // { file, url }
  const boxRef = useRef(null);
  const fileRef = useRef(null);
  const toast = useToast();

  useEffect(() => () => {
    if (image) URL.revokeObjectURL(image.url);
  }, [image]);

  // Leaving this conversation, or the page.
  useEffect(() => () => onStopTyping(), [onStopTyping]);

  const replyId = replyTo?.quote.id;
  useEffect(() => {
    if (replyId) boxRef.current.focus();
  }, [replyId]);

  function change(text) {
    setDraft(text);
    drafts.set(conversationId, text);
  }

  function submit(e) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text && !image) return;
    onSend(text, image?.file, replyTo?.message);
    onCancelReply();
    change("");
    setImage(null);
    boxRef.current.style.height = "auto";
  }

  function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!IMAGE_TYPES.has(file.type)) {
      toast("Only JPEG, PNG, GIF and WebP images are allowed.", "error");
      return;
    }
    if (file.size > MAX_IMAGE_SIZE) {
      toast("Images can be up to 20 MB.", "error");
      return;
    }
    setImage({ file, url: URL.createObjectURL(file) });
  }

  function onKeyDown(e) {
    // isComposing: Enter is picking a word in an input method, not sending.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  function onEscape(e) {
    if (e.key !== "Escape" || !replyTo) return;
    e.stopPropagation(); // Escape would also close the customer's chat window
    onCancelReply();
  }

  function grow(box) {
    box.style.height = "auto";
    box.style.height = Math.min(box.scrollHeight, 140) + "px";
  }

  return (
    <>
      {replyTo && (
        <div className="reply-preview">
          <MessageQuote quote={replyTo.quote} name={replyTo.name} />
          <button className="icon-btn" onClick={onCancelReply} aria-label="Cancel reply">✕</button>
        </div>
      )}

      {image && (
        <div className="attach-preview">
          <img src={image.url} alt="to send" />
          <span>{image.file.name}</span>
          <button className="icon-btn" onClick={() => setImage(null)} aria-label="Remove">✕</button>
        </div>
      )}

      <form className="composer" onSubmit={submit} onKeyDown={onEscape}>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden onChange={pick} />
        <button type="button" className="attach" onClick={() => fileRef.current?.click()} aria-label="Attach image">🖼️</button>
        <textarea
          ref={boxRef}
          rows={1}
          value={draft}
          onChange={(e) => { change(e.target.value); onTyping(!!e.target.value.trim()); grow(e.target); }}
          onKeyDown={onKeyDown}
          placeholder="Type a message…"
          maxLength={2000}
        />
        {draft.length > 1800 && <span className="count">{2000 - draft.length}</span>}
        <button className="send" disabled={!draft.trim() && !image} aria-label="Send">➤</button>
      </form>
    </>
  );
}
