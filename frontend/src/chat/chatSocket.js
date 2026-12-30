// WebSocket that signs in, notices dead connections and reconnects by itself.

const FIRST_RETRY = 500;
const MAX_RETRY = 15_000;
const READY_TIMEOUT = 10_000;
const PING_EVERY = 25_000;
const PONG_TIMEOUT = 10_000;
const BAD_TOKEN = 4001;

export function createChatSocket({ url, token, getViewing, onReady, onData, onStatus, onBadToken }) {
  let ws = null;
  let attempt = 0;
  let ready = false;
  let stopped = true;
  let retryTimer, readyTimer, pingTimer, pongTimer;

  function clearTimers() {
    clearTimeout(retryTimer);
    clearTimeout(readyTimer);
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
    pongTimer = undefined;
  }

  // Forget the current socket without waiting for it: closing a dead
  // connection can take minutes.
  function discard() {
    clearTimers();
    ready = false;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    ws = null;
  }

  function reconnectLater() {
    discard();
    if (stopped) return;
    onStatus("reconnecting");
    const delay = Math.min(MAX_RETRY, FIRST_RETRY * 2 ** attempt++);
    retryTimer = setTimeout(connect, delay * (0.5 + Math.random() / 2)); // jitter: don't all return at once
  }

  function ping() {
    if (!ready || pongTimer) return;
    ws.send(JSON.stringify({ ping: 1 }));
    pongTimer = setTimeout(reconnectLater, PONG_TIMEOUT);
  }

  function connect() {
    discard();
    ws = new WebSocket(url);
    readyTimer = setTimeout(reconnectLater, READY_TIMEOUT);
    ws.onopen = () => ws.send(JSON.stringify({ token }));
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data);
      if (data.pong) {
        clearTimeout(pongTimer);
        pongTimer = undefined;
      } else if (data.ready) {
        clearTimeout(readyTimer);
        ready = true;
        attempt = 0;
        pingTimer = setInterval(ping, PING_EVERY);
        ws.send(JSON.stringify({ viewing: getViewing() }));
        onStatus("online");
        onReady(data);
      } else {
        onData(data);
      }
    };
    ws.onclose = (ev) => {
      if (ev.code !== BAD_TOKEN) return reconnectLater();
      stop();
      onBadToken();
    };
  }

  // Back online or back on screen: don't sit out the retry delay, and check
  // that a connection which looks open really is.
  function wake() {
    if (document.hidden) return;
    if (ready) ping();
    else if (!ws) {
      attempt = 0;
      connect();
    }
  }

  function start() {
    stopped = false;
    window.addEventListener("online", wake);
    window.addEventListener("offline", reconnectLater);
    document.addEventListener("visibilitychange", wake);
    connect();
  }

  function stop() {
    stopped = true;
    window.removeEventListener("online", wake);
    window.removeEventListener("offline", reconnectLater);
    document.removeEventListener("visibilitychange", wake);
    discard();
  }

  return {
    start,
    stop,
    sendViewing() {
      this.send({ viewing: getViewing() });
    },
    // Returns false if we are not connected.
    send(data) {
      if (ready) ws.send(JSON.stringify(data));
      return ready;
    },
  };
}
