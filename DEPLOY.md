# Production Deployment (Ubuntu 24.04 + Nginx + Daphne + Postgres + Redis)

Assumes a fresh VPS, a domain pointed at it (`chat.example.com` throughout — replace with yours), and a `deploy` user with sudo.

## Architecture

```
Internet → Nginx :443 ── /          → static React build (/var/www/chatsupport)
                       ├─ /static/  → collectstatic output (admin assets)
                       ├─ /api/*    ─┐
                       ├─ /admin/*  ├─→ Daphne :8000 (systemd)
                       └─ /ws/*     ─┘      ├── PostgreSQL
                                            └── Redis (channel layer)
```

## 1. System packages

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-pip nginx postgresql redis-server \
    certbot python3-certbot-nginx
# Node 22+ for building the frontend (nvm or nodesource)
```

## 2. PostgreSQL

```bash
sudo -u postgres psql <<'SQL'
CREATE USER chatsupport WITH PASSWORD 'strong-db-password-here';
CREATE DATABASE chatsupport OWNER chatsupport;
SQL
```

## 3. App checkout

```bash
sudo useradd -m -s /bin/bash deploy     # or reuse your own user
sudo -iu deploy
git clone <repo-url> Chat_Support && cd Chat_Support
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
```

Copy `deploy/env.example` → `.env`, fill in real values (domain, DB password, Brevo creds). Generate the secrets — they must be unique per environment:

```bash
# SECRET_KEY
python -c "from django.core.management.utils import get_random_secret_key as k; print(k())"

# VAPID keypair for Web Push (see PWA_SETUP.md)
vapid --gen
python - <<'EOF'
from cryptography.hazmat.primitives.serialization import load_pem_private_key, Encoding, PublicFormat
import base64
priv = load_pem_private_key(open("private_key.pem","rb").read(), password=None)
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
print("VAPID_PRIVATE_KEY=" + b64(priv.private_numbers().private_value.to_bytes(32, "big")))
print("VAPID_PUBLIC_KEY=" + b64(priv.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)))
EOF
rm -f private_key.pem public_key.pem   # keys live only in .env
```

Without `VAPID_*`, push notifications silently stay off — the rest of the app still works.

## 4. Initialize

```bash
python manage.py migrate
python manage.py collectstatic --noinput   # → staticfiles/ (admin assets)
install -d -m 755 media/chat_images media/chat_files   # writable by the service user
python manage.py createsuperuser           # first support admin
```

## 5. Frontend build

```bash
cd frontend && npm ci && npm run build
sudo mkdir -p /var/www/chatsupport
sudo cp -r dist/* /var/www/chatsupport/
```

## 6. systemd + Nginx

```bash
sudo cp deploy/daphne.service /etc/systemd/system/chatsupport.service
# edit User=/WorkingDirectory=/EnvironmentFile= paths to match your layout
sudo systemctl enable --now chatsupport

sudo cp deploy/nginx.conf /etc/nginx/sites-available/chatsupport
# edit server_name + ssl_certificate paths
sudo ln -s /etc/nginx/sites-available/chatsupport /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d chat.example.com   # fills in the real cert paths
```

## 7. Email deliverability (fixes the spam problem)

In Brevo → **Senders & IP → Domains → Authenticate a domain**: add the DKIM/SPF records it gives you to your DNS, then set `DEFAULT_FROM_EMAIL=support@yourdomain.com`. Verified-sender + aligned auth → inbox.

## Updating

```bash
cd ~/Chat_Support && git pull
source venv/bin/activate
pip install -r requirements.txt
python manage.py migrate
python manage.py collectstatic --noinput
sudo systemctl restart chatsupport     # backend first: new clients rely on it
```

Then the frontend. On a small server, build it on your own machine so the build doesn't compete with live chat:

```bash
cd frontend && npm ci && npm run build
scp -r dist/* user@server:/var/www/chatsupport/
```

## Checklist

- [ ] `DEBUG=False`, real `SECRET_KEY`, tight `ALLOWED_HOSTS`/`CORS_ALLOWED_ORIGINS`/`CSRF_TRUSTED_ORIGINS`
- [ ] `DB_*` set (Postgres, not SQLite), `REDIS_URL` set
- [ ] `sudo systemctl status chatsupport` → active; `journalctl -u chatsupport -f` for logs
- [ ] `media/chat_images/` and `media/chat_files/` are writable by the service user; send an image and confirm it shows for both sides
- [ ] `.env` has `MEDIA_ACCEL_PREFIX=/protected-media/`, matching the `internal` location in Nginx; `/media/chat_images/<file>` returns 404
- [ ] `manage.py orphan_files` lists nothing unexpected; then set `REMOVE_ORPHAN_FILES=True` so the daily cleanup removes leftovers
- [ ] `curl https://chat.example.com/admin/` → 200/302; site loads; WS connects (DevTools → Network → WS)
- [ ] Brevo domain authenticated; test a registration → OTP lands in inbox
- [ ] PWA installable (manifest + sw.js served from `/`), 🔔 toggle subscribes, a reply triggers a notification — see PWA_SETUP.md
- [ ] UFW: `sudo ufw allow 'Nginx Full' && sudo ufw enable` (only 22/80/443 open)

## Audio calls (optional)

Calls are off until a relay is set up **and** the switch is on in the Django admin.

1. `apt install coturn`. Copy `deploy/turnserver.conf` to `/etc/turnserver.conf`, set the public address, and set the secret (`openssl rand -hex 32`). Make it readable by coturn only: `chown root:turnserver` and `chmod 640`.
2. Copy `deploy/coturn-limits.conf` to `/etc/systemd/system/coturn.service.d/limits.conf`, then `systemctl daemon-reload && systemctl enable --now coturn && systemctl restart coturn`.
3. Open port 3478 for UDP and TCP in the firewall (and in the hosting provider's firewall, if used). Nothing else.
4. Put `TURN_URLS` and the same secret as `TURN_SECRET` in `.env`, then restart the app.
5. In the Django admin, open **Audio call settings** and turn calls on. Turning them off ends calls in progress and hides the button.

The admin's **Calls** page lists every call with its result and how long it took to connect.
