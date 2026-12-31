import { api, upload } from "../api";
import { CallManager } from "./CallManager";
import { linkOf } from "./attachments";
import { createChatSocket } from "./chatSocket";
import { compressImage } from "./compressImage";
import {
  EMPTY_THREAD, PAGE_SIZE, appendNewer, applyReceipt, isBareReply, lastId, mergeLatest, patchMessage, prependOlder,
  quoteFrom, remove, upsert, windowAround,
} from "./messageList";

export const FIND_PAGE_SIZE = 50; // results per page from search and the gallery
const SEND_TIMEOUT = 20_000;
const UPLOAD_TIMEOUT = 5 * 60_000;
const LOAD_TIMEOUT = 20_000;
const TYPING_REPEAT = 2_500;  // how often we say we are still typing
const TYPING_EXPIRES = 5_000; // when we stop believing the other side is
const RECEIPT_DELAY = 300;    // so a burst of messages sends one receipt

// crypto.randomUUID only exists on HTTPS and localhost, not on LAN demos.
function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return hex.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
}

// No status: never reached the server. 502-504: Nginx is up but the app is restarting.
const isOffline = (e) => !e.status || (e.status >= 502 && e.status <= 504);

// All live chat state for one signed-in user, kept outside React so socket
// events and in-flight sends always work on current data.
export class ChatStore {
  state = {
    chats: [],
    threads: {},   // conversation id -> see messageList.js
    outbox: [],    // messages not confirmed by the server, oldest first
    unread: {},
    online: new Set(),
    lastSeen: {},  // customer id -> when they went offline; support only
    supportOnline: false,
    storage: null, // { free_gb } while the server is low on space; support only
    pins: {},      // conversation id -> pinned messages, newest pin first
    focus: null,   // { conversation, id }: a message to scroll to
    typing: {},    // conversation id -> "typing" or "recording" (a voice note)
    status: "connecting",
    activeId: null,
    loadError: "",
  };

  #listeners = new Set();
  #busy = new Set();         // conversations with a send in progress
  #loadingOlder = new Set();
  #loadingNewer = new Set();
  #pinRequests = new Map();  // conversation id -> latest request, so an old answer is ignored
  #latestFromSupport = new Map(); // conversation id -> newest message id, shown or not
  #failedLinks = new Set();  // file links that did not load
  #linkRefresh = Promise.resolve();
  #deleted = new Set();      // so a slow fetch can't bring a deleted message back
  #events = 0;               // counts live conversation updates...
  #chatEvent = new Map();    // ...and remembers the last one per conversation
  #viewing = null;
  #atBottom = true;          // the newest message is in view
  #receipts = { delivered: 0, seen: 0 }; // newest ids reported on this connection
  #receiptTimer;
  #typingTimers = new Map();
  #typingSent = { conversation: null, at: 0, recording: false };
  #listed = false;
  #stopped = true;

  constructor({ user, initialConversation, onError, onFavorite, onBadToken, onUnseenMessage }) {
    this.user = user;
    this.initialConversation = initialConversation;
    this.onError = onError;
    this.onFavorite = onFavorite;
    this.onUnseenMessage = onUnseenMessage; // one arrived in a chat that isn't on screen
    this.socket = user && createChatSocket({
      url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/chat/`,
      token: user.token,
      getViewing: () => this.#viewing,
      onReady: (data) => this.#ready(data),
      onData: (data) => this.#receive(data),
      onStatus: (status) => this.#set(status === "online" ? { status } : { status, typing: {} }),
      onBadToken,
    });
  }

  calls = new CallManager({
    send: (data) => !!this.socket?.send(data),
    onError: (message) => this.onError(message),
  });

  subscribe = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = () => this.state;

  #set(patch) {
    this.state = { ...this.state, ...patch };
    this.#listeners.forEach((listener) => listener());
  }

  start() {
    if (!this.user) return;
    this.#stopped = false;
    this.loadChats();
    this.socket.start();
  }

  stop() {
    this.#stopped = true;
    this.calls.stop();
    this.socket?.stop();
    clearTimeout(this.#receiptTimer);
    this.#receiptTimer = undefined;
  }

  /* ---- loading ---- */

  async loadChats() {
    const since = this.#events;
    try {
      const list = await this.#get("conversations/");
      this.#mergeChats(list, since);
    } catch (e) {
      if (this.#listed) return; // still showing a usable list; the next reconnect retries
      this.#set({ loadError: e.message });
      this.onError(e.message);
    }
  }

  #mergeChats(list, since) {
    const known = new Map(this.state.chats.map((c) => [c.id, c]));
    const changed = (c) => (this.#chatEvent.get(c.id) || 0) > since;
    // Conversations updated live during the request are newer than the response.
    const chats = [...this.state.chats.filter(changed), ...list.filter((c) => !changed(c))];

    const unread = { ...this.state.unread };
    if (this.#listed) {
      for (const c of chats) {
        const missed = c.last_id > (known.get(c.id)?.last_id || 0);
        if (missed && c.last_from_admin !== this.user.is_admin && c.id !== this.#viewing) {
          unread[c.id] = Math.max(unread[c.id] || 0, 1);
        }
      }
    }
    const first = !this.#listed;
    this.#listed = true;
    const lastSeen = { ...this.state.lastSeen };
    for (const c of list) if (c.last_seen) lastSeen[c.customer_id] = c.last_seen;
    this.#set({ chats, unread, lastSeen, loadError: "" });

    if (first && !this.state.activeId) {
      if (chats.some((c) => c.id === this.initialConversation)) this.select(this.initialConversation);
      else if (!this.user.is_admin && chats.length) this.select(chats[0].id);
    }
  }

  async #loadThread(id) {
    if (!this.state.threads[id]) this.#setThread(id, EMPTY_THREAD); // collects live messages meanwhile
    this.#loadPins(id);
    if (this.state.threads[id].hasNewer) return; // reading history: don't pull them away
    const knownMax = lastId(this.state.threads[id].items);
    try {
      const page = await this.#get(`conversations/${id}/messages/?limit=${PAGE_SIZE}`);
      if (this.state.threads[id].hasNewer) return;
      const merged = mergeLatest(this.state.threads[id], page, knownMax);
      merged.items = merged.items.filter((m) => !this.#deleted.has(m.id));
      this.#setThread(id, merged);
      this.#confirm(new Set(page.map((m) => m.client_id)));
    } catch (e) {
      if (this.state.threads[id].loaded) return; // the cached copy is still on screen
      this.#setThread(id, { ...this.state.threads[id], failed: true });
      this.onError(e.message);
    }
  }

  reload = () => {
    const id = this.state.activeId;
    this.#setThread(id, { ...this.state.threads[id], failed: false });
    this.#loadThread(id);
  };

  loadOlder = async () => {
    const id = this.state.activeId;
    const thread = this.state.threads[id];
    if (!thread?.hasMore || !thread.items.length || this.#loadingOlder.has(id)) return;
    this.#loadingOlder.add(id);
    const before = thread.items[0].id;
    try {
      const page = await this.#get(`conversations/${id}/messages/?limit=${PAGE_SIZE}&before=${before}`);
      this.#setThread(id, prependOlder(this.state.threads[id], page, before));
    } catch (e) {
      this.onError(e.message);
    } finally {
      this.#loadingOlder.delete(id);
    }
  };

  loadNewer = async () => {
    const id = this.state.activeId;
    const thread = this.state.threads[id];
    if (!thread?.hasNewer || this.#loadingNewer.has(id)) return;
    this.#loadingNewer.add(id);
    const after = lastId(thread.items);
    try {
      const page = await this.#get(`conversations/${id}/messages/?limit=${PAGE_SIZE}&after=${after}`);
      this.#setThread(id, appendNewer(this.state.threads[id], page, after));
    } catch (e) {
      this.onError(e.message);
    } finally {
      this.#loadingNewer.delete(id);
    }
  };

  // Leave history and go back to the newest messages.
  goLive = () => {
    const id = this.state.activeId;
    this.#setThread(id, EMPTY_THREAD);
    this.#loadThread(id);
  };

  // Open a conversation at one message, loading that part of it if needed.
  goToMessage = async (conversation, id) => {
    if (this.state.threads[conversation]?.items.some((m) => m.id === id)) {
      if (this.state.activeId !== conversation) this.#set({ activeId: conversation });
      this.#set({ focus: { conversation, id } });
      return;
    }
    if (!this.state.threads[conversation]) this.#setThread(conversation, EMPTY_THREAD);
    this.#set({ activeId: conversation });
    this.#loadPins(conversation);
    try {
      const page = await this.#get(`conversations/${conversation}/messages/?limit=${PAGE_SIZE}&around=${id}`);
      this.#setThread(conversation, windowAround(this.state.threads[conversation], page, id));
      this.#set({ focus: { conversation, id } });
    } catch (e) {
      this.onError(e.message);
      if (!this.state.threads[conversation].loaded) this.#loadThread(conversation);
    }
  };

  // Links to files expire after a day or two, which a tab left open can outlive.
  // Fetches new ones for this message and those before it; once per link.
  // Resolves to the message's current link.
  refreshLink = (conversation, id, url) => {
    const current = () => linkOf(this.state.threads[conversation]?.items.find((m) => m.id === id) || {});
    if (this.#failedLinks.has(url)) return this.#linkRefresh.then(current);
    this.#failedLinks.add(url);
    this.#linkRefresh = this.#linkRefresh.then(async () => {
      if (current() !== url) return; // an earlier refresh covered it
      try {
        const page = await this.#get(`conversations/${conversation}/messages/?limit=${PAGE_SIZE}&before=${id + 1}`);
        const fresh = new Map(page.map(({ id, image, file, audio }) => [id, { image, file, audio }]));
        const thread = this.state.threads[conversation];
        this.#setThread(conversation, {
          ...thread, items: thread.items.map((m) => ({ ...m, ...fresh.get(m.id) })),
        });
      } catch {
        this.#failedLinks.delete(url); // offline, perhaps: allow another try
      }
    });
    return this.#linkRefresh.then(current);
  };

  clearFocus = () => this.#set({ focus: null });

  async #loadPins(id) {
    const request = (this.#pinRequests.get(id) || 0) + 1;
    this.#pinRequests.set(id, request);
    try {
      const pins = await this.#get(`conversations/${id}/pinned/`);
      if (this.#pinRequests.get(id) === request) this.#set({ pins: { ...this.state.pins, [id]: pins } });
    } catch { /* the banner is a shortcut; it is refreshed with the next load */ }
  }

  #get(path) {
    return api(path, { token: this.user.token, timeout: LOAD_TIMEOUT });
  }

  #setThread(id, thread) {
    this.#set({ threads: { ...this.state.threads, [id]: thread } });
    this.#queueReceipt();
  }

  /* ---- navigation ---- */

  select = (id) => {
    if (id === this.state.activeId) return;
    if (this.state.threads[id]?.hasNewer) this.#setThread(id, EMPTY_THREAD); // come back to the newest messages
    this.#set({ activeId: id, focus: null });
    if (id) this.#loadThread(id); // a cached copy shows at once and is refreshed
  };

  // Which conversation is really on screen (null if none). Clears its unread
  // count, and tells the server not to send push notifications for it.
  setViewing(id) {
    if (id === this.#viewing) return;
    this.#viewing = id;
    this.socket?.sendViewing();
    if (id && this.state.unread[id]) this.#set({ unread: { ...this.state.unread, [id]: 0 } });
    this.#queueReceipt();
  }

  setAtBottom = (atBottom) => {
    this.#atBottom = atBottom;
    this.#queueReceipt();
  };

  /* ---- receipts: customers report what they got and saw; support never does ---- */

  #queueReceipt() {
    if (!this.user || this.user.is_admin || this.#stopped || this.#receiptTimer) return;
    this.#receiptTimer = setTimeout(() => {
      this.#receiptTimer = undefined;
      this.#sendReceipt();
    }, RECEIPT_DELAY);
  }

  #sendReceipt() {
    const conversation = this.state.activeId;
    const thread = this.state.threads[conversation];
    const newest = Math.max(thread?.items.findLast((m) => m.from_admin)?.id || 0, this.#latestFromSupport.get(conversation) || 0);
    if (!newest) return;
    const kind = this.#viewing === conversation && this.#atBottom && !thread.hasNewer ? "seen" : "delivered";
    if (this.#receipts[kind] >= newest) return;
    if (!this.socket.send({ [kind]: { conversation, up_to: newest } })) return; // sent again once connected
    this.#receipts[kind] = newest;
    if (kind === "seen") this.#receipts.delivered = newest; // seen implies delivered
  }

  /* ---- typing ---- */

  // Called on every keystroke with whether there is unsent text, and regularly
  // while recording a voice note.
  setTyping = (on, recording = false) => {
    const conversation = this.state.activeId;
    const sent = this.#typingSent;
    if (on) {
      if (sent.conversation === conversation && sent.recording === recording && Date.now() - sent.at < TYPING_REPEAT) return;
      this.stopTyping(conversation);
      this.socket.send({ typing: { conversation, on: true, ...(recording && { recording }) } });
      this.#typingSent = { conversation, at: Date.now(), recording };
    } else {
      this.stopTyping();
    }
  };

  // Tell the other side we stopped, unless we are still typing in `except`.
  stopTyping = (except = null) => {
    const { conversation } = this.#typingSent;
    if (!conversation || conversation === except) return;
    this.socket.send({ typing: { conversation, on: false } });
    this.#typingSent = { conversation: null, at: 0, recording: false };
  };

  // `on` is false, "typing" or "recording".
  #setTheirTyping(conversation, on) {
    clearTimeout(this.#typingTimers.get(conversation));
    this.#typingTimers.delete(conversation);
    if (on) this.#typingTimers.set(conversation, setTimeout(() => this.#setTheirTyping(conversation, false), TYPING_EXPIRES));
    if ((this.state.typing[conversation] || false) !== on) this.#set({ typing: { ...this.state.typing, [conversation]: on } });
  }

  /* ---- live updates ---- */

  #ready(data) {
    this.#set({ online: new Set(data.online || []), supportOnline: !!data.support_online, storage: data.storage || null });
    this.calls.ready(data);
    this.#receipts = { delivered: 0, seen: 0 };
    this.#queueReceipt();
    // We are in the live group now, so fetching here leaves no gap.
    this.loadChats();
    if (this.state.activeId) this.#loadThread(this.state.activeId);
    this.#retryOffline();
  }

  #receive(data) {
    if (data.presence) return this.#presence(data.presence);
    if (data.call) return this.calls.receive(data.call);
    if (data.calls_enabled !== undefined) return this.calls.setEnabled(data.calls_enabled);
    if (data.storage !== undefined) return this.#set({ storage: data.storage });
    if (data.typing) return this.#setTheirTyping(data.typing.conversation, data.typing.on && (data.typing.recording ? "recording" : "typing"));
    if (data.receipt) {
      const thread = this.state.threads[data.receipt.conversation];
      if (thread) this.#setThread(data.receipt.conversation, applyReceipt(thread, data.receipt));
      return;
    }
    if (data.reaction) return this.#patch(data.reaction.conversation, data.reaction.message, { reactions: data.reaction.reactions });
    if (data.pin) return this.#pinChanged(data.pin);
    if (data.favorite) return this.onFavorite(data.favorite);
    if (data.message_deleted) this.#dropMessage(data.message_deleted.conversation, data.message_deleted.id);
    if (!data.conversation) return;

    const { conversation, message } = data;
    this.#chatEvent.set(conversation.id, ++this.#events);
    if (!message) {
      this.#set({ chats: this.state.chats.map((c) => (c.id === conversation.id ? conversation : c)) });
      return;
    }
    this.#set({ chats: [conversation, ...this.state.chats.filter((c) => c.id !== conversation.id)] });
    this.#saved(message);
    const mine = message.from_admin === this.user.is_admin;
    if (!mine) this.#setTheirTyping(message.conversation, false);
    this.#fetchQuote(message);
    // Not for edits, nor for the entry a call they answered leaves behind.
    const talked = message.call && message.call.seconds !== null;
    if (!mine && !message.edited && !talked && message.conversation !== this.#viewing) {
      const unread = this.state.unread;
      this.#set({ unread: { ...unread, [message.conversation]: (unread[message.conversation] || 0) + 1 } });
      this.onUnseenMessage();
    }
  }

  #presence(p) {
    if (p.support_online !== undefined) this.#set({ supportOnline: p.support_online });
    if (p.user_id !== undefined && !p.is_admin) {
      const online = new Set(this.state.online);
      if (p.online) online.add(p.user_id);
      else online.delete(p.user_id);
      this.#set({ online });
      if (p.last_seen) this.#set({ lastSeen: { ...this.state.lastSeen, [p.user_id]: p.last_seen } });
    }
  }

  // A message the server has stored, from the socket or from our own request.
  #saved(message) {
    if (message.from_admin) {
      const latest = this.#latestFromSupport.get(message.conversation) || 0;
      this.#latestFromSupport.set(message.conversation, Math.max(latest, message.id));
    }
    if (message.edited) this.#patchPin(message.conversation, message.id, { text: message.text });
    const thread = this.state.threads[message.conversation];
    if (thread && !this.#deleted.has(message.id)) this.#setThread(message.conversation, upsert(thread, message));
    if (message.client_id) this.#confirm(new Set([message.client_id]));
  }

  // Broadcasts name the quoted message by id only. If we don't have it, the
  // history response has what we are allowed to see of it.
  #fetchQuote({ id, conversation }) {
    const thread = this.state.threads[conversation];
    const reply = thread?.items.find((m) => m.id === id)?.reply;
    if (thread?.loaded && isBareReply(reply) && !thread.items.some((m) => m.id === reply.id)) this.#loadThread(conversation);
  }

  // Change a message where we show it; never adds one we don't have.
  #patch(conversation, id, patch) {
    const thread = this.state.threads[conversation];
    if (thread) this.#setThread(conversation, { ...thread, items: patchMessage(thread.items, id, patch) });
  }

  #patchPin(conversation, id, patch) {
    const pins = this.state.pins[conversation];
    if (pins) this.#set({ pins: { ...this.state.pins, [conversation]: patchMessage(pins, id, patch) } });
  }

  #pinChanged({ conversation, message, pinned }) {
    this.#patch(conversation, message, { pinned });
    if (this.state.threads[conversation]) this.#loadPins(conversation);
  }

  #dropMessage(conversation, id) {
    this.#deleted.add(id);
    const pins = this.state.pins[conversation];
    if (pins) this.#set({ pins: { ...this.state.pins, [conversation]: pins.filter((m) => m.id !== id) } });
    const thread = this.state.threads[conversation];
    if (thread) this.#setThread(conversation, remove(thread, id));
  }

  /* ---- sending ---- */

  // Shows the message at once; delivery happens in the background, in order.
  // `attachment` is { kind: "photo" | "document" | "voice", file, seconds }.
  send = (text, attachment, replyTo) => {
    this.stopTyping();
    if (this.state.threads[this.state.activeId]?.hasNewer) this.goLive();
    const clientId = newId();
    const conversation = this.state.activeId;
    this.#set({ outbox: [...this.state.outbox, {
      id: clientId, client_id: clientId, conversation, text, attachment,
      ...this.#localCopy(attachment),
      reply: replyTo ? quoteFrom(replyTo) : null,
      from_admin: this.user.is_admin, created: new Date().toISOString(),
      pending: "sending", progress: null, offline: false,
    }] });
    this.#deliver(conversation);
  };

  // What to show until the server has the file.
  #localCopy({ kind, file, seconds } = {}) {
    return {
      image: kind === "photo" ? URL.createObjectURL(file) : null,
      audio: kind === "voice" ? { url: URL.createObjectURL(file), seconds } : null,
      file: kind === "document" ? { url: null, name: file.name, size: file.size } : null,
    };
  }

  retry = (clientId) => {
    const entry = this.state.outbox.find((m) => m.client_id === clientId);
    if (!entry) return;
    this.#patchOutbox((m) => m.client_id === clientId, { pending: "sending", offline: false });
    this.#deliver(entry.conversation);
  };

  discard = (clientId) => this.#confirm(new Set([clientId]));

  #retryOffline() {
    const waiting = new Set(this.state.outbox.filter((m) => m.offline).map((m) => m.conversation));
    this.#patchOutbox((m) => m.offline, { pending: "sending", offline: false });
    waiting.forEach((id) => this.#deliver(id));
  }

  async #deliver(conversation) {
    if (this.#busy.has(conversation)) return;
    this.#busy.add(conversation);
    while (!this.#stopped) {
      const next = this.state.outbox.find((m) => m.conversation === conversation && m.pending === "sending");
      if (!next) break;
      try {
        this.#saved(await this.#post(next));
      } catch (e) {
        if (isOffline(e)) {
          // Hold everything queued behind it too, so the order is kept.
          this.#patchOutbox((m) => m.conversation === conversation && m.pending === "sending",
            { pending: "failed", offline: true });
        } else {
          this.#patchOutbox((m) => m.client_id === next.client_id, { pending: "failed", offline: false });
          this.onError(e.message);
        }
      }
    }
    this.#busy.delete(conversation);
  }

  // Safe to repeat: the server recognises client_id and returns the first copy.
  async #post({ conversation, client_id, text, attachment, reply }) {
    const path = `conversations/${conversation}/messages/`;
    const token = this.user.token;
    if (!attachment) return api(path, { token, method: "POST", body: { text, client_id, reply_to: reply?.id }, timeout: SEND_TIMEOUT });
    const form = new FormData();
    if (text) form.append("text", text);
    form.append("client_id", client_id);
    if (reply) form.append("reply_to", reply.id);
    const { kind, file, seconds } = attachment;
    if (kind === "photo") form.append("image", await compressImage(file));
    else form.append(kind === "voice" ? "audio" : "file", file);
    if (kind === "voice") form.append("audio_seconds", seconds);
    return upload(path, {
      token, form, timeout: UPLOAD_TIMEOUT,
      onProgress: (progress) => this.#patchOutbox((m) => m.client_id === client_id, { progress }),
    });
  }

  #patchOutbox(match, patch) {
    this.#set({ outbox: this.state.outbox.map((m) => (match(m) ? { ...m, ...patch } : m)) });
  }

  // Remove entries from the outbox: they were stored, or the user discarded them.
  #confirm(clientIds) {
    const done = this.state.outbox.filter((m) => clientIds.has(m.client_id));
    if (!done.length) return;
    this.#set({ outbox: this.state.outbox.filter((m) => !clientIds.has(m.client_id)) });
    done.forEach((m) => [m.image, m.audio?.url].forEach((url) => url && URL.revokeObjectURL(url)));
  }

  /* ---- reactions, pins, saved messages; errors are the caller's to show ---- */

  // Pass the emoji to set, or null to take the reaction back.
  async react(id, emoji) {
    const result = await this.#change(`messages/${id}/reaction/`, !!emoji, emoji ? { emoji } : undefined);
    this.#patch(result.conversation, result.message, { reactions: result.reactions });
  }

  async pin(id, on) {
    this.#pinChanged(await this.#change(`messages/${id}/pin/`, on));
  }

  async save(id, on) {
    const { conversation, message, saved } = await this.#change(`messages/${id}/saved/`, on);
    this.#patch(conversation, message, { saved });
  }

  loadQuickReplies = () => this.#get("quick-replies/");

  loadSaved = (before) => this.#get(`saved/${before ? `?before=${before}` : ""}`);

  /* ---- finding things; errors are the caller's to show ---- */

  search = (query, conversation, before) => {
    const params = new URLSearchParams({ q: query });
    if (conversation) params.set("conversation", conversation);
    if (before) params.set("before", before);
    return this.#get(`search/?${params}`);
  };

  // kind: "photos", "files" or "links"
  loadMedia = (kind, before) =>
    this.#get(`conversations/${this.state.activeId}/media/?kind=${kind}${before ? `&before=${before}` : ""}`);

  #change(path, on, body) {
    return api(path, { token: this.user.token, method: on ? "PUT" : "DELETE", body, timeout: LOAD_TIMEOUT });
  }

  /* ---- staff actions; errors are the caller's to show ---- */

  async edit(id, text) {
    this.#saved(await api(`messages/${id}/`, { token: this.user.token, method: "PATCH", body: { text } }));
  }

  async delete(id) {
    const conversation = this.state.activeId;
    await api(`messages/${id}/`, { token: this.user.token, method: "DELETE" });
    this.#dropMessage(conversation, id);
  }

  async setOpen(id, isOpen) {
    const conv = await api(`conversations/${id}/`, {
      token: this.user.token, method: "PATCH", body: { is_open: isOpen },
    });
    this.#set({ chats: this.state.chats.map((c) => (c.id === conv.id ? conv : c)) });
  }
}
