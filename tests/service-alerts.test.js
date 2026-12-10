const assert = require('node:assert/strict');
const handler = require('../api/service-alerts');
const directions = require('../data/directions.json');

function encodeVarint(value) {
  let number = BigInt(value);
  const bytes = [];
  while (number > 0x7fn) {
    bytes.push(Number((number & 0x7fn) | 0x80n));
    number >>= 7n;
  }
  bytes.push(Number(number));
  return Buffer.from(bytes);
}

function varintField(number, value) {
  return Buffer.concat([encodeVarint((number << 3) | 0), encodeVarint(value)]);
}

function bytesField(number, value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  return Buffer.concat([
    encodeVarint((number << 3) | 2),
    encodeVarint(buffer.length),
    buffer
  ]);
}

function translatedString(text, language = 'bg') {
  const translation = Buffer.concat([
    bytesField(1, text),
    bytesField(2, language)
  ]);
  return bytesField(1, translation);
}

function makeAlertEntity({
  start,
  end,
  routeId = 'A274',
  routeIds = null,
  stopId = '',
  tripId = '',
  header = 'Промяна на маршрута',
  description = 'Временна организация на движението.',
  id = 'alert-1',
  cause = 10,
  effect = 4,
  severity = 3
}) {
  const activePeriod = Buffer.concat([
    ...(start === undefined ? [] : [varintField(1, start)]),
    ...(end === undefined ? [] : [varintField(2, end)])
  ]);
  const selectedRouteIds = routeIds || (routeId ? [routeId] : []);
  const selectors = selectedRouteIds.map(selectedRouteId => Buffer.concat([
    ...(selectedRouteId ? [bytesField(2, selectedRouteId)] : []),
    ...(tripId ? [bytesField(4, bytesField(1, tripId))] : []),
    ...(stopId ? [bytesField(5, stopId)] : [])
  ]));
  if (!selectors.length && (tripId || stopId)) {
    selectors.push(Buffer.concat([
      ...(tripId ? [bytesField(4, bytesField(1, tripId))] : []),
      ...(stopId ? [bytesField(5, stopId)] : [])
    ]));
  }
  const alert = Buffer.concat([
    bytesField(1, activePeriod),
    ...selectors.map(selector => bytesField(5, selector)),
    varintField(6, cause),
    varintField(7, effect),
    bytesField(8, translatedString('https://www.sofiatraffic.bg/')),
    bytesField(10, translatedString(header)),
    bytesField(11, translatedString(description)),
    varintField(14, severity)
  ]);
  return Buffer.concat([
    bytesField(1, id),
    bytesField(5, alert)
  ]);
}

function makeFeedFromEntities(entities) {
  const headerMessage = Buffer.concat([
    bytesField(1, '2.0'),
    varintField(3, Math.floor(Date.now() / 1000))
  ]);
  return Buffer.concat([
    bytesField(1, headerMessage),
    ...entities.map(entity => bytesField(2, entity))
  ]);
}

function makeFeed(options) {
  return makeFeedFromEntities([makeAlertEntity(options)]);
}

(async () => {
  const now = Date.now();
  const nowSeconds = Math.floor(now / 1000);

  const activeFeed = makeFeed({ start: nowSeconds - 60, end: nowSeconds + 3600 });
  const normalized = handler.__test.normalizeFeed(activeFeed, now);
  assert.equal(normalized.status, 'ok');
  assert.equal(normalized.alerts.length, 1);
  assert.equal(normalized.alerts[0].status, 'active');
  assert.equal(normalized.alerts[0].header, 'Промяна на маршрута');
  assert.equal(normalized.alerts[0].description, 'Временна организация на движението.');
  assert.equal(normalized.alerts[0].effectLabel, 'Обходен маршрут');
  assert.deepEqual(normalized.alerts[0].routeIds, ['A274']);
  assert.equal(normalized.alerts[0].routes[0].id, 'A274');
  assert.equal(normalized.alerts[0].routes[0].icon, 'assets/icons/bus.svg');
  assert.deepEqual(normalized.alerts[0].sourceIds, ['alert-1']);

  const otherRoute = require('../data/routes.json').find(route => route.route_id !== 'A274');
  assert.ok(otherRoute, 'fixture should include a second route for grouping tests');
  const groupedFeed = makeFeedFromEntities([
    makeAlertEntity({ start: nowSeconds - 300, end: nowSeconds + 3600, routeId: 'A274', id: 'same-alert-route-1' }),
    makeAlertEntity({ start: nowSeconds - 300, end: nowSeconds + 3600, routeId: otherRoute.route_id, id: 'same-alert-route-2' })
  ]);
  const grouped = handler.__test.normalizeFeed(groupedFeed, now);
  assert.equal(grouped.alerts.length, 1, 'matching GTFS entities should be grouped as one alert');
  assert.deepEqual(new Set(grouped.alerts[0].routeIds), new Set(['A274', otherRoute.route_id]));
  assert.equal(grouped.alerts[0].routes.length, 2, 'one grouped alert should retain both changed lines');
  assert.deepEqual(grouped.alerts[0].sourceIds, ['same-alert-route-1', 'same-alert-route-2']);

  const oneEntityManyLines = handler.__test.normalizeFeed(
    makeFeed({
      start: nowSeconds - 200,
      end: nowSeconds + 3600,
      routeId: '',
      routeIds: ['A274', otherRoute.route_id],
      id: 'one-entity-many-lines'
    }),
    now
  );
  assert.equal(oneEntityManyLines.alerts.length, 1);
  assert.equal(oneEntityManyLines.alerts[0].routes.length, 2, 'one Alert with multiple informed entities should keep all changed lines together');

  const sortedFeed = makeFeedFromEntities([
    makeAlertEntity({ start: nowSeconds - 900, end: nowSeconds + 3600, routeId: 'A274', id: 'oldest' }),
    makeAlertEntity({ start: nowSeconds - 100, end: nowSeconds + 3600, routeId: otherRoute.route_id, id: 'newest', header: 'Друга промяна' }),
    makeAlertEntity({ start: nowSeconds - 500, end: nowSeconds + 3600, routeId: 'A274', id: 'middle', header: 'Трета промяна' })
  ]);
  const sorted = handler.__test.normalizeFeed(sortedFeed, now);
  assert.deepEqual(sorted.alerts.map(alert => alert.id), ['newest', 'middle', 'oldest'], 'newest active alerts should appear first');

  const upcoming = handler.__test.normalizeFeed(
    makeFeed({ start: nowSeconds + 600, end: nowSeconds + 3600 }),
    now
  );
  assert.equal(upcoming.alerts[0].status, 'upcoming');

  const expired = handler.__test.normalizeFeed(
    makeFeed({ start: nowSeconds - 600, end: nowSeconds - 1 }),
    now
  );
  assert.equal(expired.alerts.length, 0, 'expired alerts should not be returned');

  const trips = require('../data/trips.json');
  const tripForA274 = trips.find(trip => trip.route_id === 'A274');
  assert.ok(tripForA274, 'fixture should include a trip for route A274');
  const tripScoped = handler.__test.normalizeFeed(
    makeFeed({ start: nowSeconds - 10, end: nowSeconds + 600, routeId: '', tripId: tripForA274.trip_id }),
    now
  );
  assert.deepEqual(tripScoped.alerts[0].routeIds, ['A274'], 'a trip-only alert should resolve its route through trips.json');

  const routeA274FirstStop = directions.A274.D1.pattern[0];
  const stopScoped = handler.__test.normalizeFeed(
    makeFeed({ start: nowSeconds - 10, end: nowSeconds + 600, routeId: '', stopId: routeA274FirstStop }),
    now
  );
  assert.ok(stopScoped.alerts[0].routeIds.includes('A274'), 'a stop-only alert should resolve routes serving that stop');

  const originalFetch = global.fetch;
  try {
    handler.__test.resetCache();
    const fixture = activeFeed;
    global.fetch = async url => {
      assert.equal(String(url), handler.__test.alertUrl);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/x-protobuf' },
        async arrayBuffer() { return fixture; }
      };
    };

    const responsePayload = await new Promise(async (resolve, reject) => {
      const res = {
        headers: {},
        setHeader(name, value) { this.headers[name] = value; },
        status(code) { this.statusCode = code; return this; },
        json(value) { this.payload = value; resolve({ statusCode: this.statusCode, payload: value, headers: this.headers }); return this; }
      };
      try {
        await handler({ method: 'GET', query: {} }, res);
      } catch (error) {
        reject(error);
      }
    });

    assert.equal(responsePayload.statusCode, 200);
    assert.equal(responsePayload.payload.alerts[0].id, 'alert-1');
    assert.equal(responsePayload.headers['Access-Control-Allow-Origin'], '*');

    const methodRes = {
      setHeader() {},
      status(code) { this.statusCode = code; return this; },
      json(value) { this.payload = value; return this; }
    };
    await handler({ method: 'POST', query: {} }, methodRes);
    assert.equal(methodRes.statusCode, 405);
  } finally {
    global.fetch = originalFetch;
    handler.__test.resetCache();
  }

  console.log('service-alerts: GTFS-Realtime decoding, route/stop mapping and API tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
