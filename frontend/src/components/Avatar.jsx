const PALETTE = [
  "#4f46e5", "#0891b2", "#059669", "#d97706",
  "#dc2626", "#7c3aed", "#db2777", "#475569",
];

export default function Avatar({ name = "?", size = 36, fontSize }) {
  const hash = [...name].reduce((a, c) => a + c.charCodeAt(0), 0);
  const initials = name.trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        fontSize: fontSize || Math.round(size * 0.38),
        background: PALETTE[hash % PALETTE.length],
      }}
    >
      {initials}
    </span>
  );
}
