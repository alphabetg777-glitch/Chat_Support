import { useCallback, useEffect, useRef, useState } from "react";
import { formatDuration, formatSize } from "../chat/attachments";
import { MAX_SECONDS, canRecord, useVoiceRecorder } from "../chat/useVoiceRecorder";
import Icon from "./Icon";
import MessageQuote from "./MessageQuote";
import QuickReplies from "./QuickReplies";
import { useToast } from "./Toast";

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const DOCUMENT_TYPES = ".pdf,.txt,.csv,.docx,.xlsx";
const RECORDING_REPEAT = 2_500; // how often we say we are still recording
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

const now = () => Date.now(); // only used in event handlers

function grow(box) {
  box.style.height = "auto";
  if (box.scrollHeight) box.style.height = Math.min(box.scrollHeight, 140) + "px"; // 0 while hidden
}

// Separate from the message list so typing doesn't re-render the conversation.
export default function Composer({ conversationId, drafts, onSend, replyTo, onCancelReply, editing, onSaveEdit, onCancelEdit, onTyping, onStopTyping, onScreen, onLoadQuickReplies }) {
  const [draft, setDraft] = useState(drafts.get(conversationId) || "");
  const [attachment, setAttachment] = useState(null); // { kind, file, url }; url for photos only
  const [edit, setEdit] = useState({ id: undefined, text: "" }); // the draft stays untouched while editing
  const [saving, setSaving] = useState(false);
  if (editing?.id !== edit.id) setEdit({ id: editing?.id, text: editing?.text || "" });
  const value = editing ? edit.text : draft;
  const boxRef = useRef(null);
  const imageRef = useRef(null);
  const sentAt = useRef(0);
  const documentRef = useRef(null);
  const toast = useToast();
  const voice = useVoiceRecorder(useCallback((message) => toast(message, "error"), [toast]));

  useEffect(() => () => {
    if (attachment?.url) URL.revokeObjectURL(attachment.url);
  }, [attachment]);

  // Never leave the microphone on in a minimized chat.
  const { pause } = voice;
  useEffect(() => {
    if (!onScreen) pause();
  }, [onScreen, pause]);

  const recording = voice.state === "recording";
  useEffect(() => {
    if (!recording) return;
    const tell = () => onTyping(true, true);
    tell();
    const timer = setInterval(tell, RECORDING_REPEAT);
    return () => { clearInterval(timer); onStopTyping(); };
  }, [recording, onTyping, onStopTyping]);

  // Leaving this conversation, or the page.
  useEffect(() => () => onStopTyping(), [onStopTyping]);

  const replyId = replyTo?.quote.id;
  useEffect(() => {
    if (replyId) boxRef.current.focus();
  }, [replyId]);

  // Start with the cursor at the end, and fit the box to the text it now holds.
  const editingId = editing?.id;
  useEffect(() => {
    const box = boxRef.current;
    grow(box);
    if (!editingId) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [editingId]);

  function change(text) {
    if (editing) return setEdit({ ...edit, text });
    setDraft(text);
    drafts.set(conversationId, text);
  }

  // Added to what is already typed.
  function insert(text) {
    change((draft.trim() ? `${draft.trimEnd()}\n${text}` : text).slice(0, 2000));
    boxRef.current.focus();
    requestAnimationFrame(() => boxRef.current && grow(boxRef.current)); // once the text is in
  }

  function submit(e) {
    e?.preventDefault();
    if (editing) return saveEdit();
    const text = draft.trim();
    if (!text && !attachment) return;
    onSend(text, attachment ? { kind: attachment.kind, file: attachment.file } : undefined, replyTo?.message);
    onCancelReply();
    sentAt.current = now();
    change("");
    setAttachment(null);
    boxRef.current.style.height = "auto";
  }

  async function saveEdit() {
    const text = edit.text.trim();
    if (!text || saving) return;
    if (text === editing.text) return onCancelEdit();
    setSaving(true);
    const saved = await onSaveEdit(text);
    setSaving(false);
    if (saved) onCancelEdit();
  }

  // The microphone takes the place of the send button, so a double tap on
  // "send" must not start recording.
  function record() {
    if (now() - sentAt.current > 700) voice.start();
  }

  async function sendVoice() {
    const recorded = await voice.finish();
    if (!recorded) return;
    onSend("", { kind: "voice", ...recorded }, replyTo?.message);
    onCancelReply();
  }

  function pick(e, kind) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (kind === "photo" && !IMAGE_TYPES.has(file.type)) return toast("Only JPEG, PNG, GIF and WebP images are allowed.", "error");
    if (kind === "document" && !DOCUMENT_TYPES.split(",").some((type) => file.name.toLowerCase().endsWith(type))) {
      return toast("Only PDF, TXT, CSV, DOCX and XLSX files are allowed.", "error");
    }
    if (!file.size) return toast("That file is empty.", "error");
    if (file.size > MAX_FILE_SIZE) return toast("Files can be up to 20 MB.", "error");
    setAttachment({ kind, file, url: kind === "photo" ? URL.createObjectURL(file) : null });
  }

  function onKeyDown(e) {
    // isComposing: Enter is picking a word in an input method, not sending.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  function onEscape(e) {
    if (e.key !== "Escape") return;
    if (editing) onCancelEdit();
    else if (replyTo) onCancelReply();
  }

  return (
    <>
      {editing && (
        <div className="reply-preview">
          <Icon name="edit" size={18} />
          <strong>Edit message</strong>
          <button className="icon-btn" onClick={onCancelEdit} aria-label="Cancel editing"><Icon name="close" size={18} /></button>
        </div>
      )}

      {replyTo && (
        <div className="reply-preview">
          <Icon name="reply" size={18} />
          <MessageQuote quote={replyTo.quote} name={`Replying to ${replyTo.name}`} />
          <button className="icon-btn" onClick={onCancelReply} aria-label="Cancel reply"><Icon name="close" size={18} /></button>
        </div>
      )}

      {attachment && (
        <div className="attach-preview">
          {attachment.url ? <img src={attachment.url} alt="to send" /> : <Icon name="file" size={24} />}
          <span>{attachment.file.name}</span>
          {!attachment.url && <small>{formatSize(attachment.file.size)}</small>}
          <button className="icon-btn" onClick={() => setAttachment(null)} aria-label="Remove"><Icon name="close" size={18} /></button>
        </div>
      )}

      {voice.state !== "idle" && (
        <div className="composer recorder">
          <button type="button" className="btn btn-ghost btn-sm" onClick={voice.cancel}>Cancel</button>
          <span className="recorder-status">
            {recording && <i className="recorder-dot" aria-hidden="true" />}
            <span role="status">{{ starting: "Waiting for the microphone…", recording: "Recording", ready: "Ready to send" }[voice.state]}</span>
            {voice.state !== "starting" && <span>{formatDuration(voice.seconds)} / {formatDuration(MAX_SECONDS)}</span>}
          </span>
          <button type="button" className="send" onClick={sendVoice} disabled={voice.state === "starting"} aria-label="Send voice message"><Icon name="send" /></button>
        </div>
      )}

      <form className="composer" onSubmit={submit} onKeyDown={onEscape} hidden={voice.state !== "idle"}>
        <input ref={imageRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden onChange={(e) => pick(e, "photo")} />
        <button type="button" className="attach" hidden={!!editing} onClick={() => imageRef.current?.click()} aria-label="Attach image" title="Photo"><Icon name="image" size={22} /></button>
        <input ref={documentRef} type="file" accept={DOCUMENT_TYPES} hidden onChange={(e) => pick(e, "document")} />
        <button type="button" className="attach" hidden={!!editing} onClick={() => documentRef.current?.click()} aria-label="Attach document" title="Document"><Icon name="clip" size={22} /></button>
        {onLoadQuickReplies && !editing && <QuickReplies load={onLoadQuickReplies} onPick={insert} />}
        <textarea
          ref={boxRef}
          rows={1}
          value={value}
          onChange={(e) => { change(e.target.value); if (!editing) onTyping(!!e.target.value.trim()); grow(e.target); }}
          onKeyDown={onKeyDown}
          placeholder="Type a message…"
          maxLength={2000}
        />
        {value.length > 1800 && <span className="count">{2000 - value.length}</span>}
        {editing
          ? <button className="send" disabled={!value.trim() || saving} aria-label="Save changes" title="Save"><Icon name="check" /></button>
          : !draft.trim() && !attachment && canRecord()
            ? <button type="button" className="send" onClick={record} aria-label="Record voice message" title="Voice message"><Icon name="mic" /></button>
            : <button className="send" disabled={!draft.trim() && !attachment} aria-label="Send"><Icon name="send" /></button>}
      </form>
    </>
  );
}
