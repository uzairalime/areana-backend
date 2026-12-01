const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DEFAULT_VENUE_TYPE,
  listingBox,
  listingSport,
  listingSports,
  splitCsv,
  inBoundingBox,
  withinBudget,
  withinRadius,
} = require('../src/venues/venue-list-query');

test('type defaults to all and does not narrow sport', () => {
  assert.equal(DEFAULT_VENUE_TYPE, 'all');
  assert.equal(listingSport(undefined, undefined), undefined);
  assert.equal(listingSport(undefined, 'all'), undefined);
  assert.equal(listingSport(undefined, ' ALL '), undefined);
  assert.equal(listingSport('', 'all'), undefined);
});

test('sports list wins and amenities stay unique', () => {
  assert.deepEqual(listingSports('Football', 'Hockey, Football, hockey', 'Padel'), [
    'Hockey',
    'Football',
  ]);
  assert.deepEqual(listingSports('Football', undefined, 'all'), ['Football']);
  assert.deepEqual(listingSports(undefined, ' , ', 'Padel'), ['Padel']);
  assert.deepEqual(splitCsv('Parking, Floodlights, parking'), ['Parking', 'Floodlights']);
});

test('type is a sport name only when sport is absent', () => {
  assert.equal(listingSport(undefined, 'Padel'), 'Padel');
  assert.equal(listingSport('Football', 'Padel'), 'Football');
  assert.equal(listingSport('  Cricket  ', 'all'), 'Cricket');
});

test('radius keeps venues inside the km window and drops rows without coordinates', () => {
  assert.equal(withinRadius(12, undefined), true);
  assert.equal(withinRadius(50, 50), true);
  assert.equal(withinRadius(50.1, 50), false);
  assert.equal(withinRadius(null, 50), false);
});

test('bounding box needs all four edges and keeps points inside', () => {
  assert.equal(listingBox({}), undefined);
  assert.equal(listingBox({ minLat: 31 }), 'partial');
  assert.equal(
    listingBox({ minLat: 32, maxLat: 31, minLng: 74, maxLng: 75 }),
    'inverted',
  );
  const box = listingBox({ minLat: 31.4, maxLat: 31.7, minLng: 74.2, maxLng: 74.5 });
  assert.equal(inBoundingBox(31.52, 74.35, box), true);
  assert.equal(inBoundingBox(33, 74.35, box), false);
  assert.equal(inBoundingBox(null, 74.35, box), false);
});

test('budget keeps rates inside the window and drops venues with no rate', () => {
  assert.equal(withinBudget(4000, undefined, undefined), true);
  assert.equal(withinBudget(4000, 2000, 8000), true);
  assert.equal(withinBudget(1500, 2000, 8000), false);
  assert.equal(withinBudget(9000, 2000, 8000), false);
  assert.equal(withinBudget(2000, 2000, 8000), true);
  assert.equal(withinBudget(8000, 2000, 8000), true);
  assert.equal(withinBudget(null, 2000, undefined), false);
});
