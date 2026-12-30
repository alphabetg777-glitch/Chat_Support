// Short tones made by the browser, so there is nothing to download.
// Each note: [frequency in Hz, start in seconds, length in seconds, volume]
const SOUNDS = {
  soft: [[440, 0, 0.18, 0.12], [587, 0.1, 0.28, 0.1]],
  ding: [[1175, 0, 0.7, 0.16], [2350, 0, 0.35, 0.05]],
  ring: [[660, 0, 0.35, 0.2], [880, 0.2, 0.35, 0.2], [660, 0.6, 0.35, 0.2], [880, 0.8, 0.5, 0.2]],
  ringback: [[425, 0, 0.9, 0.05]],
};
const RING_EVERY = 3000;
const GAP = 1500; // ms between sounds, so a burst of messages makes one

let context = null;
let lastPlayed = 0;

// Browsers allow sound only after the person has used the page, and phones may
// pause it again in the background, so try on every tap and key press.
function unlock() {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return;
  try {
    context ||= new AudioContext();
    if (context.state !== "running") context.resume().catch(() => {});
  } catch { /* no sound on this device */ }
}

// Returns a function that stops listening.
export function allowSounds() {
  const events = ["pointerup", "keydown"];
  events.forEach((name) => document.addEventListener(name, unlock, { passive: true, capture: true }));
  return () => events.forEach((name) => document.removeEventListener(name, unlock, { capture: true }));
}

function start(name) {
  for (const [frequency, at, length, volume] of SOUNDS[name]) {
    const from = context.currentTime + at;
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = frequency;
    gain.gain.setValueAtTime(0, from);
    gain.gain.linearRampToValueAtTime(volume, from + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, from + length);
    tone.connect(gain).connect(context.destination);
    tone.start(from);
    tone.stop(from + length);
  }
}

// For a new message. Stays silent if the browser doesn't allow sound yet:
// waiting would play it at the wrong moment.
export function playSound(name) {
  if (!SOUNDS[name] || context?.state !== "running" || Date.now() - lastPlayed < GAP) return;
  lastPlayed = Date.now();
  start(name);
}

// For a call: repeats until the returned function is called. Rings whatever the
// message sound is set to; silent while the browser doesn't allow sound.
export function startRinging(name) {
  const once = () => {
    if (context?.state === "running") start(name);
    if (name === "ring") navigator.vibrate?.([400, 200, 400]);
  };
  once();
  const timer = setInterval(once, RING_EVERY);
  return () => {
    clearInterval(timer);
    if (name === "ring") navigator.vibrate?.(0);
  };
}

// When choosing one in the settings.
export function previewSound(name) {
  if (!SOUNDS[name]) return;
  unlock();
  context?.resume().then(() => start(name)).catch(() => {});
}
