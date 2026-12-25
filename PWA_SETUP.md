# PWA + Push Notifications

The app is an installable Progressive Web App with Web Push notifications for new messages — no native app needed.

## How it's put together

```
frontend/public/manifest.webmanifest   app metadata (name, icons, standalone)
frontend/public/sw.js                  app-shell cache + push/notificationclick handlers
frontend/public/icons/                 generated PNGs (192, 512, maskable 512, apple 180)
frontend/src/push.js                   SW registration + subscribe/unsubscribe helpers
frontend/src/Dashboard.jsx             🔔 toggle, "Install app" button, ?conv= deep links
chat/models.py PushSubscription        per-user browser push endpoints
chat/views.py  send_push/notify_message  payload + fan-out + dead-subscription cleanup
chat/consumers.py VIEWING              suppresses push while the user reads that chat
```

## Dependencies

- `pywebpush==2.5.0`, `py-vapid==1.9.6` (in `requirements.txt`) — Web Push protocol + VAPID signing
- No frontend deps added — the manifest, service worker, and Push API usage are hand-written.

## VAPID keys

```bash
vapid --gen        # writes private_key.pem / public_key.pem
```

Or generate in Python:

```python
from cryptography.hazmat.primitives.serialization import (
    load_pem_private_key, Encoding, PublicFormat)
import base64
priv = load_pem_private_key(open("private_key.pem","rb").read(), password=None)
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
print("VAPID_PRIVATE_KEY=" + b64(priv.private_numbers().private_value.to_bytes(32, "big")))
print("VAPID_PUBLIC_KEY=" + b64(priv.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)))
```

Put them in `.env`:

```env
VAPID_PRIVATE_KEY=...
VAPID_PUBLIC_KEY=...
VAPID_CLAIMS_SUB=mailto:you@example.com
```

**The private key never leaves the server.** The frontend fetches only the public key from `GET /api/push/` (auth required). If keys are unset, `notify_message` silently no-ops — the app works fine without push.

## API endpoints

| Endpoint | Method | Auth | Purpose |
|---|---|---|---|
| `/api/push/` | GET | token | returns `{"public_key": ...}` |
| `/api/push/subscribe/` | POST | token | upserts `{endpoint, keys:{p256dh,auth}}` (no duplicates — endpoint is unique) |
| `/api/push/unsubscribe/` | POST | token | deletes the caller's row for `{endpoint}` |

Endpoints are validated (`https://` + both keys required); a user can only delete their own subscription.

## Notification flow

`messages` POST → `broadcast()` (WebSocket, as before) → `notify_message()` in a daemon thread:

- agent reply → notifies the customer; customer reply → notifies all staff
- skips the sender, and skips anyone whose WS client reported `{"viewing": <conv id>}`
- payload is generic by design ("You have a new message…") — **no message text on lock screens**
- 404/410 from the push service → subscription deleted automatically
- click → `notificationclick` opens/focuses `/?conv=<id>` and the app selects that conversation

## Dev testing (localhost)

Push works on `localhost` without HTTPS (browsers exempt it). Backend + frontend running normally:

1. Log in → click **🔔 Off** in the header → allow the permission prompt → button becomes **🔔 On**.
2. From a second account (or an admin), send a message → a notification appears even with the tab unfocused.
3. Open the chat and watch the header tab list — with the conversation open, no notification fires (`VIEWING` suppression).
4. 🔔 again unsubscribes and deletes the DB row.

Android-on-LAN testing: the Vite dev server already listens on `0.0.0.0` (`host: true`) — use the LAN URL, or tunnel with `ngrok http 5173` (see NGROK.md) for a proper HTTPS origin.

## Production notes

- **HTTPS is mandatory.** Service workers and Push API only run on secure origins (localhost excepted). Nginx sample in `deploy/nginx.conf` already serves `sw.js`, `manifest.webmanifest`, and `/icons/` from the app root — no extra config needed.
- `start_url`/`scope` are `/`, so the SPA owns the whole origin; keep the deploy root that way.
- After rotating VAPID keys, existing subscriptions break (403) — they're cleaned up on the failed send and users resubscribe on next app open if you re-prompt; simplest is to just rotate rarely.

## Installing the app

**Android (Chrome/Edge):** open the site → tap **Install app** in the header (or ⋮ → *Add to Home screen*) → launches standalone with no browser chrome.

**iOS (Safari, iOS 16.4+):** Share → **Add to Home Screen**. Apple shows no programmatic prompt — the Install button won't appear; this is expected. Push notifications on iOS **require the installed PWA** and iOS 16.4+; they don't work inside plain Safari tabs.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Install button never appears | Must be HTTPS (or localhost); `beforeinstallprompt` also requires the manifest + a fetch handler in the SW — hard-reload after first load |
| 🔔 stuck/denied | Browser blocked the permission — clear it in site settings, then retry |
| Subscribed but no pushes | Check `PushSubscription` rows exist; check `VAPID_*` are set; 410 responses mean the browser revoked the endpoint — toggle 🔔 off/on to resubscribe |
| Notifications while chat is open | By design — `VIEWING` suppresses push when that conversation is on screen |
| iOS: no push at all | Needs iOS 16.4+ **and** the app must be opened from the home-screen icon |
| Emails fine but pushes silent | Push uses OS-level notification settings — check DND / per-app notification permissions |
