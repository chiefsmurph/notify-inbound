'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const twilio = require('../src/providers/twilio');

const AUTH_TOKEN = 'test_auth_token_placeholder';
const URL = 'https://your-app.example/inbound';

/**
 * Build a fake Express-like request for the Twilio provider, with a correctly
 * computed signature (unless overridden).
 */
function makeReq(params, { authToken = AUTH_TOKEN, url = URL, signature } = {}) {
  const sig = signature !== undefined ? signature : twilio.computeSignature(authToken, url, params);
  return {
    body: params,
    originalUrl: '/inbound',
    protocol: 'https',
    headers: {
      host: 'your-app.example',
      'x-twilio-signature': sig,
    },
  };
}

const SAMPLE = {
  From: '+15551230000',
  To: '+15559990000',
  Body: 'hello world',
  MessageSid: 'SMxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
};

test('validateSignature accepts a correctly computed signature', () => {
  const signature = twilio.computeSignature(AUTH_TOKEN, URL, SAMPLE);
  assert.strictEqual(twilio.validateSignature({ authToken: AUTH_TOKEN, url: URL, params: SAMPLE, signature }), true);
});

test('validateSignature rejects a tampered body', () => {
  const signature = twilio.computeSignature(AUTH_TOKEN, URL, SAMPLE);
  const tampered = { ...SAMPLE, Body: 'different' };
  assert.strictEqual(twilio.validateSignature({ authToken: AUTH_TOKEN, url: URL, params: tampered, signature }), false);
});

test('validateSignature rejects a wrong auth token', () => {
  const signature = twilio.computeSignature(AUTH_TOKEN, URL, SAMPLE);
  assert.strictEqual(
    twilio.validateSignature({ authToken: 'wrong_token', url: URL, params: SAMPLE, signature }),
    false
  );
});

test('validateSignature rejects a wrong URL', () => {
  const signature = twilio.computeSignature(AUTH_TOKEN, URL, SAMPLE);
  assert.strictEqual(
    twilio.validateSignature({ authToken: AUTH_TOKEN, url: 'https://evil.example/inbound', params: SAMPLE, signature }),
    false
  );
});

test('validateSignature rejects a missing signature', () => {
  assert.strictEqual(twilio.validateSignature({ authToken: AUTH_TOKEN, url: URL, params: SAMPLE }), false);
});

test('handleInbound returns ok + parsed fields for a valid request', () => {
  const req = makeReq(SAMPLE);
  const out = twilio.handleInbound(req, { authToken: AUTH_TOKEN });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.from, '+15551230000');
  assert.strictEqual(out.body, 'hello world');
  assert.strictEqual(out.messageSid, SAMPLE.MessageSid);
});

test('handleInbound rejects a bad signature', () => {
  const req = makeReq(SAMPLE, { signature: 'not-the-real-signature' });
  const out = twilio.handleInbound(req, { authToken: AUTH_TOKEN });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reason, 'bad_signature');
});

test('handleInbound reports no_auth_token when token missing', () => {
  const req = makeReq(SAMPLE);
  const out = twilio.handleInbound(req, { authToken: '' });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reason, 'no_auth_token');
});

test('reconstructUrl honors PUBLIC_BASE_URL', () => {
  const prev = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = 'https://public.example';
  try {
    const req = { originalUrl: '/inbound', headers: { host: 'internal' }, protocol: 'http' };
    assert.strictEqual(twilio.reconstructUrl(req), 'https://public.example/inbound');
  } finally {
    if (prev === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = prev;
  }
});

test('twimlEmptyResponse is a valid empty TwiML doc', () => {
  const xml = twilio.twimlEmptyResponse();
  assert.match(xml, /<Response><\/Response>/);
});
