// Pure helpers for one conversation's messages, always sorted by id.

export const PAGE_SIZE = 50;
export const EMPTY_THREAD = { items: [], hasMore: false, loaded: false, failed: false };

const lastId = (items) => (items.length ? items[items.length - 1].id : 0);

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
  return {
    items: [...older, ...page, ...live],
    hasMore: older.length ? thread.hasMore : full,
    loaded: true,
    failed: false,
  };
}

export function prependOlder(thread, page, before) {
  if (thread.items[0]?.id !== before) return thread; // history was reset meanwhile
  return { ...thread, items: [...page, ...thread.items], hasMore: page.length === PAGE_SIZE };
}

export function upsert(thread, message) {
  const { items } = thread;
  const i = items.findIndex((m) => m.id === message.id);
  if (i !== -1) return { ...thread, items: items.with ? items.with(i, message) : items.map((m, n) => (n === i ? message : m)) };
  // An edit to something we don't show: not loaded yet, or hidden for us.
  if (message.edited) return thread;
  if (message.id > lastId(items)) return { ...thread, items: [...items, message] };
  if (message.id < items[0].id) return thread;
  return { ...thread, items: [...items, message].sort((a, b) => a.id - b.id) };
}

export function remove(thread, id) {
  return { ...thread, items: thread.items.filter((m) => m.id !== id) };
}

// Saved messages followed by the ones still being sent.
export function visibleMessages(thread, outbox, conversation) {
  const saved = new Set(thread.items.map((m) => m.client_id).filter(Boolean));
  return [...thread.items, ...outbox.filter((m) => m.conversation === conversation && !saved.has(m.client_id))];
}
