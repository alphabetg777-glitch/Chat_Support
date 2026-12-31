import Icon from "./Icon";

const LABELS = { sent: "Sent", delivered: "Delivered", seen: "Seen" };

// Ticks on our own side's messages. Customers only ever get "sent": the server
// doesn't tell them more.
export default function MessageStatus({ message }) {
  const status = message.seen_at ? "seen" : message.delivered_at ? "delivered" : "sent";
  return (
    <span className={`ticks ${status}`} role="img" aria-label={LABELS[status]} title={LABELS[status]}>
      <Icon name={status === "sent" ? "check" : "checks"} size={14} />
    </span>
  );
}
