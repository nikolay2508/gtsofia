const routesData = require('../data/routes.json');
const directionsData = require('../data/directions.json');
const stopsData = require('../data/stops.json');
const tripsData = require('../data/trips.json');
const stopRoutesData = require('../data/stop-routes.json');
const { getRouteMetadata, normalizeRouteRef: normalizeRouteMetadataRef } = require('../assets/js/route-metadata');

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
const stopRoutes = buildStopRouteIndex(stopRoutesData);
const stopRoutesComplete = stopRoutesData?.complete === true;
const routesWithCuratedDirections = new Set(Object.keys(directionsData || {}));
const routeIdLookup = new Map();
const routeShortNameLookup = new Map();
const routeDisplayNumberLookup = new Map();
const normalizeRouteRef = value => normalizeRouteMetadataRef(value);

// Sofia Traffic has also been observed to publish its legacy surface-mode
// identifiers in some EntitySelector records: 2 for tram and 4 for trolleybus.
// Treat them as fallbacks only when the static Sofia feed has no routes with
// that exact route_type, so standard GTFS matches always take precedence.
const ALERT_ROUTE_TYPE_FALLBACKS = Object.freeze({
  2: 0,
  4: 11
});

function addRouteLookup(index, key, routeId) {
  const normalizedKey = String(key ?? '').trim().toUpperCase();
  if (!normalizedKey) return;
  if (!index.has(normalizedKey)) index.set(normalizedKey, new Set());
  index.get(normalizedKey).add(String(routeId));
}

for (const route of routesData) {
  const routeId = String(route.route_id);
  addRouteLookup(routeIdLookup, routeId, routeId);
  addRouteLookup(routeShortNameLookup, route.route_short_name, routeId);
  const metadata = getRouteMetadata(route);
  addRouteLookup(routeDisplayNumberLookup, metadata?.number, routeId);
}

function normalizeExternalStopId(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  if (!raw) return '';
  if (raw.startsWith('M')) return raw;

  // Match Scripts/transport_data/config.py::normalize_stop_id exactly:
  // surface stop IDs are represented in GTSofia by their digits, padded to
  // four characters (e.g. A0328 -> 0328, TB123 -> 0123).
  const digits = raw.replace(/\D/g, '');
  return digits.padStart(4, '0');
}

function addStopRoute(index, rawStopId, rawRouteId) {
  const stopId = normalizeExternalStopId(rawStopId);
  const routeId = String(rawRouteId ?? '').trim();
  if (!stopId || !routeId) return;
  if (!index.has(stopId)) index.set(stopId, new Set());
  index.get(stopId).add(routeId);
}

function buildStopRouteIndex(data = {}) {
  const index = new Map();
  const routesByStop = data?.routesByStop && typeof data.routesByStop === 'object'
    ? data.routesByStop
    : {};

  // The generated index is built from ALL static GTFS stop_times.txt rows.
  // It therefore covers services that have no representative directions.json
  // pattern (e.g. replacement buses and trolleybus routes).
  for (const [stopId, routeIds] of Object.entries(routesByStop)) {
    for (const routeId of Array.isArray(routeIds) ? routeIds : []) {
      addStopRoute(index, stopId, routeId);
    }
  }

  // Retain directions.json as a backwards-compatible fallback for old
  // deployments and for any stop not yet present in the generated index.
  for (const [routeId, routeDirections] of Object.entries(directionsData || {})) {
    for (const direction of Object.values(routeDirections || {})) {
      const stopIds = Array.isArray(direction?.pattern)
        ? direction.pattern
        : [];

      for (const stopId of stopIds) addStopRoute(index, stopId, routeId);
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

function unionSets(sets) {
  const result = new Set();
  for (const set of sets) {
    for (const value of set || []) result.add(value);
  }
  return result;
}

function normalizeExternalRouteId(value) {
  let normalized = String(value ?? '').trim().toUpperCase();
  if (!normalized) return '';

  // Some consumers namespace IDs as "sofia:TB8". The source GTFS route_id
  // is the final segment; do not strip prefixes from ordinary unqualified IDs.
  if (normalized.includes(':')) normalized = normalized.split(':').pop().trim();
  return normalized;
}

function resolveRouteSelectorIds(rawRouteId) {
  const normalizedId = normalizeExternalRouteId(rawRouteId);
  if (!normalizedId) return new Set();

  const exact = routeIdLookup.get(normalizedId);
  if (exact?.size) return new Set(exact);

  const normalizedRef = normalizeRouteRef(normalizedId).toUpperCase();
  const byShortName = routeShortNameLookup.get(normalizedId)
    || routeShortNameLookup.get(normalizedRef);
  const byDisplayNumber = routeDisplayNumberLookup.get(normalizedRef)
    || routeDisplayNumberLookup.get(normalizedId);

  // When the alert's route_id is actually a public line reference rather than
  // the static GTFS route_id, resolve it through the route_short_name and the
  // number GTSofia displays. Preserve ambiguity here; the route_type selector
  // below can narrow duplicate public line numbers by transport mode.
  return unionSets([byShortName, byDisplayNumber]);
}

function getRoutesForAlertRouteType(routeType) {
  const numericType = Number(routeType);
  if (!Number.isInteger(numericType)) return new Set();

  const exactMatches = routesData.filter(route => Number(route.route_type) === numericType);
  const fallbackType = ALERT_ROUTE_TYPE_FALLBACKS[numericType];
  const matchingRoutes = exactMatches.length
    ? exactMatches
    : (fallbackType === undefined
      ? []
      : routesData.filter(route => Number(route.route_type) === fallbackType));
  const matchingIds = new Set(matchingRoutes.map(route => String(route.route_id)));

  // GTSofia deliberately displays some route_type=11 services (e.g. line
  // references 60, 73, 84, 184) as replacement buses. A bus-wide alert
  // (route_type=3) must therefore include routes whose normalized UI type
  // is "bus", even though their original static GTFS route_type is 11.
  if (numericType === 3) {
    for (const route of routesData) {
      if (getRouteMetadata(route)?.type === 'bus') matchingIds.add(String(route.route_id));
    }
  }

  return matchingIds;
}

function narrowOnlyWhenPossible(candidates, constraintMatches) {
  if (!candidates || !candidates.size || !constraintMatches?.size) return candidates;
  const narrowed = intersectSets(candidates, constraintMatches);
  return narrowed.size ? narrowed : candidates;
}

function getSelectorRouteIds(selector) {
  const routeConstraintValues = [
    selector.routeId,
    selector.trip?.routeId,
    routeByTripId.get(String(selector.trip?.tripId || ''))
  ].map(normalizeExternalRouteId).filter(Boolean);

  const resolvedRouteConstraints = routeConstraintValues
    .map(resolveRouteSelectorIds)
    .filter(matches => matches.size);

  let candidates = null;
  const hasExplicitRouteSelector = routeConstraintValues.length > 0;
  const hasResolvedRouteSelector = resolvedRouteConstraints.length > 0;

  if (hasResolvedRouteSelector) {
    // route_id / trip.route_id are the most precise selectors. Intersect
    // multiple resolved IDs when they agree; if the provider publishes
    // conflicting aliases, retain the most specific known route set rather
    // than dropping a valid line entirely.
    candidates = resolvedRouteConstraints[0];
    for (const constraint of resolvedRouteConstraints.slice(1)) {
      const narrowed = intersectSets(candidates, constraint);
      if (narrowed.size) candidates = narrowed;
    }
  }

  if (selector.routeType !== null && selector.routeType !== undefined) {
    const matchingRouteIds = getRoutesForAlertRouteType(selector.routeType);
    if (candidates !== null) {
      // A route-specific ID can be more reliable than an inconsistent type
      // field, particularly when CGM's bus replacement lines are normalized
      // from static trolleybus routes in GTSofia. Narrow only if the type is
      // compatible with at least one resolved route; never erase a known line
      // solely because the type field reflects the source rather than the UI.
      candidates = narrowOnlyWhenPossible(candidates, matchingRouteIds);
    } else {
      candidates = matchingRouteIds;
    }
  }

  const stopId = normalizeExternalStopId(selector.stopId);
  if (stopId) {
    const stopMatches = stopRoutes.get(stopId) || new Set();
    if (candidates !== null) {
      if (hasResolvedRouteSelector) {
        // A known route selector is authoritative. If the stop cross-reference
        // is missing, do not erase that route.
        candidates = narrowOnlyWhenPossible(candidates, stopMatches);
      } else if (stopRoutesComplete) {
        // With the full stop_times-derived index, route_type AND stop_id can
        // be applied exactly as required by the GTFS-Realtime specification.
        candidates = intersectSets(candidates, stopMatches);
      } else {
        // Until the daily GTFS generation has emitted the complete index,
        // directions.json can identify routes that are known to serve this
        // stop, but it does not contain every route in the network. Keep those
        // confirmed matches and also retain candidate routes with no curated
        // direction data, rather than silently dropping whole replacement or
        // trolleybus route records. The generated index switches this to an
        // exact intersection as soon as it is complete.
        const confirmedMatches = intersectSets(candidates, stopMatches);
        const routesWithoutCuratedDirections = new Set(
          [...candidates].filter(routeId => !routesWithCuratedDirections.has(routeId))
        );
        candidates = unionSets([confirmedMatches, routesWithoutCuratedDirections]);
      }
    } else {
      candidates = stopMatches;
    }
  }

  const agencyId = String(selector.agencyId || '').trim();
  if (agencyId) {
    const agencyMatches = new Set(
      routesData
        .filter(route => String(route.agency_id || '').trim() === agencyId)
        .map(route => String(route.route_id))
    );
    if (candidates !== null) {
      candidates = hasResolvedRouteSelector
        ? narrowOnlyWhenPossible(candidates, agencyMatches)
        : intersectSets(candidates, agencyMatches);
    } else {
      candidates = agencyMatches;
    }
  }

  // An unrecognized route_id alone must not accidentally turn into a network-
  // wide alert. Type, stop, or agency selectors may still resolve it when
  // supplied alongside that unknown identifier.
  if (hasExplicitRouteSelector && !resolvedRouteConstraints.length
      && selector.routeType == null && !stopId && !agencyId) {
    return new Set();
  }

  return candidates || new Set();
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
    alert.informedEntities.map(selector => normalizeExternalStopId(selector.stopId)).filter(Boolean)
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
  resolveRouteSelectorIds,
  getRoutesForAlertRouteType,
  normalizeExternalRouteId,
  normalizeExternalStopId,
  buildStopRouteIndex,
  stopRoutesComplete,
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
