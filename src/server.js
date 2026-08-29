'use strict';

require('dotenv').config();

const express = require('express');

const twilioProvider = require('./providers/twilio');
const httpProvider = require('./providers/http');
const { forwardMessage } = require('./forward');
const { isAllowed, parseAllowedFrom, toE164 } = require('./e164');

/**
 * notify-inbound
 *
 * A thin, secure inbound-SMS webhook forwarder. It RECEIVES an inbound SMS from
 * a provider webhook, authenticates it, checks a sender allowlist, and FORWARDS
 * the raw message to a downstream app URL. It does NOT interpret commands — the
 * downstream app owns all command logic.
 *
 * Design goals (mirrors the send-only sibling service):
 *  - Dumb: no parsing, no business logic. Receive -> verify -> forward.
 *  - Fail-soft: handlers never throw; they always send a benign response.
 *  - Secure by default: signature/secret verification, sender allowlist that
 *    fails CLOSED (empty allowlist = allow none).
 */

const PROVIDERS = {
  twilio: twilioProvider,
  http: httpProvider,
};

/**
 * Build the Express app. Exposed as a factory so tests can mount it without
 * binding a port, and can inject a fake `forward` and `log`.
 *
 * @param {Object} [opts]
 * @param {string} [opts.provider]   Provider name. Default INBOUND_PROVIDER or 'twilio'.
 * @param {(msg: object) => void} [opts.forward] Injectable forward fn (for tests).
 * @param {(...args:any[]) => void} [opts.log]   Injectable logger.
 * @returns {import('express').Express}
 */
function createApp(opts = {}) {
  const log = opts.log ?? console.log;
  const providerName = (opts.provider ?? process.env.INBOUND_PROVIDER ?? 'twilio').toLowerCase();
  const provider = PROVIDERS[providerName];

  // Fire-and-forget forward. Default forwards to FORWARD_URL. Tests can override.
  const doForward =
    opts.forward ??
    ((message) => {
      // Deliberately NOT awaited by the request handler.
      forwardMessage(message, { log }).catch((err) => {
        // forwardMessage never rejects, but belt-and-suspenders:
        log(`[forward] unexpected rejection: ${err && err.message}`);
      });
    });

  const allowedFrom = parseAllowedFrom(process.env.ALLOWED_FROM);
  if (allowedFrom.length === 0) {
    log('[startup] WARNING: ALLOWED_FROM is empty — failing CLOSED, no senders will be forwarded');
  }

  const app = express();

  // Parse both content types up front; each provider reads whichever it needs.
  // Twilio posts form-encoded; the generic http provider posts JSON.
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());

  // Liveness probe.
  app.get('/health', (_req, res) => {
    res.json({ ok: true, provider: providerName, allowlistSize: allowedFrom.length });
  });

  if (!provider) {
    // Misconfigured provider: still boot, but every inbound is a benign no-op.
    log(`[startup] ERROR: unknown INBOUND_PROVIDER "${providerName}" — inbound disabled`);
    app.post('/inbound', (_req, res) => sendBenign(res, providerName));
    return app;
  }

  app.post('/inbound', (req, res) => {
    let result;
    try {
      result = provider.handleInbound(req);
    } catch (err) {
      // Provider handlers are written not to throw, but never trust that.
      log(`[inbound] provider threw: ${err && err.message}`);
      return sendBenign(res, providerName);
    }

    if (!result || !result.ok) {
      // Auth failure / malformed / missing fields. For Twilio a bad signature
      // is a real rejection (403); everything else we treat as a benign 200 so
      // we don't leak which check failed. The generic http provider returns 401
      // on bad secret so a legitimate integrator gets a clear signal.
      const reason = result && result.reason;
      if (providerName === 'twilio' && reason === 'bad_signature') {
        log('[inbound] twilio signature invalid — rejecting');
        return res.status(403).type('text/xml').send(provider.twimlEmptyResponse());
      }
      if (providerName === 'http' && (reason === 'bad_secret' || reason === 'no_secret_configured')) {
        log(`[inbound] http auth failed: ${reason}`);
        return res.status(401).json({ ok: false });
      }
      log(`[inbound] ignored: ${reason || 'unknown'}`);
      return sendBenign(res, providerName);
    }

    // Authenticated. Now enforce the sender allowlist.
    const fromNorm = toE164(result.from);
    if (!isAllowed(result.from, allowedFrom)) {
      // Respond 200 but do NOTHING. Do not reveal that the sender is blocked.
      log(`[inbound] sender not allowed (from=${fromNorm || result.from}); dropping silently`);
      return sendBenign(res, providerName);
    }

    // Build the normalized message and hand it to the fire-and-forget forwarder.
    const message = {
      from: fromNorm || String(result.from),
      body: result.body || '',
      receivedAt: new Date().toISOString(),
    };

    log(`[inbound] accepted from=${message.from} len=${message.body.length}; forwarding`);
    // Respond to the provider IMMEDIATELY; forwarding happens out of band.
    sendBenign(res, providerName);
    doForward(message);
  });

  return app;
}

/**
 * Send the provider-appropriate benign "received" response.
 *  - twilio: empty TwiML, text/xml, 200.
 *  - http:   { ok: true }, 200.
 * @param {import('express').Response} res
 * @param {string} providerName
 */
function sendBenign(res, providerName) {
  if (providerName === 'twilio') {
    return res.status(200).type('text/xml').send(twilioProvider.twimlEmptyResponse());
  }
  return res.status(200).json({ ok: true });
}

// Start the server only when run directly (not when imported by tests).
if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`notify-inbound listening on :${port} (provider=${process.env.INBOUND_PROVIDER || 'twilio'})`);
  });
}

module.exports = { createApp, sendBenign };
