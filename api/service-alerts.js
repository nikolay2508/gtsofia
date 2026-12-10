const routesData = require('../data/routes.json');
const directionsData = require('../data/directions.json');
const stopsData = require('../data/stops.json');
const tripsData = require('../data/trips.json');
const { getRouteMetadata } = require('../assets/js/route-metadata');

const ALERTS_URL = 'https://gtfs.sofiatraffic.bg/api/v1/alerts';
const CACHE_TTL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 12_000;

let feedCache = null;
let feedRequestPromise = null;

const CAUSE_LABELS = Object.freeze({
  1: 'Неизвестна причина',
  2: 'Друга причина',
  3: 'Технически проблем',
  4: 'Стачка',
  5: 'Демонстрация',
  6: 'Пътнотранспортно произшествие',
  7: 'Празник',
  8: 'Метеорологични условия',
  9: 'Поддръжка',
  10: 'Строителни дейности',
  11: 'Полицейска дейност',
  12: 'Медицински случай'
});

const EFFECT_LABELS = Object.freeze({
  1: 'Няма обслужване',
  2: 'Намалено обслужване',
  3: 'Значителни закъснения',
  4: 'Обходен маршрут',
  5: 'Допълнително обслужване',
  6: 'Променено обслужване',
  7: 'Друго въздействие',
  8: 'Неизвестно въздействие',
  9: 'Преместена спирка',
  10: 'Без промяна в обслужването',
  11: 'Проблем с достъпността'
});

const SEVERITY_LABELS = Object.freeze({
  1: 'Неизвестна сериозност',
  2: 'Информация',
  3: 'Предупреждение',
  4: 'Сериозно предупреждение'
});

const routesById = new Map(
  routesData.map(route => [String(route.route_id), route])
);
const stopsById = new Map(
  stopsData.map(stop => [String(stop.stop_id), stop])
);
const routeByTripId = new Map(
  tripsData.map(trip => [String(trip.trip_id), String(trip.route_id)])
);
const stopRoutes = buildStopRouteIndex();

// The static GTFS feed uses route_type=0 for trams and route_type=11 for
// trolleybuses. ЦГМ's realtime services also use their internal line-type IDs
// (2=tram, 4=trolleybus) in some EntitySelector payloads. Treat those as
// compatibility fallbacks only when no exact static GTFS route_type exists.
// This preserves standard GTFS meanings if route types 2 (rail) or 4 (ferry)
// are ever added to the Sofia static feed. We intentionally do not alias 1 to
// bus: static GTFS already uses 1 for metro, so that mapping is ambiguous.
const ALERT_ROUTE_TYPE_FALLBACKS = Object.freeze({
  2: 0,
  4: 11
});

function buildStopRouteIndex() {
  const index = new Map();

  for (const [routeId, routeDirections] of Object.entries(directionsData || {})) {
    for (const direction of Object.values(routeDirections || {})) {
      const stopIds = Array.isArray(direction?.pattern)
        ? direction.pattern
        : [];

      for (const rawStopId of stopIds) {
        const stopId = String(rawStopId ?? '').trim();
        if (!stopId) continue;
        if (!index.has(stopId)) index.set(stopId, new Set());
        index.get(stopId).add(String(routeId));
      }
    }
  }

  return index;
}

function readVarint(buffer, offset) {
  let value = 0n;
  let shift = 0n;
  let cursor = offset;

  while (cursor < buffer.length) {
    const byte = buffer[cursor++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value, offset: cursor };
    }
    shift += 7n;
    if (shift > 70n) throw new Error('Невалиден Protobuf varint.');
  }

  throw new Error('Непълен Protobuf varint.');
}

function parseMessage(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  const fields = [];
  let offset = 0;

  while (offset < buffer.length) {
    const tagResult = readVarint(buffer, offset);
    offset = tagResult.offset;
    const tag = Number(tagResult.value);
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (!fieldNumber) throw new Error('Невалиден Protobuf field number.');

    if (wireType === 0) {
      const result = readVarint(buffer, offset);
      offset = result.offset;
      fields.push({ number: fieldNumber, wireType, value: result.value });
    } else if (wireType === 1) {
      if (offset + 8 > buffer.length) throw new Error('Непълно Protobuf поле.');
      fields.push({ number: fieldNumber, wireType, value: buffer.subarray(offset, offset + 8) });
      offset += 8;
    } else if (wireType === 2) {
      const lengthResult = readVarint(buffer, offset);
      offset = lengthResult.offset;
      const length = Number(lengthResult.value);
      if (!Number.isSafeInteger(length) || length < 0 || offset + length > buffer.length) {
        throw new Error('Невалидна дължина на Protobuf поле.');
      }
      fields.push({ number: fieldNumber, wireType, value: buffer.subarray(offset, offset + length) });
      offset += length;
    } else if (wireType === 5) {
      if (offset + 4 > buffer.length) throw new Error('Непълно Protobuf поле.');
      fields.push({ number: fieldNumber, wireType, value: buffer.subarray(offset, offset + 4) });
      offset += 4;
    } else {
      throw new Error(`Неподдържан Protobuf wire type: ${wireType}.`);
    }
  }

  return fields;
}

function getFields(fields, number, wireType = null) {
  return fields.filter(field => field.number === number && (wireType === null || field.wireType === wireType));
}

function getString(fields, number) {
  const field = fields.find(item => item.number === number && item.wireType === 2);
  return field ? field.value.toString('utf8') : '';
}

function getInteger(fields, number) {
  const field = fields.find(item => item.number === number && item.wireType === 0);
  if (!field) return null;
  const value = Number(field.value);
  return Number.isSafeInteger(value) ? value : null;
}

function decodeTranslatedString(buffer) {
  if (!buffer?.length) return '';

  const translations = getFields(parseMessage(buffer), 1, 2).map(field => {
    const fields = parseMessage(field.value);
    return {
      text: getString(fields, 1).trim(),
      language: getString(fields, 2).trim().toLowerCase()
    };
  }).filter(item => item.text);

  if (!translations.length) return '';
  return (
    translations.find(item => item.language === 'bg')
    || translations.find(item => item.language.startsWith('bg-'))
    || translations.find(item => item.language === 'en')
    || translations[0]
  ).text;
}

function decodeTimeRange(buffer) {
  const fields = parseMessage(buffer);
  return {
    start: getInteger(fields, 1),
    end: getInteger(fields, 2)
  };
}

function decodeTripDescriptor(buffer) {
  const fields = parseMessage(buffer);
  return {
    tripId: getString(fields, 1),
    startTime: getString(fields, 2),
    startDate: getString(fields, 3),
    routeId: getString(fields, 5)
  };
}

function decodeEntitySelector(buffer) {
  const fields = parseMessage(buffer);
  const tripField = fields.find(item => item.number === 4 && item.wireType === 2);

  return {
    agencyId: getString(fields, 1),
    routeId: getString(fields, 2),
    routeType: getInteger(fields, 3),
    trip: tripField ? decodeTripDescriptor(tripField.value) : null,
    stopId: getString(fields, 5),
    directionId: getInteger(fields, 6)
  };
}

function decodeAlert(buffer) {
  const fields = parseMessage(buffer);
  const firstString = number => {
    const field = fields.find(item => item.number === number && item.wireType === 2);
    return field ? decodeTranslatedString(field.value) : '';
  };

  return {
    activePeriods: getFields(fields, 1, 2).map(field => decodeTimeRange(field.value)),
    informedEntities: getFields(fields, 5, 2).map(field => decodeEntitySelector(field.value)),
    cause: getInteger(fields, 6),
    effect: getInteger(fields, 7),
    url: firstString(8),
    header: firstString(10),
    description: firstString(11),
    severity: getInteger(fields, 14)
  };
}

function decodeFeedMessage(input) {
  const fields = parseMessage(input);
  const headerField = fields.find(item => item.number === 1 && item.wireType === 2);
  const headerFields = headerField ? parseMessage(headerField.value) : [];
  const entityFields = getFields(fields, 2, 2);
  const alerts = [];

  for (const entityField of entityFields) {
    const entityFieldsDecoded = parseMessage(entityField.value);
    const id = getString(entityFieldsDecoded, 1);
    const alertField = entityFieldsDecoded.find(item => item.number === 5 && item.wireType === 2);
    if (!alertField) continue;

    const decoded = decodeAlert(alertField.value);
    alerts.push({ id: id || `alert-${alerts.length + 1}`, ...decoded });
  }

  return {
    version: getString(headerFields, 1),
    timestamp: getInteger(headerFields, 3),
    alerts
  };
}

function intersectSets(left, right) {
  if (left === null) return new Set(right);
  return new Set([...left].filter(value => right.has(value)));
}

function getSelectorRouteIds(selector) {
  let candidates = null;
  let hasRouteConstraint = false;

  const routeConstraints = [
    selector.routeId,
    selector.trip?.routeId,
    routeByTripId.get(String(selector.trip?.tripId || ''))
  ].map(value => String(value || '').trim()).filter(Boolean);

  for (const routeId of new Set(routeConstraints)) {
    candidates = intersectSets(candidates, new Set([routeId]));
    hasRouteConstraint = true;
  }

  const stopId = String(selector.stopId || '').trim();
  if (stopId) {
    candidates = intersectSets(candidates, stopRoutes.get(stopId) || new Set());
    hasRouteConstraint = true;
  }

  if (selector.routeType !== null && selector.routeType !== undefined) {
    const routeType = Number(selector.routeType);
    const exactMatches = routesData.filter(route => Number(route.route_type) === routeType);
    const fallbackType = ALERT_ROUTE_TYPE_FALLBACKS[routeType];
    const matchingRoutes = exactMatches.length
      ? exactMatches
      : (fallbackType === undefined
        ? []
        : routesData.filter(route => Number(route.route_type) === fallbackType));
    const matches = new Set(matchingRoutes.map(route => String(route.route_id)));
    candidates = intersectSets(candidates, matches);
    hasRouteConstraint = true;
  }

  const agencyId = String(selector.agencyId || '').trim();
  if (agencyId) {
    const matches = new Set(
      routesData
        .filter(route => String(route.agency_id || '').trim() === agencyId)
        .map(route => String(route.route_id))
    );
    candidates = intersectSets(candidates, matches);
    hasRouteConstraint = true;
  }

  return hasRouteConstraint && candidates ? candidates : new Set();
}

function getWindowStatus(alert, nowSeconds) {
  const displayPeriods = alert.activePeriods;

  if (!displayPeriods.length) {
    return { status: 'active', displayPeriods: [] };
  }

  let hasUpcoming = false;
  for (const period of displayPeriods) {
    const start = period.start ?? 0;
    const end = period.end ?? Number.POSITIVE_INFINITY;
    if (nowSeconds >= start && nowSeconds < end) {
      return { status: 'active', displayPeriods };
    }
    if (start > nowSeconds) hasUpcoming = true;
  }

  return {
    status: hasUpcoming ? 'upcoming' : 'expired',
    displayPeriods
  };
}

function normalizeAlert(alert, nowSeconds) {
  const window = getWindowStatus(alert, nowSeconds);
  if (window.status === 'expired') return null;

  const routeIds = new Set();
  for (const selector of alert.informedEntities) {
    for (const routeId of getSelectorRouteIds(selector)) routeIds.add(routeId);
  }

  const routeList = [...routeIds]
    .map(routeId => routesById.get(routeId))
    .filter(Boolean)
    .map(route => getRouteMetadata(route));

  const stopIds = [...new Set(
    alert.informedEntities.map(selector => String(selector.stopId || '').trim()).filter(Boolean)
  )];
  const stopList = stopIds.map(stopId => {
    const stop = stopsById.get(stopId);
    return {
      id: stopId,
      name: String(stop?.osm_stop_name || stop?.stop_name || stop?.gtfs_stop_name || stopId)
    };
  });

  const displayPeriods = window.displayPeriods.map(period => ({
    start: period.start ?? null,
    end: period.end ?? null
  }));

  return {
    id: alert.id,
    header: alert.header || 'Известие за градския транспорт',
    description: alert.description || '',
    url: alert.url || '',
    status: window.status,
    cause: alert.cause,
    causeLabel: CAUSE_LABELS[alert.cause] || 'Причината не е уточнена',
    effect: alert.effect,
    effectLabel: EFFECT_LABELS[alert.effect] || 'Промяна в обслужването',
    severity: alert.severity,
    severityLabel: SEVERITY_LABELS[alert.severity] || 'Информация',
    activePeriods: displayPeriods,
    impactPeriods: [],
    informedEntities: alert.informedEntities,
    routeIds: [...routeIds],
    routes: routeList,
    stopIds,
    stops: stopList
  };
}

function getAlertGroupingKey(alert) {
  // ЦГМ може да публикува едно и също съобщение в отделни FeedEntity записи
  // за различните засегнати линии. Групираме само съобщения с еднакво
  // съдържание и еднакъв период, за да не сливаме различни промени.
  return JSON.stringify({
    header: alert.header,
    description: alert.description,
    url: alert.url,
    status: alert.status,
    cause: alert.cause,
    effect: alert.effect,
    severity: alert.severity,
    activePeriods: alert.activePeriods
  });
}

function mergeUniqueBy(items, additions, getKey) {
  const merged = new Map();
  for (const item of [...(items || []), ...(additions || [])]) {
    const key = String(getKey(item) ?? '');
    if (key && !merged.has(key)) merged.set(key, item);
  }
  return [...merged.values()];
}

function groupEquivalentAlerts(alerts) {
  const groups = new Map();

  for (const alert of alerts) {
    const key = getAlertGroupingKey(alert);
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        ...alert,
        sourceIds: [...new Set([String(alert.id)])],
        routeIds: [...new Set(alert.routeIds || [])],
        routes: mergeUniqueBy([], alert.routes, route => route.id || route.route_id),
        stopIds: [...new Set(alert.stopIds || [])],
        stops: mergeUniqueBy([], alert.stops, stop => stop.id || stop.stop_id),
        informedEntities: [...(alert.informedEntities || [])]
      });
      continue;
    }

    existing.sourceIds = [...new Set([...existing.sourceIds, String(alert.id)])];
    existing.routeIds = [...new Set([...existing.routeIds, ...(alert.routeIds || [])])];
    existing.routes = mergeUniqueBy(existing.routes, alert.routes, route => route.id || route.route_id);
    existing.stopIds = [...new Set([...existing.stopIds, ...(alert.stopIds || [])])];
    existing.stops = mergeUniqueBy(existing.stops, alert.stops, stop => stop.id || stop.stop_id);
    existing.informedEntities = [...existing.informedEntities, ...(alert.informedEntities || [])];
  }

  return [...groups.values()];
}

function getAlertRecency(alert) {
  const starts = (alert.activePeriods || [])
    .map(period => Number(period?.start))
    .filter(Number.isFinite);
  return starts.length ? Math.max(...starts) : Number.NEGATIVE_INFINITY;
}

function sortAlertsNewestFirst(alerts) {
  const statusOrder = { active: 0, upcoming: 1 };
  return alerts.sort((left, right) => {
    // Запазваме активните известия преди предстоящите, но във всяка група
    // поставяме най-новата промяна (най-късния period.start) най-отпред.
    const statusDifference = (statusOrder[left.status] ?? 2) - (statusOrder[right.status] ?? 2);
    if (statusDifference) return statusDifference;

    const recencyDifference = getAlertRecency(right) - getAlertRecency(left);
    return recencyDifference || String(left.header).localeCompare(String(right.header), 'bg');
  });
}

function normalizeFeed(input, now = Date.now()) {
  const decoded = decodeFeedMessage(input);
  const nowSeconds = Math.floor(now / 1000);
  const normalizedAlerts = decoded.alerts
    .map(alert => normalizeAlert(alert, nowSeconds))
    .filter(Boolean);
  const alerts = sortAlertsNewestFirst(groupEquivalentAlerts(normalizedAlerts));

  return {
    status: 'ok',
    updatedAt: new Date().toISOString(),
    feedTimestamp: decoded.timestamp,
    feedVersion: decoded.version,
    alerts
  };
}

async function fetchWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/x-protobuf, application/octet-stream, */*',
        'User-Agent': 'GTSofia/1.0 (GTFS-Realtime service alerts)'
      },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function requestAlerts() {
  const response = await fetchWithTimeout(ALERTS_URL);
  if (!response.ok) {
    throw new Error(`GTFS-Realtime Alerts върна HTTP ${response.status}.`);
  }

  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('ЦГМ върна HTML вместо GTFS-Realtime Protobuf данни.');
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error('ЦГМ върна празен Alerts feed.');
  return normalizeFeed(buffer);
}

async function getAlerts(forceRefresh = false) {
  if (forceRefresh) feedCache = null;

  if (feedCache && Date.now() - feedCache.cachedAt < CACHE_TTL_MS) {
    return feedCache.data;
  }
  if (feedRequestPromise) return feedRequestPromise;

  feedRequestPromise = requestAlerts()
    .then(data => {
      feedCache = { data, cachedAt: Date.now() };
      return data;
    })
    .finally(() => {
      feedRequestPromise = null;
    });

  return feedRequestPromise;
}

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  try {
    const data = await getAlerts(req.query?.refresh === '1');
    return res.status(200).json(data);
  } catch (error) {
    console.error('Неуспешно зареждане на GTFS-Realtime Alerts:', error);
    return res.status(502).json({
      status: 'unavailable',
      error: 'Известията от ЦГМ временно не са достъпни.'
    });
  }
}

handler.__test = {
  decodeFeedMessage,
  decodeAlert,
  decodeEntitySelector,
  normalizeFeed,
  normalizeAlert,
  groupEquivalentAlerts,
  sortAlertsNewestFirst,
  getAlertRecency,
  getSelectorRouteIds,
  alertRouteTypeFallbacks: ALERT_ROUTE_TYPE_FALLBACKS,
  getWindowStatus,
  parseMessage,
  resetCache() {
    feedCache = null;
    feedRequestPromise = null;
  },
  alertUrl: ALERTS_URL
};

module.exports = handler;
