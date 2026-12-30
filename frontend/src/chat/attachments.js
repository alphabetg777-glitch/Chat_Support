// What a message's one attachment is, and how to describe it.
const LABELS = { photo: "📷 Photo", document: "📄 Document", voice: "🎤 Voice message" };

export const kindOf = (m) => (m.image ? "photo" : m.audio ? "voice" : m.file ? "document" : null);

export const linkOf = (m) => m.image || m.audio?.url || m.file?.url || null;

// For quotes and the chat list, which only know the kind.
export const previewText = (text, kind, none) => text || LABELS[kind] || none;

export const messagePreview = (m) => m.text || (m.file ? `📄 ${m.file.name}` : LABELS[kindOf(m)]);

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(seconds) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// Links carry the time they stop working: /api/files/<unix seconds>/...
export function linkExpired(url) {
  const expires = url.match(/\/files\/(\d+)\//)?.[1];
  return !!expires && expires * 1000 < Date.now() + 60_000;
}
