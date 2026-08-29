'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const twilio = require('../src/providers/twilio');

const AUTH_TOKEN = 'test_auth_token_placeholder';
const WEBHOOK_SECRET = 'test_webhook_secret_placeholder';

/**
 * Boot the app on an ephemeral port with a captured forward function so we can
 * assert on exactly what would be forwarded, without any real network call.
 */
function startApp(envOverrides, appOpts = {}) {
  // Fresh module registry so createApp reads our env at construction time.
  const prevEnv = { ...process.env };
  Object.assign(process.env, envOverrides);

  delete require.cache[require.resolve('../src/server')];
  const { createApp } = require('../src/server');

  const forwarded = [];
  const app = createApp({
    log: () => {},
    forward: (msg) => forwarded.push(msg),
    ...appOpts,
  });

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        forwarded,
        async close() {
          await new Promise((r) => server.close(r));
          // restore env
          for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete process.env[k];
          Object.assign(process.env, prevEnv);
        },
      });
    });
  });
}

function post(port, path, { headers, body, form } = {}) {
  return new Promise((resolve, reject) => {
    let payload;
    const h = { ...headers };
    if (form) {
      payload = new URLSearchParams(form).toString();
      h['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      h['Content-Type'] = 'application/json';
    }
    if (payload) h['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: h }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Twilio provider, end-to-end through the server
// ---------------------------------------------------------------------------

test('twilio: valid signature + allowed sender -> forwards normalized payload', async () => {
  const ctx = await startApp({
    INBOUND_PROVIDER: 'twilio',
    TWILIO_AUTH_TOKEN: AUTH_TOKEN,
    ALLOWED_FROM: '+15551230000',
  });
  try {
    const params = { From: '+1 (555) 123-0000', To: '+15559990000', Body: 'ping', MessageSid: 'SM123' };
    // The server derives the signed URL from the Host header (no PUBLIC_BASE_URL
    // set), so compute the signature over that exact host:port URL.
    const realUrl = `http://127.0.0.1:${ctx.port}/inbound`;
    const realSig = twilio.computeSignature(AUTH_TOKEN, realUrl, params);

    const res = await post(ctx.port, '/inbound', {
      headers: { 'x-twilio-signature': realSig, host: `127.0.0.1:${ctx.port}` },
      form: params,
    });

    assert.strictEqual(res.status, 200);
    assert.match(res.headers['content-type'], /text\/xml/);
    assert.match(res.body, /<Response><\/Response>/);

    assert.strictEqual(ctx.forwarded.length, 1);
    const msg = ctx.forwarded[0];
    assert.strictEqual(msg.from, '+15551230000'); // normalized to E.164
    assert.strictEqual(msg.body, 'ping');
    assert.ok(msg.receivedAt);
  } finally {
    await ctx.close();
  }
});

test('twilio: bad signature -> 403, no forward', async () => {
  const ctx = await startApp({
    INBOUND_PROVIDER: 'twilio',
    TWILIO_AUTH_TOKEN: AUTH_TOKEN,
    ALLOWED_FROM: '+15551230000',
  });
  try {
    const res = await post(ctx.port, '/inbound', {
      headers: { 'x-twilio-signature': 'bogus', host: `127.0.0.1:${ctx.port}` },
      form: { From: '+15551230000', Body: 'ping' },
    });
    assert.strictEqual(res.status, 403);
    assert.strictEqual(ctx.forwarded.length, 0);
  } finally {
    await ctx.close();
  }
});

test('twilio: valid signature but sender NOT allowed -> 200, no forward', async () => {
  const ctx = await startApp({
    INBOUND_PROVIDER: 'twilio',
    TWILIO_AUTH_TOKEN: AUTH_TOKEN,
    ALLOWED_FROM: '+15551230000',
  });
  try {
    const params = { From: '+15559998888', Body: 'ping' };
    const url = `http://127.0.0.1:${ctx.port}/inbound`;
    const sig = twilio.computeSignature(AUTH_TOKEN, url, params);
    const res = await post(ctx.port, '/inbound', {
      headers: { 'x-twilio-signature': sig, host: `127.0.0.1:${ctx.port}` },
      form: params,
    });
    // Benign 200, but nothing forwarded (don't reveal the block).
    assert.strictEqual(res.status, 200);
    assert.strictEqual(ctx.forwarded.length, 0);
  } finally {
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// Generic HTTP provider, end-to-end through the server
// ---------------------------------------------------------------------------

test('http: correct secret + allowed sender -> forwards', async () => {
  const ctx = await startApp({
    INBOUND_PROVIDER: 'http',
    INBOUND_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ALLOWED_FROM: '+15551230000',
  });
  try {
    const res = await post(ctx.port, '/inbound', {
      headers: { 'x-webhook-secret': WEBHOOK_SECRET },
      body: { from: '5551230000', message: 'from android gateway' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(ctx.forwarded.length, 1);
    assert.strictEqual(ctx.forwarded[0].from, '+15551230000');
    assert.strictEqual(ctx.forwarded[0].body, 'from android gateway');
  } finally {
    await ctx.close();
  }
});

test('http: wrong secret -> 401, no forward', async () => {
  const ctx = await startApp({
    INBOUND_PROVIDER: 'http',
    INBOUND_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ALLOWED_FROM: '+15551230000',
  });
  try {
    const res = await post(ctx.port, '/inbound', {
      headers: { 'x-webhook-secret': 'wrong' },
      body: { from: '+15551230000', message: 'x' },
    });
    assert.strictEqual(res.status, 401);
    assert.strictEqual(ctx.forwarded.length, 0);
  } finally {
    await ctx.close();
  }
});

test('http: empty ALLOWED_FROM fails closed (allow none)', async () => {
  const ctx = await startApp({
    INBOUND_PROVIDER: 'http',
    INBOUND_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ALLOWED_FROM: '',
  });
  try {
    const res = await post(ctx.port, '/inbound', {
      headers: { 'x-webhook-secret': WEBHOOK_SECRET },
      body: { from: '+15551230000', message: 'x' },
    });
    assert.strictEqual(res.status, 200); // benign
    assert.strictEqual(ctx.forwarded.length, 0); // but nothing forwarded
  } finally {
    await ctx.close();
  }
});

test('health endpoint reports provider + allowlist size', async () => {
  const ctx = await startApp({
    INBOUND_PROVIDER: 'http',
    INBOUND_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ALLOWED_FROM: '+15551230000,+15551230001',
  });
  try {
    const out = await new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: ctx.port, path: '/health' }, (res) => {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(d) }));
        })
        .on('error', reject);
    });
    assert.strictEqual(out.status, 200);
    assert.strictEqual(out.body.ok, true);
    assert.strictEqual(out.body.provider, 'http');
    assert.strictEqual(out.body.allowlistSize, 2);
  } finally {
    await ctx.close();
  }
});
