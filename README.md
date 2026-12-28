# Alphabet-777

Real-time customer support chat — Django 6 + DRF + Channels backend, React + Vite frontend.

## Features

- Email verification via **6-digit OTP** (hashed in DB, 10-min expiry, 5 attempts max, resend supported)
- Real-time messaging over WebSockets (`/ws/chat/`), REST for history/sends
- Customer dashboard: own conversation opens directly
- Admin dashboard: conversation list, reply, **edit messages**, user management (add/delete customers)
- Messages older than **30 days** are auto-deleted (lazy cleanup + `cleanup_messages` command)
- **Brevo (or any SMTP) email config editable in the Django admin panel** — no code changes or restart needed
- Support handlers are created **only** via the Django admin panel
- Responsive UI (desktop split-pane / mobile list-to-chat)

## Stack

| | |
|---|---|
| Backend | Django 6.1, DRF, TokenAuth, Channels, Daphne |
| Frontend | React, Vite (`frontend/`) — needs **Node 22+** |
| DB | SQLite (dev) — Postgres recommended for prod |
| Channel layer | In-memory (dev) — Redis via `REDIS_URL` for prod |

## Setup (dev)

> Fresh machine / new laptop? Start here: **[SETUP.md](SETUP.md)**

```bash
# backend
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python manage.py migrate
python manage.py createsuperuser    # your first support account
python manage.py runserver          # serves HTTP + WebSocket on :8000

# frontend (separate terminal)
cd frontend
npm install
npm run dev                         # http://localhost:5173, proxies /api and /ws to :8000
```

## Email verification with Brevo

> Full guide: **[BREVO.md](BREVO.md)**

New signups get a 6-digit code by email and stay inactive until they verify. Mail is sent through one of three sources, **checked in this order**:

1. **`MailConfig` row in Django admin** — highest priority
2. **`EMAIL_*` env vars in `.env`** — fallback
3. **Console backend** — default; emails print to the runserver terminal

### Option A — Django admin panel (no restart needed)

1. Create a free [Brevo](https://www.brevo.com) account (300 emails/day free)
2. In Brevo: **SMTP & API → SMTP** → copy your **login email** and click **"Generate a new SMTP key"**
3. In Brevo: **Senders & IP → Senders** → verify the address you'll send *from*
4. Open `http://127.0.0.1:8000/admin/`, log in as a superuser
5. **Chat → Mail configurations → Add** (only one row is allowed — edit it to change):

   | Field | Value |
   |---|---|
   | `smtp_host` | `smtp-relay.brevo.com` |
   | `smtp_port` | `587` |
   | `smtp_user` | your Brevo **login email** |
   | `smtp_password` | the generated **SMTP key** (not your account password) |
   | `use_tls` | ✓ |
   | `from_email` | your verified Brevo sender address |

6. Save — the next signup/resend sends a real email immediately.

### Option B — `.env` (keeps secrets out of the DB)

```env
EMAIL_HOST=smtp-relay.brevo.com
EMAIL_PORT=587
EMAIL_HOST_USER=your-brevo-login@email.com
EMAIL_HOST_PASSWORD=your-smtp-key
EMAIL_USE_TLS=True
DEFAULT_FROM_EMAIL=verified-sender@yourdomain.com
```

Restart the server after editing `.env`. DB config overrides these if a `MailConfig` row exists.

### Testing without Brevo

- **Console backend** (default): register, then copy the OTP from the runserver terminal output.
- **Mailpit** (local fake inbox): `mailpit`, then set `EMAIL_HOST=127.0.0.1`, `EMAIL_PORT=1025` — emails land in a web UI at `:8025`.

> **Note:** `smtp_password` in MailConfig is stored plaintext in the DB — fine for dev, prefer `.env` for real credentials in production.

## API overview

| Endpoint | Purpose |
|---|---|
| `POST /api/register/` | signup (username, email, password) → sends OTP |
| `POST /api/verify/` | verify OTP → returns token (auto-login) |
| `POST /api/resend-verification/` | resend OTP (username + password) |
| `POST /api/login/` | login → token; unverified accounts get `unverified: true` |
| `GET /api/conversations/` | list (admin: all, customer: own) |
| `GET/POST /api/conversations/<id>/messages/` | history / send |
| `PATCH /api/messages/<id>/` | edit message (admin only) |
| `GET/POST /api/users/` | list / create **customers** (admin only) |
| `DELETE /api/users/<id>/` | delete user (admin only, not self) |
| `WS /ws/chat/` | live updates |

## Admin panel

- `http://127.0.0.1:8000/admin/` — superuser login
- **Create support handlers** here: Users → Add → check **Staff status**
- **MailConfig**: live SMTP config (Brevo)
- Conversations/messages are also inspectable here

## Maintenance

```bash
python manage.py cleanup_messages   # delete messages older than 30 days
```

Schedule it daily in production (cron / systemd timer). It also runs lazily on conversation fetches.

## Production checklist

Set via `.env` / environment:

| Variable | Purpose |
|---|---|
| `DEBUG=False` | disable debug |
| `SECRET_KEY` | real secret |
| `ALLOWED_HOSTS` | comma-separated domains |
| `CORS_ALLOWED_ORIGINS` | frontend origin(s) |
| `FRONTEND_URL` | e.g. `https://app.example.com` |
| `REDIS_URL` | e.g. `redis://127.0.0.1:6379/0` — required for multi-process WS |
| `EMAIL_*` | real SMTP creds (or MailConfig) |

Plus: Postgres instead of SQLite, serve via `daphne`/`uvicorn` behind nginx (HTTPS + `wss://`), `npm run build` for the frontend (`dist/`), cron for `cleanup_messages`, and remove/rotate all dev credentials.
