# SendGrid DNS + Secret Manager setup (`mail.macrorei.com`)

Cash-buyer email sends from the dedicated subdomain **`mail.macrorei.com`** so `macrorei.com` root reputation stays isolated.

Going live is a **one-key swap**: create Secret Manager secret `SENDGRID_API_KEY`. The server never hardcodes the key. Cloud Run mounts it the same way as `TRACERFY_API_KEY`.

## 1. Authenticate `mail.macrorei.com` in SendGrid

SendGrid → Settings → Sender Authentication → Authenticate Your Domain.

Use:

| Field | Value |
|---|---|
| DNS host | (your DNS provider for `macrorei.com`) |
| Domain | `macrorei.com` |
| Subdomain | `mail` |
| From address after auth | `cody@mail.macrorei.com` |

SendGrid will show three CNAME records. Names look like:

```text
emXXXX.mail.macrorei.com          CNAME  uXXXX.wl.sendgrid.net
s1._domainkey.mail.macrorei.com   CNAME  s1.domainkey.uXXXX.wl.sendgrid.net
s2._domainkey.mail.macrorei.com   CNAME  s2.domainkey.uXXXX.wl.sendgrid.net
```

Copy the **exact** host/value pairs from the SendGrid UI. The `uXXXX` / `emXXXX` tokens are account-specific.

## 2. SPF

If `mail.macrorei.com` has no TXT yet, add:

```text
mail.macrorei.com    TXT    "v=spf1 include:sendgrid.net ~all"
```

If a TXT already exists, add `include:sendgrid.net` to that record. Do not publish two SPF records on the same name.

SendGrid domain authentication CNAMEs also cover SPF for the authenticated subdomain. Keep the TXT above if your DNS host or DMARC checker expects it.

## 3. DKIM

Publish the two SendGrid DKIM CNAMEs from step 1:

```text
s1._domainkey.mail.macrorei.com    CNAME    s1.domainkey.uXXXX.wl.sendgrid.net
s2._domainkey.mail.macrorei.com    CNAME    s2.domainkey.uXXXX.wl.sendgrid.net
```

Wait until SendGrid shows the domain as verified.

## 4. DMARC

Start with monitor mode on the sending subdomain:

```text
_dmarc.mail.macrorei.com    TXT    "v=DMARC1; p=none; rua=mailto:cody@macrorei.com; fo=1; adkim=s; aspf=s"
```

After a clean week of reports, you can raise policy to `p=quarantine` and later `p=reject`.

Optional root record (does not replace the subdomain record):

```text
_dmarc.macrorei.com    TXT    "v=DMARC1; p=none; rua=mailto:cody@macrorei.com"
```

## 5. One-step Secret Manager key swap

Project: `project-c223f844-6371-4c3f-a0c`  
Cloud Run service: `aibhive` · region `us-west1`

```bash
# Create the secret once (paste the SendGrid key when prompted; do not echo it)
printf '%s' "$SENDGRID_API_KEY" | gcloud secrets create SENDGRID_API_KEY \
  --project=project-c223f844-6371-4c3f-a0c \
  --data-file=-

# If the secret already exists, add a new version instead:
# printf '%s' "$SENDGRID_API_KEY" | gcloud secrets versions add SENDGRID_API_KEY \
#   --project=project-c223f844-6371-4c3f-a0c --data-file=-
```

Then re-run **Auto-deploy (web + server)**. The workflow:

1. Grants the Cloud Run runtime service account `roles/secretmanager.secretAccessor` on `SENDGRID_API_KEY`
2. Mounts `SENDGRID_API_KEY=SENDGRID_API_KEY:latest` on Cloud Run `aibhive`
3. Never prints the secret value

On boot, if the env var is empty, the server also loads the same secret with the runtime service account (same path as `TRACERFY_API_KEY`).

## 6. Other env (not secrets)

| Name | Default | Purpose |
|---|---|---|
| `SENDGRID_FROM_EMAIL` | `cody@mail.macrorei.com` | From address on the authenticated subdomain |
| `SENDGRID_REPLY_TO` | `cody@macrorei.com` | Reply-To |
| `SENDGRID_DAILY_CAP` | `100` | Daily batch cap (SendGrid trial is 100/day) |
| `MACROREI_MAILING_ADDRESS` | *(required to live-send)* | CAN-SPAM physical postal address |
| `SENDGRID_UNSUBSCRIBE_SECRET` | falls back to device/cron secret | HMAC key for unsubscribe tokens |

## 7. Approval gate

Live mail never sends on boot or cron.

1. `GET /api/lead-agent/businesses/macrorei/email/templates` — preview the 3 market templates
2. `POST /api/lead-agent/businesses/macrorei/email/campaign/preview` — dry-run counts, sends nothing
3. `POST /api/lead-agent/businesses/macrorei/email/campaign/send` with `{ "approvedByUser": true, "dryRun": false }`

Unsubscribe: `GET https://aibhive.com/api/lead-agent/email/unsubscribe?token=...`  
SendGrid event webhook (bounces / spam / suppressions): `POST https://aibhive.com/api/lead-agent/email/sendgrid-events`

## 8. Verify DNS

```bash
dig +short TXT mail.macrorei.com
dig +short CNAME s1._domainkey.mail.macrorei.com
dig +short CNAME s2._domainkey.mail.macrorei.com
dig +short TXT _dmarc.mail.macrorei.com
```
