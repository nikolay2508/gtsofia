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

function makeFeed({ start, end, routeId = 'A274', stopId = '', tripId = '', header = 'Промяна на маршрута', description = 'Временна организация на движението.', id = 'alert-1' }) {
  const activePeriod = Buffer.concat([
    ...(start === undefined ? [] : [varintField(1, start)]),
    ...(end === undefined ? [] : [varintField(2, end)])
  ]);
  const selector = Buffer.concat([
    ...(routeId ? [bytesField(2, routeId)] : []),
    ...(tripId ? [bytesField(4, bytesField(1, tripId))] : []),
    ...(stopId ? [bytesField(5, stopId)] : [])
  ]);
  const alert = Buffer.concat([
    bytesField(1, activePeriod),
    bytesField(5, selector),
    varintField(6, 10),
    varintField(7, 4),
    bytesField(8, translatedString('https://www.sofiatraffic.bg/')),
    bytesField(10, translatedString(header)),
    bytesField(11, translatedString(description)),
    varintField(14, 3)
  ]);
  const entity = Buffer.concat([
    bytesField(1, id),
    bytesField(5, alert)
  ]);
  const headerMessage = Buffer.concat([
    bytesField(1, '2.0'),
    varintField(3, Math.floor(Date.now() / 1000))
  ]);
  return Buffer.concat([
    bytesField(1, headerMessage),
    bytesField(2, entity)
  ]);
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
