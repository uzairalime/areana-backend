const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BadRequestException } = require('@nestjs/common');
const {
  normalizeCancelReason,
  CANCEL_REASON_MAX,
} = require('../src/bookings/cancel-reason');

test('blank cancel reasons stay null so older clients still cancel', () => {
  assert.equal(normalizeCancelReason(undefined), null);
  assert.equal(normalizeCancelReason(null), null);
  assert.equal(normalizeCancelReason('   '), null);
});

test('cancel reasons are trimmed and collapsed', () => {
  assert.equal(normalizeCancelReason('  Change   of plans  '), 'Change of plans');
  assert.equal(normalizeCancelReason('Other: rain delay'), 'Other: rain delay');
});

test('over-long cancel reasons are rejected', () => {
  assert.throws(
    () => normalizeCancelReason('x'.repeat(CANCEL_REASON_MAX + 1)),
    (err) => err instanceof BadRequestException && /200 characters/.test(err.message),
  );
});
