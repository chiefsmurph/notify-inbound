'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { forwardMessage } = require('../src/forward');

const noopLog = () => {};

test('forwardMessage POSTs the expected JSON payload and headers', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return { status: 200 };
  };

  const res = await forwardMessage(
    { from: '+15551230000', body: 'hello', receivedAt: '2020-01-01T00:00:00.000Z' },
    { forwardUrl: 'https://your-app.example/inbound', forwardAuth: 'Bearer test', fetchImpl: fakeFetch, log: noopLog }
  );

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, 'https://your-app.example/inbound');
  assert.strictEqual(calls[0].init.method, 'POST');
  assert.strictEqual(calls[0].init.headers['Content-Type'], 'application/json');
  assert.strictEqual(calls[0].init.headers['Authorization'], 'Bearer test');

  const body = JSON.parse(calls[0].init.body);
  assert.deepStrictEqual(body, {
    from: '+15551230000',
    body: 'hello',
    receivedAt: '2020-01-01T00:00:00.000Z',
  });
});

test('forwardMessage omits Authorization header when no auth configured', async () => {
  let seen;
  const fakeFetch = async (_url, init) => {
    seen = init;
    return { status: 204 };
  };
  const res = await forwardMessage(
    { from: '+15551230000', body: 'x' },
    { forwardUrl: 'https://your-app.example/inbound', fetchImpl: fakeFetch, log: noopLog }
  );
  assert.strictEqual(res.ok, true);
  assert.strictEqual('Authorization' in seen.headers, false);
});

test('forwardMessage fills receivedAt when missing', async () => {
  let bodyStr;
  const fakeFetch = async (_url, init) => {
    bodyStr = init.body;
    return { status: 200 };
  };
  await forwardMessage(
    { from: '+15551230000', body: 'x' },
    { forwardUrl: 'https://your-app.example/inbound', fetchImpl: fakeFetch, log: noopLog }
  );
  const parsed = JSON.parse(bodyStr);
  assert.ok(parsed.receivedAt, 'receivedAt should be auto-populated');
  assert.ok(!Number.isNaN(Date.parse(parsed.receivedAt)), 'receivedAt should be a valid date');
});

test('forwardMessage reports non-2xx as not ok', async () => {
  const fakeFetch = async () => ({ status: 500 });
  const res = await forwardMessage(
    { from: '+15551230000', body: 'x' },
    { forwardUrl: 'https://your-app.example/inbound', fetchImpl: fakeFetch, log: noopLog }
  );
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 500);
});

test('forwardMessage never throws on a network error', async () => {
  const fakeFetch = async () => {
    throw new Error('ECONNREFUSED');
  };
  const res = await forwardMessage(
    { from: '+15551230000', body: 'x' },
    { forwardUrl: 'https://your-app.example/inbound', fetchImpl: fakeFetch, log: noopLog }
  );
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /ECONNREFUSED/);
});

test('forwardMessage skips (no-op) when FORWARD_URL is not set', async () => {
  let called = false;
  const fakeFetch = async () => {
    called = true;
    return { status: 200 };
  };
  const res = await forwardMessage(
    { from: '+15551230000', body: 'x' },
    { forwardUrl: '', fetchImpl: fakeFetch, log: noopLog }
  );
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.skipped, true);
  assert.strictEqual(called, false);
});
