import { api } from "./api";

export const pushSupported =
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export function registerSw() {
  if (!("serviceWorker" in navigator)) return;
  if (!import.meta.env.PROD) {
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
    return;
  }
  navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("SW registration failed:", e));
}

function swReady() {
  return navigator.serviceWorker.ready;
}

function b64ToUint8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function getPushState() {
  if (!pushSupported) return "unsupported";
  const sub = await (await swReady()).pushManager.getSubscription();
  if (sub) return "on";
  return Notification.permission === "denied" ? "denied" : "off";
}

export async function subscribePush(token) {
  const reg = await swReady();
  const { public_key } = await api("push/", { token });
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: b64ToUint8(public_key),
  });
  const json = sub.toJSON();
  await api("push/subscribe/", { token, method: "POST", body: json });
  return sub;
}

export async function unsubscribePush(token) {
  const reg = await swReady();
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api("push/unsubscribe/", { token, method: "POST", body: { endpoint: sub.endpoint } });
    await sub.unsubscribe();
  }
}
