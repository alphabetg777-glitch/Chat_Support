import { useEffect, useState } from "react";
import Avatar from "./Avatar";
import Icon from "./Icon";

const LABELS = { calling: "Calling…", incoming: "Incoming audio call", connecting: "Connecting…", reconnecting: "Reconnecting…" };

function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Timer({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return <span role="timer">{clock(now - since)}</span>;
}

// Stays above everything while there is a call; the chat remains usable.
export default function CallPanel({ call, name, onAnswer, onHangUp, onMute }) {
  const { phase } = call;
  const talking = phase === "active" || phase === "reconnecting" || phase === "connecting";
  return (
    <section className={`call-panel ${phase}`} aria-label="Audio call">
      <Avatar name={name} size={40} />
      <div className="who">
        <strong>{name}</strong>
        <small role="status">{phase === "active" ? (call.muted ? "Muted" : "On a call") : LABELS[phase] || call.message}</small>
      </div>
      <div className="call-buttons">
        {phase === "active" && <Timer since={call.since} />}
        {talking && (
          <button className="btn btn-outline" onClick={onMute} aria-pressed={call.muted}>{call.muted ? "Unmute" : "Mute"}</button>
        )}
        {phase === "incoming" && <button className="btn call-answer" onClick={onAnswer}><Icon name="phone" size={17} />Answer</button>}
        {phase !== "ended" && (
          <button className="btn call-end" onClick={onHangUp}>{phase === "incoming" ? "Decline" : phase === "calling" ? "Cancel" : "End"}</button>
        )}
      </div>
    </section>
  );
}
