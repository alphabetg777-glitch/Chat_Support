import { useCallback, useEffect, useRef, useState } from "react";

export const MAX_SECONDS = 300;
const MAX_SIZE = 10 * 1024 * 1024;
// MP4 first: every current phone plays it, while older iPhones can't play WebM.
const TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];

// Also false without HTTPS, where browsers hide the microphone.
export const canRecord = () => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined"
  && TYPES.some((type) => MediaRecorder.isTypeSupported(type));

function reason(e) {
  if (e.name === "NotAllowedError") return "Microphone access is blocked. Allow it for this site in your browser settings, then try again.";
  if (e.name === "NotFoundError") return "No microphone was found.";
  return "Couldn't start recording.";
}

// state: idle -> starting (asking for the microphone) -> recording -> ready
// (stopped, not sent). The microphone is released whenever it leaves recording.
export function useVoiceRecorder(onError) {
  const [state, setState] = useState("idle");
  const [seconds, setSeconds] = useState(0);
  const session = useRef(null); // the current recording; replaced or null once abandoned

  const reset = useCallback(() => {
    const s = session.current;
    session.current = null;
    clearInterval(s?.timer);
    if (s?.recorder?.state === "recording") s.recorder.stop();
    s?.stream?.getTracks().forEach((track) => track.stop());
    setState("idle");
    setSeconds(0);
  }, []);

  useEffect(() => reset, [reset]); // leaving the conversation or the page

  const start = useCallback(async () => {
    if (session.current) return;
    const s = { chunks: [], seconds: 0 };
    session.current = s;
    setState("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session.current !== s) { // cancelled while the browser was asking
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      s.stream = stream;
      const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
      s.recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48_000 });
      const startedAt = performance.now();
      const elapsed = () => Math.min((performance.now() - startedAt) / 1000, MAX_SECONDS);
      s.recorder.ondataavailable = (e) => s.chunks.push(e.data);
      // Also runs when the phone takes the microphone away, e.g. for a call.
      s.stopped = new Promise((resolve) => {
        s.recorder.onstop = () => {
          clearInterval(s.timer);
          s.seconds = elapsed();
          stream.getTracks().forEach((track) => track.stop());
          if (session.current === s) { setSeconds(s.seconds); setState("ready"); }
          resolve();
        };
      });
      s.recorder.start();
      s.timer = setInterval(() => {
        setSeconds(elapsed());
        if (elapsed() >= MAX_SECONDS && s.recorder.state === "recording") s.recorder.stop();
      }, 250);
      setState("recording");
    } catch (e) {
      if (session.current !== s) return;
      reset();
      onError(reason(e));
    }
  }, [reset, onError]);

  // Stop listening but keep what was recorded, to send or cancel later.
  const pause = useCallback(() => {
    const s = session.current;
    if (s?.recorder?.state === "recording") s.recorder.stop();
    else if (s && !s.recorder) reset();
  }, [reset]);

  // Ends the recording. Resolves to { file, seconds }, or null if unusable.
  const finish = useCallback(async () => {
    const s = session.current;
    if (!s?.recorder) return null;
    if (s.recorder.state === "recording") s.recorder.stop();
    await s.stopped;
    if (session.current !== s) return null;
    reset();
    const type = s.recorder.mimeType.split(";")[0];
    const file = new File(s.chunks, type === "audio/mp4" ? "voice.m4a" : "voice.webm", { type });
    if (s.seconds < 1 || !file.size) onError("That recording was too short.");
    else if (file.size > MAX_SIZE) onError("That recording is too large to send.");
    else return { file, seconds: Math.round(s.seconds) };
    return null;
  }, [reset, onError]);

  return { state, seconds, start, pause, finish, cancel: reset };
}
