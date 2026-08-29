# notify-inbound

A thin, secure **inbound-SMS webhook forwarder**.

Someone texts your number → a provider (Twilio, or a generic Android SMS
gateway) POSTs that message to this service → this service verifies the request,
checks a sender allowlist, and **forwards the raw message** to your app's URL.

That's it. It does **not** interpret the message, parse commands, or contain any
business logic. Your downstream app owns all of that.

## Why is it separate / "dumb"?

This is the inbound counterpart to a send-only notification service. Keeping
receive-and-forward in its own tiny, boring service means:

- **One job, done safely.** It authenticates provider webhooks (Twilio signature
  or a shared secret), enforces a sender allowlist, and forwards. No surface area
  for command-injection or app logic bugs.
- **Provider changes stay contained.** Swap Twilio for an Android gateway by
  flipping one env var; your app keeps receiving the same `{ from, body, receivedAt }`.
- **Fail-soft by construction.** Handlers never throw and never block the
  provider's HTTP response. A downstream outage can't wedge the webhook.
- **Symmetric with the send side.** Send is dumb ("here's a message, deliver it");
  receive is dumb ("got a message, here it is"). Command interpretation lives in
  exactly one place: your app.

## How it works

```
  Inbound SMS
      │
      ▼
┌───────────────┐   webhook    ┌──────────────────┐   POST { from, body,   ┌──────────┐
│  SMS provider │ ───────────► │  notify-inbound  │ ───── receivedAt } ───► │ your app │
│ (Twilio / GW) │              │                  │                        └──────────┘
└───────────────┘              │ 1. verify auth   │
                               │ 2. allowlist     │
                               │ 3. fire-&-forget │
                               │    forward       │
                               └──────────────────┘
```

1. **Verify** the request:
   - `twilio`: validate the `X-Twilio-Signature` header (HMAC-SHA1 over the
     request URL + sorted POST params, keyed by your Auth Token). Invalid → `403`.
   - `http`: compare the `x-webhook-secret` header against `INBOUND_WEBHOOK_SECRET`
     (constant-time). Wrong/missing → `401`.
2. **Allowlist**: normalize the sender to E.164 and require it to be in
   `ALLOWED_FROM`. Not allowed → respond `200` but do nothing (we don't reveal
   why). Empty `ALLOWED_FROM` → **fail closed** (allow no one).
3. **Respond immediately** to the provider (empty TwiML for Twilio; `{ok:true}`
   for http), then **fire-and-forget** POST the message to `FORWARD_URL`. Forward
   failures are logged, never fatal.

The forwarded payload is always:

```json
{ "from": "+15551230000", "body": "the raw text", "receivedAt": "2026-01-01T00:00:00.000Z" }
```

## Quickstart

Requires Node 18+ (uses the built-in `fetch` and `node:test`).

```bash
git clone <this-repo> notify-inbound
cd notify-inbound
npm install
cp .env.example .env      # then edit .env
npm test                  # run the test suite
npm start                 # start the server (default :3000)
# or: npm run dev         # start with --watch
```

Endpoints:

- `POST /inbound` — the provider webhook target.
- `GET  /health` — liveness probe: `{ ok, provider, allowlistSize }`.

## Configuration

All configuration is via environment variables (see `.env.example`):

| Variable                 | Provider | Description                                                                 |
| ------------------------ | -------- | --------------------------------------------------------------------------- |
| `PORT`                   | all      | Listen port (default `3000`).                                               |
| `INBOUND_PROVIDER`       | all      | `twilio` (default) or `http`.                                               |
| `ALLOWED_FROM`           | all      | Comma-separated E.164 senders. **Empty = allow none (fail closed).**        |
| `FORWARD_URL`            | all      | Where to POST the message JSON.                                             |
| `FORWARD_AUTH`           | all      | Optional. Sent verbatim as the `Authorization` header on the forward.       |
| `TWILIO_AUTH_TOKEN`      | twilio   | Used to validate `X-Twilio-Signature`.                                      |
| `PUBLIC_BASE_URL`        | twilio   | Optional. Exact public base URL Twilio hits, if behind a proxy/tunnel.      |
| `INBOUND_WEBHOOK_SECRET` | http     | Shared secret expected in the `x-webhook-secret` header.                    |

## Point Twilio at it

1. Deploy this service somewhere publicly reachable over HTTPS (or expose your
   local port with a tunnel such as `ngrok`/`cloudflared`).
2. In the **Twilio Console → Phone Numbers → your number → Messaging**, set
   **"A message comes in"** to **Webhook**, method **HTTP POST**, URL:

   ```
   https://your-app.example/inbound
   ```

3. Set `INBOUND_PROVIDER=twilio` and `TWILIO_AUTH_TOKEN=<your Auth Token>` in `.env`.
4. Add your own phone number to `ALLOWED_FROM`, and set `FORWARD_URL` to your app.
5. If you're behind a proxy/tunnel and signature validation fails, set
   `PUBLIC_BASE_URL` to the exact scheme+host Twilio is configured to hit
   (e.g. `https://your-app.example`). Twilio signs that URL, so it must match.

Text your Twilio number; your app should receive the forwarded JSON.

## Point a generic Android SMS gateway (or anything) at it

Use the `http` provider for any source that can POST JSON — e.g. an Android
SMS-gateway app, Tasker, a Pi + GSM modem, etc.

1. Set in `.env`:

   ```
   INBOUND_PROVIDER=http
   INBOUND_WEBHOOK_SECRET=<long random secret, e.g. `openssl rand -hex 32`>
   ```

2. Configure the gateway to POST, on each received SMS, to:

   ```
   POST https://your-app.example/inbound
   Content-Type: application/json
   x-webhook-secret: <the same secret>

   { "from": "+15551230000", "message": "the text" }
   ```

   `{ "from": ..., "body": ... }` is also accepted in place of `message`.

3. Add allowed senders to `ALLOWED_FROM` and set `FORWARD_URL`.

Quick local smoke test (server must be running with the `http` provider):

```bash
curl -sS -X POST http://localhost:3000/inbound \
  -H 'Content-Type: application/json' \
  -H 'x-webhook-secret: YOUR_SECRET_HERE' \
  -d '{"from":"+15551230000","message":"hello"}'
```

## Security notes

- **Provider auth is mandatory.** Twilio requests are rejected (`403`) unless the
  `X-Twilio-Signature` validates against your Auth Token. `http` requests are
  rejected (`401`) unless the shared secret matches. Both comparisons are
  constant-time to avoid timing leaks.
- **Fail closed.** An empty `ALLOWED_FROM` forwards nothing. A missing
  `INBOUND_WEBHOOK_SECRET` rejects every `http` request.
- **Don't leak the allowlist.** A non-allowed but otherwise valid request gets a
  normal `200` and is silently dropped — the sender can't tell allow/deny apart.
- **Always terminate TLS.** Run behind HTTPS so signatures/secrets and message
  bodies aren't sent in cleartext. Behind a proxy, set `PUBLIC_BASE_URL` (or pass
  through `X-Forwarded-Proto`/`X-Forwarded-Host`) so the Twilio signature URL
  matches.
- **Keep secrets out of git.** `.env` and `.env.*` are gitignored; only
  `.env.example` (placeholders) is tracked. Rotate `TWILIO_AUTH_TOKEN` /
  `INBOUND_WEBHOOK_SECRET` / `FORWARD_AUTH` if they ever leak.
- **The body is untrusted input.** This service forwards it verbatim; your
  downstream app must treat `body` as attacker-controlled and validate/parse it.

## Project layout

```
notify-inbound/
├── src/
│   ├── server.js            # Express app: verify → allowlist → fire-and-forget forward
│   ├── forward.js           # POSTs { from, body, receivedAt } to FORWARD_URL (never throws)
│   ├── e164.js              # E.164 normalization + allowlist helpers
│   └── providers/
│       ├── twilio.js        # X-Twilio-Signature validation, TwiML response
│       └── http.js          # generic JSON webhook + shared-secret auth
├── test/
│   ├── e164.test.js
│   ├── twilio.test.js
│   ├── http.test.js
│   ├── forward.test.js
│   └── server.test.js       # end-to-end through the Express app
├── .env.example
├── .gitignore
├── LICENSE
├── package.json
└── README.md
```

## License

MIT — see [LICENSE](./LICENSE).
