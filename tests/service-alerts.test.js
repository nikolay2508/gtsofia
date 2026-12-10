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
  routeType = null,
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
    ...(routeType === null ? [] : [varintField(3, routeType)]),
    ...(tripId ? [bytesField(4, bytesField(1, tripId))] : []),
    ...(stopId ? [bytesField(5, stopId)] : [])
  ]));
  if (!selectors.length && (tripId || stopId || routeType !== null)) {
    selectors.push(Buffer.concat([
      ...(routeType === null ? [] : [varintField(3, routeType)]),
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

  // Audit every transit type used by Sofia's static GTFS and the legacy
  // realtime type IDs also emitted by ЦГМ: 2=tram, 4=trolleybus.
  const allRoutes = require('../data/routes.json');
  const { getRouteMetadata } = require('../assets/js/route-metadata');
  const byRawType = type => allRoutes.filter(route => Number(route.route_type) === type);
  const routesForType = routeType => handler.__test.getSelectorRouteIds({
    routeType, routeId: '', trip: null, stopId: '', agencyId: ''
  });

  assert.deepEqual(new Set(routesForType(0)), new Set(byRawType(0).map(route => route.route_id)), 'GTFS tram type 0 should match all tram routes');
  assert.deepEqual(new Set(routesForType(1)), new Set(byRawType(1).map(route => route.route_id)), 'GTFS metro type 1 should match all metro routes');
  assert.deepEqual(new Set(routesForType(3)), new Set(byRawType(3).map(route => route.route_id)), 'GTFS bus type 3 should match all bus routes');
  assert.deepEqual(new Set(routesForType(11)), new Set(byRawType(11).map(route => route.route_id)), 'GTFS trolleybus type 11 should match all trolleybus routes');
  assert.deepEqual(new Set(routesForType(2)), new Set(byRawType(0).map(route => route.route_id)), 'ЦГМ realtime type 2 should fall back to static GTFS tram type 0');
  assert.deepEqual(new Set(routesForType(4)), new Set(byRawType(11).map(route => route.route_id)), 'ЦГМ realtime type 4 should fall back to static GTFS trolleybus type 11');

  const trolleyRoute = byRawType(11).find(route =>
    getRouteMetadata(route).type === 'trolley' && directions[route.route_id]?.D1?.pattern?.length
  );
  assert.ok(trolleyRoute, 'current static data should include a trolleybus retained as trolley in the UI');
  const trolleyStopId = String(directions[trolleyRoute.route_id].D1.pattern[0] || '');
  assert.ok(trolleyStopId, 'trolleybus route should have a first stop in directions.json');
  assert.ok(
    handler.__test.getSelectorRouteIds({ routeType: 4, routeId: '', trip: null, stopId: trolleyStopId, agencyId: '' }).has(trolleyRoute.route_id),
    'legacy trolley type + stop selector should still resolve the trolleybus route'
  );

  const trolleyTypeFeed = handler.__test.normalizeFeed(
    makeFeed({
      start: nowSeconds - 60,
      end: nowSeconds + 3600,
      routeId: '',
      routeType: 4,
      id: 'trolley-type-alert'
    }),
    now
  );
  assert.ok(trolleyTypeFeed.alerts[0].routeIds.includes(trolleyRoute.route_id), 'decoded route_type=4 alerts should include affected trolleybus lines');
  assert.ok(trolleyTypeFeed.alerts[0].routes.some(route => route.type === 'trolley'), 'the resolved lines should preserve GTSofia trolleybus icon + pill metadata');

  const tramRoute = byRawType(0).find(route => directions[route.route_id]?.D1?.pattern?.length);
  assert.ok(tramRoute, 'current static data should include a tram with a D1 stop pattern');
  const tramTypeFeed = handler.__test.normalizeFeed(
    makeFeed({
      start: nowSeconds - 60,
      end: nowSeconds + 3600,
      routeId: '',
      routeType: 2,
      id: 'tram-type-alert'
    }),
    now
  );
  assert.ok(tramTypeFeed.alerts[0].routeIds.includes(tramRoute.route_id), 'decoded route_type=2 alerts should include affected tram lines');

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
