import { useEffect, useRef, useState } from "react";
import { formatDuration, linkExpired } from "../chat/attachments";
import Icon from "./Icon";

let playingNow = null; // only one voice message plays at a time

// The length comes from the server: recordings often don't contain it.
export default function VoiceMessage({ audio, onLinkExpired }) {
  const ref = useRef(null);
  const wanted = useRef(false); // play as soon as a fresh link arrives
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState(false);

  function play() {
    if (playingNow && playingNow !== ref.current) playingNow.pause();
    playingNow = ref.current;
    ref.current.play().catch(() => {}); // failures arrive as an error event
  }

  useEffect(() => {
    if (!wanted.current) return;
    wanted.current = false;
    play();
  }, [audio.url]);

  useEffect(() => {
    const element = ref.current;
    return () => element?.pause();
  }, []);

  function toggle() {
    if (playing) return ref.current.pause();
    if (linkExpired(audio.url)) {
      wanted.current = true;
      onLinkExpired();
      return;
    }
    play();
  }

  if (failed) {
    return (
      <span className="voice-failed">
        This browser can't play the voice message. <a href={audio.url} download="voice-message">Download it</a>
      </span>
    );
  }
  return (
    <span className="voice">
      <button type="button" className="voice-play" onClick={toggle} aria-label={playing ? "Pause voice message" : "Play voice message"}>
        <Icon name={playing ? "pause" : "play"} size={16} />
      </button>
      <input type="range" min={0} max={audio.seconds} step={0.1} value={Math.min(at, audio.seconds)} aria-label="Position"
        aria-valuetext={formatDuration(at)} onChange={(e) => { ref.current.currentTime = +e.target.value; setAt(+e.target.value); }} />
      <span className="voice-time">{formatDuration(playing || at ? at : audio.seconds)}</span>
      <audio ref={ref} src={audio.url} preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEmptied={() => setPlaying(false)} onTimeUpdate={(e) => setAt(e.target.currentTime)}
        onEnded={() => { setPlaying(false); setAt(0); }} onError={() => { setPlaying(false); setFailed(true); }} />
    </span>
  );
}
