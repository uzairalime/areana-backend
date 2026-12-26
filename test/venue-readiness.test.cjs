const assert = require('node:assert/strict');
const test = require('node:test');
const { venueReadiness } = require('../src/venues/venue-readiness');

const readyVenue = {
  images: ['a', 'b', 'c', 'd'],
  photos: [
    { url: 'a', sport: 'Padel' },
    { url: 'b' },
    { url: 'c' },
    { url: 'd' },
  ],
  amenities: ['Parking'],
  lat: 31.5,
  lng: 74.3,
  sports: ['Padel'],
};

test('asks to add a court when none exist', () => {
  const result = venueReadiness(readyVenue, 0, 0);
  assert.equal(result.ready, false);
  assert.ok(result.missing.includes('Add at least one court'));
});

test('says pending courts are waiting for approval', () => {
  const result = venueReadiness(readyVenue, 0, 2);
  assert.equal(result.ready, false);
  assert.ok(result.missing.includes('Courts are waiting for approval'));
  assert.equal(result.missing.includes('Add at least one court'), false);
});
