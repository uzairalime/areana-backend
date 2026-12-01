const assert = require('node:assert/strict');
const test = require('node:test');
const { bookingNoticeCopy } = require('../src/notifications/booking-notice');
const {
  bookingConfirmedEmailContent,
} = require('../src/notifications/booking-confirmed-email');
const {
  conversationAccessWhere,
  isArenaSide,
  previewOf,
  readAtFor,
} = require('../src/conversations/conversation-query');

test('booking create and confirm copy both sides', () => {
  const created = bookingNoticeCopy({
    type: 'booking_created',
    venueName: 'Arena One',
    when: '2026-10-28 19:00',
  });
  assert.match(created.player.body, /Arena One/);
  assert.match(created.owner.title, /request/i);

  const confirmed = bookingNoticeCopy({
    type: 'booking_confirmed',
    venueName: 'Arena One',
    when: '2026-10-28 19:00',
  });
  assert.match(confirmed.player.title, /confirmed/i);
  assert.match(confirmed.owner.body, /confirmed/);
});

test('cancel copy names the actor', () => {
  const player = bookingNoticeCopy({
    type: 'booking_cancelled',
    venueName: 'Arena One',
    when: '2026-10-28 19:00',
    actor: 'player',
  });
  assert.match(player.player.body, /You cancelled/);
  assert.match(player.owner.body, /player cancelled/);

  const owner = bookingNoticeCopy({
    type: 'booking_cancelled',
    venueName: 'Arena One',
    when: '2026-10-28 19:00',
    actor: 'owner',
  });
  assert.match(owner.player.body, /arena/);
  assert.match(owner.owner.body, /You cancelled/);
});

test('confirmed booking email includes arena location and code', () => {
  const mail = bookingConfirmedEmailContent({
    playerName: 'Ali',
    venueName: 'Padel Court 14',
    address: '25 Sports Lane',
    city: 'Lahore',
    lat: 31.52,
    lng: 74.35,
    date: '2026-11-19T00:00:00.000Z',
    startMinutes: 17 * 60,
    endMinutes: 18 * 60,
    courtName: 'Padel 1',
    sport: 'Padel',
    code: 'FGZ3QHUDEF',
    amount: 7000,
  });
  assert.match(mail.subject, /Padel Court 14/);
  assert.match(mail.text, /25 Sports Lane/);
  assert.match(mail.text, /Lahore/);
  assert.match(mail.text, /FGZ3QHUDEF/);
  assert.match(mail.text, /17:00/);
  assert.match(mail.html, /25 Sports Lane/);
  assert.match(mail.html, /maps\.google\.com/);
  assert.equal(mail.html.includes('<script'), false);
});

test('conversation helpers stay tight', () => {
  assert.equal(isArenaSide('owner', 'player'), true);
  assert.equal(isArenaSide('player', 'player'), false);
  assert.equal(previewOf('  hello   world  '), 'hello world');
  assert.equal(previewOf('x'.repeat(90)).endsWith('...'), true);
  const where = conversationAccessWhere('u1');
  assert.equal(where.OR.length, 3);
  assert.equal(
    readAtFor('p', {
      playerId: 'p',
      playerLastReadAt: new Date('2026-01-01'),
      ownerLastReadAt: null,
    })?.toISOString().startsWith('2026-01-01'),
    true,
  );
});
