const assert = require('node:assert/strict');
const test = require('node:test');
const {
  stringifyFcmData,
  androidChannelId,
  buildMulticastPayload,
} = require('../src/notifications/fcm-message');

test('FCM data values are strings', () => {
  assert.deepEqual(
    stringifyFcmData({ type: 'chat_message', n: 1, skip: null }),
    { type: 'chat_message', n: '1' },
  );
});

test('Android channel ids match the Flutter notification channels', () => {
  assert.equal(androidChannelId('booking_confirmed'), 'pitchside_booking');
  assert.equal(androidChannelId('chat_message'), 'pitchside_update');
  assert.equal(androidChannelId('slot_reminder'), 'pitchside_reminder');
  assert.equal(androidChannelId('booking_cancelled'), 'pitchside_cancel');
  assert.equal(androidChannelId('offer'), 'pitchside_offer');
});

test('multicast payload is high-priority on Android and iOS', () => {
  const payload = buildMulticastPayload(['tok-a'], {
    title: 'Lahore Arena',
    body: 'Your booking is confirmed',
    data: { type: 'booking_confirmed', link: '/bookings' },
  });
  assert.equal(payload.notification.title, 'Lahore Arena');
  assert.equal(payload.android.priority, 'high');
  assert.equal(payload.android.notification.channelId, 'pitchside_booking');
  assert.equal(payload.apns.headers['apns-priority'], '10');
  assert.equal(payload.data.link, '/bookings');
  assert.deepEqual(payload.tokens, ['tok-a']);
});
