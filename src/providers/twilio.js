'use strict';

const crypto = require('node:crypto');

/**
 * Twilio inbound-SMS provider.
 *
 * When someone texts your Twilio number, Twilio POSTs an
 * application/x-www-form-urlencoded body to your "A message comes in" webhook
 * with params including: From, To, Body, MessageSid.
 *
 * We authenticate the request by validating the `X-Twilio-Signature` header.
 *
 * Twilio's signature scheme (for form-encoded POSTs):
 *   1. Take the full request URL Twilio hit (scheme + host + path + query).
 *   2. Sort the POST params by key (lexicographic).
 *   3. Append each key immediately followed by its value, concatenated.
 *      -> data = URL + key1 + value1 + key2 + value2 + ...
 *   4. HMAC-SHA1 that string, keyed by your Twilio Auth Token.
 *   5. Base64-encode the digest. That must equal X-Twilio-Signature.
 *
 * Docs: https://www.twilio.com/docs/usage/security#validating-requests
 *
 * We compare using a timing-safe comparison to avoid leaking the expected
 * signature via response timing.
 */

/**
 * Compute the expected Twilio signature for a request.
 *
 * @param {string} authToken   Your Twilio Auth Token (the HMAC key).
 * @param {string} url         The full URL Twilio POSTed to.
 * @param {Object} params      The POST form params (string values).
 * @returns {string}           Base64 HMAC-SHA1 signature.
 */
function computeSignature(authToken, url, params) {
  let data = url;
  const keys = Object.keys(params || {}).sort();
  for (const key of keys) {
    const value = params[key];
    data += key + (value === undefined || value === null ? '' : value);
  }
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
}

/**
 * Constant-time string comparison. Returns false on any length/format mismatch
 * without early-exiting in a way that leaks byte positions.
 *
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
 * Validate an inbound Twilio request signature.
 *
 * @param {Object} args
 * @param {string} args.authToken  Twilio Auth Token.
 * @param {string} args.url        Full URL Twilio hit (must match exactly).
 * @param {Object} args.params     Parsed POST form params.
 * @param {string} args.signature  The X-Twilio-Signature header value.
 * @returns {boolean}
 */
function validateSignature({ authToken, url, params, signature }) {
  if (!authToken || !url || !signature) return false;
  const expected = computeSignature(authToken, url, params);
  return timingSafeEqual(expected, signature);
}

/**
 * Reconstruct the exact URL Twilio signed. Twilio signs the URL it was
 * configured to hit, which may differ from what Express sees if you sit behind
 * a proxy/load-balancer. We honor X-Forwarded-* / a PUBLIC_URL override so the
 * signed URL matches. Order of precedence:
 *   1. PUBLIC_BASE_URL env (+ original path/query) if set  -> most reliable.
 *   2. X-Forwarded-Proto / X-Forwarded-Host headers.
 *   3. The request's own protocol/host.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
function reconstructUrl(req) {
  const originalUrl = req.originalUrl || req.url || '';

  const publicBase = process.env.PUBLIC_BASE_URL;
  if (publicBase) {
    return publicBase.replace(/\/+$/, '') + originalUrl;
  }

  const proto =
    (req.headers['x-forwarded-proto'] && String(req.headers['x-forwarded-proto']).split(',')[0].trim()) ||
    req.protocol ||
    'https';
  const host =
    (req.headers['x-forwarded-host'] && String(req.headers['x-forwarded-host']).split(',')[0].trim()) ||
    req.headers['host'] ||
    '';
  return `${proto}://${host}${originalUrl}`;
}

/**
 * Handle an inbound Twilio SMS webhook.
 *
 * Returns a structured result the server uses to decide what to do. This never
 * throws; on any problem it returns { ok:false, ... } and the server responds
 * with an empty TwiML so as not to reveal internal state to the caller.
 *
 * @param {import('express').Request} req  Express request (body already parsed as form).
 * @param {Object} [opts]
 * @param {string} [opts.authToken] Defaults to process.env.TWILIO_AUTH_TOKEN.
 * @returns {{ ok: boolean, reason?: string, from?: string, body?: string, messageSid?: string }}
 */
function handleInbound(req, opts = {}) {
  const authToken = opts.authToken ?? process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) {
    return { ok: false, reason: 'no_auth_token' };
  }

  const params = req.body && typeof req.body === 'object' ? req.body : {};
  const signature = req.headers ? req.headers['x-twilio-signature'] : undefined;
  const url = reconstructUrl(req);

  if (!validateSignature({ authToken, url, params, signature })) {
    return { ok: false, reason: 'bad_signature' };
  }

  const from = params.From;
  const body = params.Body !== undefined && params.Body !== null ? String(params.Body) : '';
  const messageSid = params.MessageSid;

  if (!from) {
    return { ok: false, reason: 'missing_from' };
  }

  return { ok: true, from: String(from), body, messageSid: messageSid ? String(messageSid) : undefined };
}

/**
 * The empty TwiML response Twilio expects. Sending this (as text/xml) tells
 * Twilio "received, no auto-reply". The server sets the Content-Type.
 * @returns {string}
 */
function twimlEmptyResponse() {
  return '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
}

module.exports = {
  name: 'twilio',
  handleInbound,
  twimlEmptyResponse,
  // exported for tests / advanced use:
  computeSignature,
  validateSignature,
  reconstructUrl,
};
