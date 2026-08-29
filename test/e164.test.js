'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { toE164, isAllowed, parseAllowedFrom } = require('../src/e164');

test('toE164 keeps a valid E.164 number', () => {
  assert.strictEqual(toE164('+15551230000'), '+15551230000');
});

test('toE164 strips punctuation and spacing', () => {
  assert.strictEqual(toE164('+1 (555) 123-0000'), '+15551230000');
});

test('toE164 assumes +1 for a bare 10-digit US number', () => {
  assert.strictEqual(toE164('5551230000'), '+15551230000');
});

test('toE164 prepends + for 11 digits starting with 1', () => {
  assert.strictEqual(toE164('15551230000'), '+15551230000');
});

test('toE164 supports non-US numbers with explicit +', () => {
  assert.strictEqual(toE164('+44 20 7183 8750'), '+442071838750');
});

test('toE164 returns null for ambiguous input with no country code', () => {
  assert.strictEqual(toE164('12345'), null);
});

test('toE164 returns null for junk', () => {
  assert.strictEqual(toE164(''), null);
  assert.strictEqual(toE164(null), null);
  assert.strictEqual(toE164(undefined), null);
  assert.strictEqual(toE164('not a phone'), null);
});

test('parseAllowedFrom splits, normalizes, drops junk', () => {
  const list = parseAllowedFrom('+15551230000, (555) 123-0001 , , garbage');
  assert.deepStrictEqual(list, ['+15551230000', '+15551230001']);
});

test('parseAllowedFrom returns [] for empty/undefined', () => {
  assert.deepStrictEqual(parseAllowedFrom(''), []);
  assert.deepStrictEqual(parseAllowedFrom(undefined), []);
});

test('isAllowed matches regardless of formatting', () => {
  const list = parseAllowedFrom('+15551230000');
  assert.strictEqual(isAllowed('+1 555-123-0000', list), true);
  assert.strictEqual(isAllowed('5551230000', list), true);
});

test('isAllowed rejects numbers not in the list', () => {
  const list = parseAllowedFrom('+15551230000');
  assert.strictEqual(isAllowed('+15559999999', list), false);
});

test('isAllowed fails closed on an empty list', () => {
  assert.strictEqual(isAllowed('+15551230000', []), false);
});
