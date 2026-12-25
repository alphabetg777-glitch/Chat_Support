# Brevo Email Setup (OTP Verification)

How to send real verification emails through **Brevo** (free tier: 300 emails/day).

There are two ways to configure it — **Django admin** (no restart, recommended for testing) or **`.env`** (recommended for production). The Django admin config takes priority.

---

## Step 1 — Get your Brevo SMTP credentials

1. Sign up at [brevo.com](https://www.brevo.com) (free plan is enough)
2. Go to **SMTP & API** → **SMTP** tab
3. Note your **Login** — it's your Brevo account email
4. Click **"Generate a new SMTP key"** → copy it (shown once). This is your `smtp_password` — *not* your account password
5. Go to **Senders & IP → Senders** → **Add a sender** → verify the address you'll send *from* (Brevo rejects unverified senders)

---

## Step 2a — Configure via Django admin (instant, no restart)

1. Open `http://127.0.0.1:8000/admin/` and log in as a superuser
2. Go to **Chat → Mail configurations → Add** (only one row allowed — edit it later to change)
3. Fill in:

   | Field | Value |
   |---|---|
   | `smtp_host` | `smtp-relay.brevo.com` |
   | `smtp_port` | `587` |
   | `smtp_user` | your Brevo **login email** |
   | `smtp_password` | the generated **SMTP key** |
   | `use_tls` | ✓ checked |
   | `from_email` | your **verified Brevo sender** address |

4. **Save** — the very next signup or resend sends a real email immediately. No restart.

## Step 2b — Configure via `.env` (production-preferred)

Create/edit `.env` in the project root:

```env
EMAIL_HOST=smtp-relay.brevo.com
EMAIL_PORT=587
EMAIL_HOST_USER=your-brevo-login@email.com
EMAIL_HOST_PASSWORD=your-smtp-key
EMAIL_USE_TLS=True
DEFAULT_FROM_EMAIL=verified-sender@yourdomain.com
```

**Restart the server** after editing `.env`.

> If a `MailConfig` row exists in the admin panel it **overrides** these env values — delete the row to fall back to `.env`.

---

## Step 3 — Test it

1. Open `http://localhost:5173` → **Create an account** with a **real email address**
2. Check that inbox for **"Your Support Chat verification code"** — a 6-digit code
3. Enter it on the verify screen → you're activated and logged in
4. Wrong/expired codes and the **Resend** button also exercise the full flow

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Email prints to terminal instead of sending | MailConfig row missing/wrong `smtp_host`, or env vars not loaded (`.env` needs a restart) |
| `535` / auth error from Brevo | `smtp_password` must be the **SMTP key** from SMTP & API → SMTP, not your Brevo password |
| `SenderNotValid` / 550 error | `from_email` isn't a verified sender — verify it under **Senders & IP** |
| Nothing arrives in inbox | Check spam; check Brevo **Statistics → Transactional → Logs** to see if it was accepted |
| Daily limit hit | Free tier is 300/day — wait for reset or upgrade |

## Security notes

- `smtp_password` in MailConfig is stored **plaintext in the database** — use `.env` for real/production credentials, and don't commit `.env` to git
- Rotate the SMTP key in Brevo if it's ever exposed
- In production, make sure Django admin is only reachable over HTTPS
