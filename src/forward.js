'use strict';

/**
 * Forward step.
 *
 * Takes a normalized inbound message and POSTs it as JSON to FORWARD_URL.
 * This is fire-and-forget from the caller's perspective: the webhook handler
 * responds to the provider immediately and does NOT await this. We therefore
 * make a hard promise: this function NEVER throws and ALWAYS resolves to an
 * `{ ok, ... }` result object, so an unhandled rejection can never crash the
 * process.
 *
 * We forward the raw body untouched. This service does not interpret commands;
 * the downstream app owns all parsing/command logic.
 */

/**
 * @typedef {Object} ForwardResult
 * @property {boolean} ok      Whether the forward POST succeeded (2xx).
 * @property {number} [status] HTTP status returned by FORWARD_URL, if reached.
 * @property {string} [error]  Human-readable failure reason, if any.
 * @property {boolean} [skipped] True if forwarding was skipped (no URL configured).
 */

/**
 * Forward an inbound message to the configured downstream app.
 *
 * @param {{ from: string, body: string, receivedAt?: string }} message
 * @param {Object} [opts]
 * @param {string} [opts.forwardUrl]  Defaults to process.env.FORWARD_URL.
 * @param {string} [opts.forwardAuth] Defaults to process.env.FORWARD_AUTH.
 * @param {typeof fetch} [opts.fetchImpl] Injectable fetch (for tests).
 * @param {number} [opts.timeoutMs]   Abort the forward after this long. Default 10000.
 * @param {(...args: any[]) => void} [opts.log] Injectable logger. Default console.log.
 * @returns {Promise<ForwardResult>}
 */
async function forwardMessage(message, opts = {}) {
  const forwardUrl = opts.forwardUrl ?? process.env.FORWARD_URL;
  const forwardAuth = opts.forwardAuth ?? process.env.FORWARD_AUTH;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 10000;
  const log = opts.log ?? console.log;

  // No destination configured -> nothing to do. Not an error, just a no-op.
  if (!forwardUrl) {
    log('[forward] FORWARD_URL not set; dropping inbound message');
    return { ok: false, skipped: true, error: 'no_forward_url' };
  }

  if (typeof fetchImpl !== 'function') {
    log('[forward] no fetch implementation available');
    return { ok: false, error: 'no_fetch' };
  }

  // Build a compact, predictable payload for the downstream app.
  const payload = {
    from: message?.from ?? null,
    body: message?.body ?? '',
    receivedAt: message?.receivedAt ?? new Date().toISOString(),
  };

  const headers = { 'Content-Type': 'application/json' };
  if (forwardAuth) headers['Authorization'] = forwardAuth;

  // Bound the request so a hung downstream can't leak sockets forever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(forwardUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const ok = !!res && res.status >= 200 && res.status < 300;
    if (ok) {
      log(`[forward] ok status=${res.status} from=${payload.from}`);
    } else {
      log(`[forward] non-2xx status=${res && res.status} from=${payload.from}`);
    }
    return { ok, status: res ? res.status : undefined };
  } catch (err) {
    // Network error, abort/timeout, DNS failure, etc. Never rethrow.
    const reason = err && err.name === 'AbortError' ? 'timeout' : String(err && err.message ? err.message : err);
    log(`[forward] failed from=${payload.from} error=${reason}`);
    return { ok: false, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { forwardMessage };
