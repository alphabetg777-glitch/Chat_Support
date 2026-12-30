import { startRinging } from "./sounds";

const CONNECT_TIMEOUT = 20_000; // to get sound through, at first or after losing it
const REQUEST_TIMEOUT = 10_000; // for the server to react to calling or answering
const LOST_PATIENCE = 3_000;    // short dropouts repair themselves
const ENDED_SHOWN = 4_000;

const ENDINGS = {
  missed: "No answer",
  rejected: "Call declined",
  cancelled: "Call cancelled",
  failed: "The call couldn't connect",
  dropped: "The other side lost its connection",
  taken: "Answered in another window",
  gone: "The call has ended",
};

export const canCall = () => !!navigator.mediaDevices?.getUserMedia && typeof RTCPeerConnection !== "undefined";

function micReason(e) {
  if (e.name === "NotAllowedError") return "Microphone access is blocked. Allow it for this site in your browser settings, then try again.";
  if (e.name === "NotFoundError") return "No microphone was found.";
  return "Couldn't use the microphone. Another app may be using it.";
}

// One audio call at a time, kept outside React like ChatStore. The agent calls
// and makes the offers; the customer answers. The server only passes messages
// on (chat/calls.py). All sound goes through the relay, never directly, so
// neither side can see the other's address.
export class CallManager {
  // call: null or { id, conversation, incoming, phase, muted, since, message }
  // phase: calling | incoming | connecting | active | reconnecting | ended
  state = { enabled: false, call: null };

  #listeners = new Set();
  #live = null; // the parts of the current call that nobody needs to see

  constructor({ send, onError }) {
    this.send = (call) => send({ call });
    this.onError = onError;
  }

  subscribe = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = () => this.state;

  #set(patch) {
    this.state = { ...this.state, ...patch };
    this.#listeners.forEach((listener) => listener());
  }

  #update(patch) {
    this.#set({ call: { ...this.state.call, ...patch } });
  }

  #begin(call) {
    this.#cleanUp();
    this.#live = { timers: {}, signals: Promise.resolve(), attempt: 0 };
    this.#set({ call: { muted: false, since: null, message: "", ...call } });
    return this.#live;
  }

  #after(name, ms, run) {
    const { timers } = this.#live;
    clearTimeout(timers[name]);
    timers[name] = setTimeout(run, ms);
  }

  #clear(name) {
    clearTimeout(this.#live?.timers[name]);
  }

  // Releases the microphone and everything else. Safe to repeat.
  #cleanUp() {
    const live = this.#live;
    this.#live = null;
    if (!live) return;
    Object.values(live.timers).forEach(clearTimeout);
    live.stopRinging?.();
    live.pc?.close();
    live.mic?.getTracks().forEach((track) => track.stop());
    if (live.audio) live.audio.srcObject = null;
    live.wakeLock?.release().catch(() => {});
  }

  #finish(message) {
    if (!this.state.call || this.state.call.phase === "ended") return;
    this.#cleanUp();
    this.#update({ phase: "ended", message });
    const { call } = this.state;
    setTimeout(() => {
      if (this.state.call?.phase === "ended" && this.state.call.id === call.id) this.#set({ call: null });
    }, ENDED_SHOWN);
  }

  /* ---- what the person does ---- */

  start = async (conversation) => {
    if (this.state.call && this.state.call.phase !== "ended") return;
    const live = this.#begin({ id: null, conversation, incoming: false, phase: "calling" });
    if (!(await this.#openMic(live))) return;
    if (!this.send({ type: "start", conversation })) return this.#finish("You're offline. Please try again.");
    this.#after("request", REQUEST_TIMEOUT, () => this.#finish("The server didn't respond. Please try again."));
  };

  answer = async () => {
    const { call } = this.state;
    if (call?.phase !== "incoming") return;
    const live = this.#live;
    live.stopRinging?.();
    this.#update({ phase: "connecting" });
    this.#prepareAudio(live); // while handling the tap, which phones insist on
    if (!(await this.#openMic(live))) return this.send({ type: "decline", id: call.id });
    if (!this.send({ type: "answer", id: call.id })) return this.#finish("You're offline.");
    this.#after("request", REQUEST_TIMEOUT, () => this.#finish(ENDINGS.failed));
  };

  hangUp = () => {
    const { call } = this.state;
    if (!call || call.phase === "ended") return;
    // Not answered yet on the customer's side means declining.
    this.send({ type: call.phase === "incoming" ? "decline" : "end", id: call.id });
    this.#finish("Call ended");
  };

  toggleMute = () => {
    const muted = !this.state.call.muted;
    this.#live?.mic?.getTracks().forEach((track) => { track.enabled = !muted; });
    this.#update({ muted });
  };

  // Signed out or left the page.
  stop() {
    if (this.state.call && this.state.call.phase !== "incoming" && this.state.call.phase !== "ended") {
      this.send({ type: "end", id: this.state.call.id });
    }
    this.#cleanUp();
    this.#set({ call: null });
  }

  /* ---- what the server says ---- */

  setEnabled(enabled) {
    this.#set({ enabled });
  }

  // Connected, for the first time or again.
  ready({ calls_enabled = false, incoming_call }) {
    this.setEnabled(calls_enabled);
    const { call } = this.state;
    if (this.#live?.key) this.send({ type: "resume", id: call.id, key: this.#live.key });
    else if (this.#live && call.phase !== "incoming" && call.id === null) this.#finish("The connection was lost. Please try again.");
    else if (call?.phase === "incoming" && incoming_call?.id !== call.id) this.#finish(ENDINGS.gone);
    if (incoming_call) this.receive(incoming_call);
  }

  receive(event) {
    const { call } = this.state;
    if (event.type === "incoming") {
      if (!canCall() || (call && call.phase !== "ended")) return;
      const live = this.#begin({ id: event.id, conversation: event.conversation, incoming: true, phase: "incoming" });
      live.stopRinging = startRinging("ring");
      return;
    }
    const live = this.#live;
    if (!live) return;
    if (event.type === "refused") return this.#finish(event.message);
    if (event.type === "ringing" && call.phase === "calling") {
      this.#clear("request");
      Object.assign(live, { key: event.key, ice: event.ice });
      live.stopRinging = startRinging("ringback");
      this.#update({ id: event.id });
      return;
    }
    if (event.id !== call.id) return;
    switch (event.type) {
      case "taken": // if it was this tab, "accepted" has already arrived
        if (!live.key && call.phase === "incoming") this.#finish(ENDINGS.taken);
        return;
      case "accepted":
        this.#clear("request");
        Object.assign(live, { key: event.key, ice: event.ice });
        this.#connect(live);
        return;
      case "answered":
        live.stopRinging?.();
        this.#update({ phase: "connecting" });
        this.#prepareAudio(live);
        this.#connect(live);
        this.#offer(live);
        return;
      case "signal": // one at a time, in order
        live.signals = live.signals.then(() => this.#signal(live, event.signal)).catch((e) => console.warn("Call signal failed:", e));
        return;
      case "resumed":
        if (event.active && live.pc?.connectionState !== "connected") this.#repair(live);
        return;
      case "ended":
        this.#finish(event.reason === "ended" ? "Call ended" : ENDINGS[event.reason] || "Call ended");
    }
  }

  /* ---- sound ---- */

  // False if there is no microphone, or the call was over before we got it.
  async #openMic(live) {
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.#live !== live) {
        mic.getTracks().forEach((track) => track.stop());
        return false;
      }
      live.mic = mic;
      return true;
    } catch (e) {
      if (this.#live === live) {
        this.onError(micReason(e));
        this.#finish("No microphone");
      }
      return false;
    }
  }

  #prepareAudio(live) {
    if (live.audio) return;
    live.audio = new Audio();
    live.audio.autoplay = true;
  }

  #connect(live) {
    if (live.pc) return;
    const pc = new RTCPeerConnection({ iceServers: live.ice, iceTransportPolicy: "relay", bundlePolicy: "max-bundle" });
    live.pc = pc;
    live.mic.getTracks().forEach((track) => pc.addTrack(track, live.mic));
    pc.ontrack = (e) => {
      live.audio.srcObject = e.streams[0] || new MediaStream([e.track]);
      live.audio.play().catch(() => {});
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate?.candidate) return;
      this.#sendSignal({ candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex });
    };
    pc.onconnectionstatechange = () => {
      if (this.#live === live) this.#connectionChanged(live, pc.connectionState);
    };
    this.#giveUpLater(live);
  }

  #giveUpLater(live) {
    if (live.givingUp) return;
    live.givingUp = true;
    this.#after("connect", CONNECT_TIMEOUT, () => {
      this.send({ type: "end", id: this.state.call.id, failed: true });
      this.#finish(ENDINGS.failed);
    });
  }

  #connectionChanged(live, state) {
    if (state === "connected") {
      this.#clear("connect");
      this.#clear("repair");
      live.givingUp = false;
      if (!this.state.call.since) {
        this.send({ type: "connected", id: this.state.call.id });
        // Keep the phone's screen on: a locked phone may cut the microphone.
        navigator.wakeLock?.request("screen").then((lock) => {
          if (this.#live === live) live.wakeLock = lock;
          else lock.release();
        }).catch(() => {});
      }
      this.#update({ phase: "active", since: this.state.call.since || Date.now() });
    } else if (state === "disconnected" || state === "failed") {
      this.#update({ phase: "reconnecting" });
      this.#giveUpLater(live);
      this.#after("repair", state === "failed" ? 0 : LOST_PATIENCE, () => this.#repair(live));
    }
  }

  // Look for a new way through, e.g. after moving from Wi-Fi to mobile data.
  // If this can't be sent now, it is repeated once we are connected again.
  #repair(live) {
    if (this.state.call.incoming) this.#sendSignal({ restart: true });
    else this.#offer(live, { iceRestart: true });
  }

  async #offer(live, options) {
    const attempt = ++live.attempt;
    try {
      await live.pc.setLocalDescription(await live.pc.createOffer(options));
      if (this.#live === live) this.#sendSignal({ type: "offer", attempt, sdp: live.pc.localDescription.sdp });
    } catch (e) {
      console.warn("Call offer failed:", e); // the connect timeout ends the call
    }
  }

  async #signal(live, signal) {
    const { pc } = live;
    if (!pc || this.#live !== live) return;
    if (signal.restart) {
      if (!this.state.call.incoming) await this.#offer(live, { iceRestart: true });
    } else if (signal.candidate) {
      await pc.addIceCandidate(signal);
    } else {
      if (signal.type === "answer" && signal.attempt !== live.attempt) return; // to an offer we have replaced
      await pc.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
      if (signal.type === "answer") return;
      await pc.setLocalDescription(await pc.createAnswer());
      if (this.#live === live) this.#sendSignal({ type: "answer", attempt: signal.attempt, sdp: pc.localDescription.sdp });
    }
  }

  #sendSignal(signal) {
    this.send({ type: "signal", id: this.state.call.id, signal });
  }
}
