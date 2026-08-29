'use strict';

const crypto = require('node:crypto');

/**
 * Generic HTTP inbound provider.
 *
 * For any SMS source that can POST a JSON webhook — e.g. an Android SMS-gateway
 * app (SMS Gateway for Android, sms-gate.app, Tasker/AutoRemote, KDE Connect
 * bridges, a Raspberry Pi + GSM modem, etc.).
 *
 * Expected JSON body:
 *   { "from": "+15551230000", "message": "hello" }
 * We also accept `body` in place of `message`:
 *   { "from": "+15551230000", "body": "hello" }
 *
 * Authentication is a shared secret: the sender must include an
 * `x-webhook-secret` header whose value equals INBOUND_WEBHOOK_SECRET. Compared
 * in constant time.
 */

/**
 * Constant-time string comparison. Returns false on length mismatch.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf-8');
  const bufB = Buffer.from(String(b), 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Handle a generic JSON inbound webhook.
 *
 * Never throws. Returns a structured result the server acts on.
 *
 * @param {import('express').Request} req  Express request (JSON body parsed).
 * @param {Object} [opts]
 * @param {string} [opts.secret] Defaults to process.env.INBOUND_WEBHOOK_SECRET.
 * @returns {{ ok: boolean, reason?: string, from?: string, body?: string }}
 */
function handleInbound(req, opts = {}) {
  const secret = opts.secret ?? process.env.INBOUND_WEBHOOK_SECRET;

  // Fail closed: without a configured secret we refuse everything.
  if (!secret) {
    return { ok: false, reason: 'no_secret_configured' };
  }

  const provided = req.headers ? req.headers['x-webhook-secret'] : undefined;
  if (!provided || !timingSafeEqual(provided, secret)) {
    return { ok: false, reason: 'bad_secret' };
  }

  const payload = req.body && typeof req.body === 'object' ? req.body : {};
  const from = payload.from;
  // Accept either `message` or `body`.
  const rawBody = payload.message !== undefined ? payload.message : payload.body;
  const body = rawBody !== undefined && rawBody !== null ? String(rawBody) : '';

  if (!from) {
    return { ok: false, reason: 'missing_from' };
  }

  return { ok: true, from: String(from), body };
}

module.exports = {
  name: 'http',
  handleInbound,
  timingSafeEqual,
};
