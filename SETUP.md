# Setup on a New Machine

Everything needed to run this project after a fresh `git clone`.

## Prerequisites

| Tool | Version | Install |
|---|---|---|
| Python | 3.12+ | `sudo apt install python3 python3-venv python3-pip` |
| Node.js | **22+** (required — Vite 8 breaks on 18) | [nvm](https://github.com/nvm-sh/nvm): `nvm install 22 && nvm use 22` |
| PostgreSQL | 15+ | `sudo apt install postgresql` — *optional in dev, required in prod* |
| Redis | any | `sudo apt install redis-server` — *optional in dev, required in prod* |

## 1. Backend

```bash
cd Chat_Support
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

Create `.env` in the project root (it's gitignored — not in the repo):

```env
# Minimal dev config — everything else is optional
ALLOWED_HOSTS=*
CORS_ALLOWED_ORIGINS=http://localhost:5173
FRONTEND_URL=http://localhost:5173
```

**Database — pick one:**

- **Quick start (no setup):** leave `DB_*` unset → uses `db.sqlite3` automatically.
- **Postgres** (matches production):

  ```bash
  sudo -u postgres psql -c "CREATE USER chatsupport WITH PASSWORD 'dev-pass';"
  sudo -u postgres psql -c "CREATE DATABASE chatsupport OWNER chatsupport;"
  sudo -u postgres psql -c "ALTER ROLE chatsupport CREATEDB;"   # lets `manage.py test` work
  ```

  ```env
  DB_NAME=chatsupport
  DB_USER=chatsupport
  DB_PASSWORD=dev-pass
  DB_HOST=127.0.0.1
  DB_PORT=5432
  ```

Then:

```bash
python manage.py migrate
python manage.py createsuperuser      # your support/admin login
python manage.py runserver            # HTTP + WebSocket on :8000
```

## 2. Frontend

New terminal:

```bash
cd Chat_Support/frontend
nvm use 22            # if nvm's default isn't already 22
npm install
npm run dev           # http://localhost:5173
```

Vite proxies `/api` and `/ws` to `127.0.0.1:8000` — no other config needed.

Open **http://localhost:5173**.

## 3. Test accounts

Demo data is *not* in the repo — create your own superuser, then (optionally) seed test users:

```bash
python manage.py shell -c "
from django.contrib.auth.models import User
for name, staff in [('support1', True), ('alice', False), ('bob', False)]:
    u, _ = User.objects.get_or_create(username=name)
    u.is_staff, u.is_active = staff, True
    u.set_password('Test@1234')
    u.save()
"
```

Or register customers through the UI — the OTP prints in the runserver terminal until SMTP is configured (see BREVO.md).

## 4. Keys & secrets

Every machine needs its own `.env` values — **nothing is committed**:

| Key | How to generate |
|---|---|
| `SECRET_KEY` | `python -c "from django.core.management.utils import get_random_secret_key as k; print(k())"` — dev default works, but **production must set its own** |
| `VAPID_*` | `vapid --gen` in the venv → converts to base64 (see **PWA_SETUP.md** for the exact snippet). Push is silently disabled without these. |
| `EMAIL_HOST_PASSWORD` | Brevo SMTP key — see **BREVO.md**. Without it, emails print to the console. |
| `DB_PASSWORD` | whatever you set when creating the Postgres user |

## 5. Demo to other devices (optional)

- **Same WiFi**: Vite already listens on all interfaces — share `http://<your-lan-ip>:5173` (find IP with `ip addr`)
- **Internet**: `ngrok http 5173` → share the https URL. Works for the whole app including WebSocket chat and push. See **NGROK.md** — remember to add the tunnel URL to `CORS_ALLOWED_ORIGINS` and `FRONTEND_URL`, then restart the backend.

## 6. Tests & checks

```bash
python manage.py check
python manage.py test        # needs Postgres CREATEDB, or unset DB_* to test on sqlite
cd frontend && npx eslint src/
```

## Common issues

| Problem | Fix |
|---|---|
| `Cannot find native binding` / rolldown error | You're on Node <22, or `node_modules` was installed under a different Node — `nvm use 22`, then `rm -rf node_modules package-lock.json && npm install` in `frontend/` |
| `port 8000 already in use` | `fuser -k 8000/tcp` |
| `No module named ...` in backend | `source venv/bin/activate` first |
| Changed `.env` but nothing happened | The dev server doesn't watch `.env` — Ctrl+C `runserver` and start it again |
| `535 Authentication failed` (email) | Brevo `smtp_user` must be the `xxxxxx@smtp-brevo.com` Login from SMTP & API, not your account email — see BREVO.md |
| Emails don't arrive | Expected without SMTP — they print to the runserver terminal |
| Push doesn't work | `VAPID_*` missing from `.env`, or the browser blocked notification permission — see PWA_SETUP.md |
