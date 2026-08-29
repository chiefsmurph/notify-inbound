'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const http = require('../src/providers/http');

const SECRET = 'test_webhook_secret_placeholder';

function makeReq(body, { secret = SECRET, provideSecret = true } = {}) {
  const headers = {};
  if (provideSecret) headers['x-webhook-secret'] = secret;
  return { body, headers };
}

test('handleInbound accepts a valid { from, message } with correct secret', () => {
  const req = makeReq({ from: '+15551230000', message: 'hi' });
  const out = http.handleInbound(req, { secret: SECRET });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.from, '+15551230000');
  assert.strictEqual(out.body, 'hi');
});

test('handleInbound also accepts { from, body }', () => {
  const req = makeReq({ from: '+15551230000', body: 'via body key' });
  const out = http.handleInbound(req, { secret: SECRET });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.body, 'via body key');
});

test('handleInbound rejects a wrong secret', () => {
  const req = makeReq({ from: '+15551230000', message: 'hi' }, { secret: 'wrong', provideSecret: true });
  const out = http.handleInbound(req, { secret: SECRET });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reason, 'bad_secret');
});

test('handleInbound rejects a missing secret header', () => {
  const req = makeReq({ from: '+15551230000', message: 'hi' }, { provideSecret: false });
  const out = http.handleInbound(req, { secret: SECRET });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reason, 'bad_secret');
});

test('handleInbound fails closed when no secret configured', () => {
  const req = makeReq({ from: '+15551230000', message: 'hi' });
  const out = http.handleInbound(req, { secret: '' });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reason, 'no_secret_configured');
});

test('handleInbound reports missing_from when from is absent', () => {
  const req = makeReq({ message: 'no sender' });
  const out = http.handleInbound(req, { secret: SECRET });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reason, 'missing_from');
});

test('timingSafeEqual is false on length mismatch and true on equal', () => {
  assert.strictEqual(http.timingSafeEqual('abc', 'abcd'), false);
  assert.strictEqual(http.timingSafeEqual('abc', 'abc'), true);
  assert.strictEqual(http.timingSafeEqual('abc', 'abd'), false);
});
