import { formatDuration } from "../chat/attachments";
import Icon from "./Icon";

function describe({ status, seconds }, own) {
  if (seconds !== null) return ["Audio call", formatDuration(seconds)];
  if (status === "missed") return own ? ["Audio call", "No answer"] : ["Missed audio call"];
  if (status === "cancelled") return own ? ["Audio call", "Cancelled"] : ["Missed audio call"];
  if (status === "rejected") return ["Audio call", own ? "Declined" : "You declined"];
  return ["Audio call", "Couldn't connect"];
}

// A finished call in the chat. `onCall` is only there for support.
export default function CallMessage({ call, own, onCall }) {
  const [title, detail] = describe(call, own);
  const talked = call.seconds !== null;
  return (
    <span className="call-entry">
      <span className={talked ? "call-icon" : "call-icon missed"}><Icon name={talked ? "phone" : "missed"} size={18} /></span>
      <span className="call-text"><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
      {onCall && <button type="button" onClick={onCall}>Call again</button>}
    </span>
  );
}
