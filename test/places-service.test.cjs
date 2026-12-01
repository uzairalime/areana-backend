require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { ServiceUnavailableException } = require('@nestjs/common');
const { PlacesService } = require('../src/places/places.service');

function service({ key = 'test-key', handler }) {
  const cfg = {
    get: (name) => (name === 'googlePlacesKey' ? key : undefined),
  };
  return new PlacesService(cfg).withFetch(async (url, init) =>
    handler(String(url), init ?? {}),
  );
}

test('autocomplete without a Places key is 503, not empty matches', async () => {
  const places = service({
    key: '',
    handler: async () => {
      throw new Error('must not call Google');
    },
  });
  await assert.rejects(
    () => places.autocomplete('Lahore'),
    (error) => error instanceof ServiceUnavailableException,
  );
});

test('autocomplete uses Places API (New) and caches the query', async () => {
  let calls = 0;
  const places = service({
    handler: async (url, init) => {
      calls += 1;
      assert.match(url, /places\.googleapis\.com\/v1\/places:autocomplete/);
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      assert.equal(body.input, 'Lahore');
      assert.equal(body.sessionToken, 'sess-1');
      assert.deepEqual(body.includedRegionCodes, ['pk']);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          suggestions: [
            {
              placePrediction: {
                placeId: 'ChIJ-lahore',
                structuredFormat: {
                  mainText: { text: 'Lahore' },
                  secondaryText: { text: 'Punjab, Pakistan' },
                },
              },
            },
          ],
        }),
      };
    },
  });
  const first = await places.autocomplete('Lahore', 'sess-1');
  const second = await places.autocomplete('Lahore', 'sess-2');
  assert.equal(first.length, 1);
  assert.equal(first[0].primaryText, 'Lahore');
  assert.equal(second[0].id, 'ChIJ-lahore');
  assert.equal(calls, 1);
});

test('autocomplete falls back to legacy Places when New is disabled', async () => {
  const urls = [];
  const places = service({
    handler: async (url) => {
      urls.push(url);
      if (url.includes('places.googleapis.com')) {
        return {
          ok: false,
          status: 403,
          json: async () => ({
            error: { message: 'Places API (New) has not been used in project' },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'OK',
          predictions: [
            {
              place_id: 'ChIJ-legacy',
              structured_formatting: {
                main_text: 'Lahore',
                secondary_text: 'Punjab, Pakistan',
              },
            },
          ],
        }),
      };
    },
  });
  const items = await places.autocomplete('Lahore');
  assert.equal(items[0].id, 'ChIJ-legacy');
  assert.equal(urls.length, 2);
});

test('details uses Places API (New) coordinates', async () => {
  const places = service({
    handler: async (url) => {
      assert.match(url, /places\.googleapis\.com\/v1\/places\/ChIJ-lahore/);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'ChIJ-lahore',
          displayName: { text: 'Lahore' },
          formattedAddress: 'Lahore, Punjab, Pakistan',
          location: { latitude: 31.52, longitude: 74.35 },
          addressComponents: [{ longText: 'Lahore', types: ['locality'] }],
        }),
      };
    },
  });
  const place = await places.details('places/ChIJ-lahore', 'sess-1');
  assert.equal(place.label, 'Lahore');
  assert.equal(place.lat, 31.52);
  assert.equal(place.lng, 74.35);
});
