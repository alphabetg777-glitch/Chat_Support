import { kindOf } from "./attachments";

// Pure helpers for one conversation's messages, always sorted by id.

export const PAGE_SIZE = 50;
// hasMore / hasNewer: the server holds older / newer messages than these. With
// hasNewer we are looking at a stretch of history, so live messages are not
// added (that would leave a gap); newestKnown remembers that they exist.
export const EMPTY_THREAD = { items: [], hasMore: false, hasNewer: false, newestKnown: 0, loaded: false, failed: false };

export const lastId = (items) => (items.length ? items[items.length - 1].id : 0);

// A newer copy of a message we hold. Broadcast copies leave out receipts and
// quoted text, and a slow response can be older than a receipt: keep what we know.
function combine(old, fresh) {
  if (!old) return fresh;
  const next = { ...old, ...fresh };
  if (old.reply && isBareReply(fresh.reply)) next.reply = old.reply;
  for (const field of ["delivered_at", "seen_at"]) {
    if (old[field] && !fresh[field]) next[field] = old[field];
  }
  return next;
}

// A quote as broadcast: an id without the quoted content.
export const isBareReply = (reply) => !!reply?.id && reply.text === undefined;

// Combine a freshly fetched newest page with what we already hold.
// `knownMax` is the newest id we held when the request started: anything above
// it arrived live during the request, so the page may not include it.
export function mergeLatest(thread, page, knownMax) {
  const pageEnd = lastId(page);
  const live = thread.items.filter((m) => m.id > knownMax && m.id > pageEnd);
  const full = page.length === PAGE_SIZE; // the server may hold older messages
  let older = [];
  // Keep already loaded history only if it touches the page. Otherwise there is
  // a gap between them, and scrolling up will load it again.
  if (full && thread.items.some((m) => m.id >= page[0].id && m.id <= knownMax)) {
    older = thread.items.filter((m) => m.id < page[0].id);
  }
  const known = new Map(thread.items.map((m) => [m.id, m]));
  return {
    items: [...older, ...page.map((m) => combine(known.get(m.id), m)), ...live],
    hasMore: older.length ? thread.hasMore : full,
    hasNewer: false,
    newestKnown: 0,
    loaded: true,
    failed: false,
  };
}

export function prependOlder(thread, page, before) {
  if (thread.items[0]?.id !== before) return thread; // history was reset meanwhile
  return { ...thread, items: [...page, ...thread.items], hasMore: page.length === PAGE_SIZE };
}

// A stretch of history around one message (see ?around= on the server).
export function windowAround(thread, page, id) {
  const half = PAGE_SIZE / 2;
  const older = page.findIndex((m) => m.id === id);
  const newestKnown = Math.max(thread.newestKnown, lastId(thread.items));
  return {
    items: page,
    hasMore: older === half,
    hasNewer: page.length - older - 1 === half || newestKnown > lastId(page),
    newestKnown,
    loaded: true,
    failed: false,
  };
}

export function appendNewer(thread, page, after) {
  if (!thread.hasNewer || lastId(thread.items) !== after) return thread; // moved elsewhere meanwhile
  const items = [...thread.items, ...page];
  return { ...thread, items, hasNewer: page.length === PAGE_SIZE || thread.newestKnown > lastId(items) };
}

export function patchMessage(items, id, patch) {
  return items.map((m) => (m.id === id ? { ...m, ...patch } : m));
}

export function upsert(thread, message) {
  const { items } = thread;
  const i = items.findIndex((m) => m.id === message.id);
  if (i !== -1) return { ...thread, items: items.map((m, n) => (n === i ? combine(m, message) : m)) };
  // An edit to something we don't show: not loaded yet, or hidden for us.
  if (message.edited) return thread;
  if (thread.hasNewer && message.id > lastId(items)) return { ...thread, newestKnown: Math.max(thread.newestKnown, message.id) };
  if (message.id > lastId(items)) return { ...thread, items: [...items, message] };
  if (message.id < items[0].id) return thread;
  return { ...thread, items: [...items, message].sort((a, b) => a.id - b.id) };
}

export function remove(thread, id) {
  return { ...thread, items: thread.items.filter((m) => m.id !== id)
    .map((m) => (m.reply?.id === id ? { ...m, reply: { id: null } } : m)) };
}

// The customer got or saw support's messages up to an id. Only touches messages
// that are loaded.
export function applyReceipt(thread, { kind, up_to, at }) {
  return { ...thread, items: thread.items.map((m) => {
    if (!m.from_admin || m.id > up_to) return m;
    return { ...m, delivered_at: m.delivered_at || at, seen_at: m.seen_at || (kind === "seen" ? at : null) };
  }) };
}

export const quoteFrom = (m) => ({ id: m.id, text: m.text, kind: kindOf(m), from_admin: m.from_admin });

export const isMine = (reaction, user) => reaction.user_ids.includes(user.id);

// Saved messages followed by the ones still being sent.
export function visibleMessages(thread, outbox, conversation) {
  const saved = new Set(thread.items.map((m) => m.client_id).filter(Boolean));
  return [...thread.items, ...outbox.filter((m) => m.conversation === conversation && !saved.has(m.client_id))];
}
