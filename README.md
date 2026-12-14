# SignHook

[![CI](https://github.com/Aaryanvyas/signhook/actions/workflows/ci.yml/badge.svg)](https://github.com/Aaryanvyas/signhook/actions/workflows/ci.yml)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

**Zero-dependency webhook inspector, cryptographic re-signer (`Stripe`, `Razorpay`, `GitHub`, `Shopify`, `Slack`, `Linear`, `Svix/Clerk`, `HMAC-SHA256`), synthetic event sender, and localhost replay workbench.**

**[Try the Live Browser Signature Playground →](https://aaryanvyas.github.io/signhook/)**

Stop failing `stripe.webhooks.constructEvent()` or GitHub HMAC checks whenever you tweak and replay a JSON payload against `localhost`.

![SignHook Workbench](docs/workbench.png)

---

## Why SignHook?

When debugging webhooks locally, simply re-POSTing a captured JSON body breaks cryptographic verification because timestamps expire (`Stripe-Signature: t=...`) or edited JSON changes the HMAC digest.

**SignHook solves this in 5 seconds:**
1. **Local Workbench UI (`http://127.0.0.1:4040`)** — Captures incoming `POST /in/:channel` requests with exact raw bytes, headers, and query params.
2. **Edit, Re-Sign & Replay** — Modify any JSON field in the browser editor, pick `stripe`, `github`, `shopify`, or `hmac-sha256`, enter your local webhook secret (`whsec_...`), and click **Re-sign & Replay**. SignHook computes a fresh valid cryptographic header over the exact body bytes and POSTs it to your local handler.
3. **Offline Synthetic Presets** — Trigger realistic signed webhooks (`checkout.session.completed`, `invoice.payment_failed`, `pull_request.opened`, `orders/create`) in 1 click without hitting external APIs.
4. **Hosted Cloud & Open-Core Mode (`--cloud`)** — Built-in per-channel plan quotas (`free`, `pro`, `team`), exponential retries on HTTP `5xx`, Slack/Discord failure alerts, `/pricing` upgrade UI, and verified Stripe billing webhook handling (`POST /api/billing/webhook`).
5. **Zero Runtime Dependencies** — Built purely on TypeScript + Node.js (`node:http`, `node:crypto`).

---

## Quick Start

```bash
git clone https://github.com/Aaryanvyas/signhook.git
cd signhook
npm install
npm start -- --port 4040 --target http://localhost:3000/api/webhooks
```

Open **`http://127.0.0.1:4040`** in your browser and send test events or point webhooks to `POST http://127.0.0.1:4040/in/default`.

Once published to npm, run it anywhere with:

```bash
npx signhook --port 4040 --target http://localhost:3000/api/webhooks/stripe
```

---

## CLI Usage

```text
Usage:
  signhook [start] [options]
  signhook sign --provider <stripe|github|shopify|hmac-sha256> --secret <sec> --file <payload.json>
  signhook verify --provider <stripe|github|shopify|hmac-sha256> --secret <sec> --header <sig> --file <payload.json>

Options:
  --port <num>            Port for workbench & capture server (default: process.env.PORT or 4040)
  --host <addr>           Bind address (default: 127.0.0.1; 0.0.0.0 in Cloud/Docker)
  --cloud                 Enable multi-tenant Cloud quota & Pro/Team billing enforcement
  --target <url>          Default replay target URL (default: http://localhost:3000/api/webhooks)
  --store <path>          Persist captured webhooks to JSON (default: .signhook/events.json)
  --no-store              Keep events in memory only
  --forward               Immediately forward incoming /in/* requests to --target
  --provider <name>       Signing format: stripe | github | shopify | hmac-sha256 | none
  --secret <value>        Webhook signing secret
```

---

## Supported Signature Formats

| Provider | Header(s) | Format |
|---|---|---|
| `stripe` | `Stripe-Signature` | `t=<unix>,v1=<hmac_sha256(t + "." + rawBody, secret)>` |
| `razorpay` | `X-Razorpay-Signature` | `<hmac_sha256_hex(rawBody, secret)>` |
| `github` | `X-Hub-Signature-256` | `sha256=<hmac_sha256_hex(rawBody, secret)>` |
| `shopify` | `X-Shopify-Hmac-Sha256` | `<hmac_sha256_base64(rawBody, secret)>` |
| `slack` | `X-Slack-Signature`, `X-Slack-Request-Timestamp` | `v0=<hmac_sha256_hex("v0:" + ts + ":" + rawBody, secret)>` |
| `linear` | `Linear-Signature` | `<hmac_sha256_hex(rawBody, secret)>` |
| `svix` | `svix-id`, `svix-timestamp`, `svix-signature` | `v1,<hmac_sha256_base64(id + "." + ts + "." + rawBody, secret)>` |
| `hmac-sha256` | `X-Signature-256` | `sha256=<hmac_sha256_hex(rawBody, secret)>` |

---

## Hosting SignHook Cloud (Fly.io / Render / Pro Billing)

Deploy as a persistent hosted SaaS using the included [Dockerfile](Dockerfile), [fly.toml](fly.toml) (recommended — always-on + persistent `/data` volume), or [render.yaml](render.yaml):

| Plan | Price | Monthly Quotas | Retries & Alerts |
|---|---|---|---|
| **Open Source / Hobby** | `$0` | 500 ingests / 100 replays (unlimited locally) | Local workbench & signing |
| **Indie Pro** | `$9/mo` | 25,000 ingests / 10,000 replays | Up to `3x` automatic retries + Slack/Discord `5xx` alerts |
| **Team** | `$29/mo` | 250,000 ingests / 100,000 replays | Up to `5x` automatic retries + Slack/Discord `5xx` alerts |

Set these environment variables (see [.env.example](.env.example)) when deploying:
- `SIGNHOOK_CLOUD_MODE=true`
- `SIGNHOOK_DATA_DIR=/data` (persistent directory for `events.json` and `tenants.json`)
- `SIGNHOOK_BILLING_WEBHOOK_SECRET=...` — verifies **Stripe**, **Razorpay**, or **Lemon Squeezy** billing webhooks on `POST /api/billing/webhook` and automatically upgrades/downgrades channel plans.
- `SIGNHOOK_PRO_CHECKOUT_URL` / `SIGNHOOK_TEAM_CHECKOUT_URL` — Payment Links shown on `/pricing`.

---

## Contributing

Contributions are welcome! Check [CONTRIBUTING.md](CONTRIBUTING.md) and open `good first issue` tickets to add providers (Svix/Clerk, Linear, Slack, Twilio), test snippet export, or UI improvements.

## License

[MIT](LICENSE)
