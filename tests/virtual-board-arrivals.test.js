const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const sourcePath = path.join(__dirname, '..', 'assets', 'js', 'virtual-boards.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const localValues = new Map();
const context = {
  console,
  Math,
  Intl,
  URLSearchParams,
  localStorage: {
    getItem(key) { return localValues.get(key) ?? null; },
    setItem(key, value) { localValues.set(key, String(value)); }
  },
  document: { addEventListener() {} },
  window: {},
  Date
};
context.globalThis = context;

vm.runInNewContext(source, context, { filename: sourcePath });
const {
  formatArrivalCountdown,
  countdownHtml,
  prepareBoardDataForDisplay,
  resetRealtimeDirectionMemory
} = context.__gtsofiaVirtualBoardTestInternals;

const now = 1_000;
const cases = [
  [60, '1 мин.', 'exactly 60 seconds remaining'],
  [60.001, '1 мин.', 'a little over one minute remaining'],
  [59.999, '1 мин.', 'just under one minute remaining'],
  [59.9, '1 мин.', '59.9 seconds remaining'],
  [29.9, '0 мин.', 'less than 30 seconds remaining'],
  [30, '1 мин.', 'exactly 30 seconds remaining'],
  [0, '0 мин.', 'at the arrival timestamp'],
  [119, '2 мин.', '1 minute 59 seconds remaining'],
  [120, '2 мин.', 'exactly two minutes remaining'],
  [89.9, '1 мин.', '1 minute 29.9 seconds remaining'],
  [90, '2 мин.', '1 minute 30 seconds remaining'],
  [-30, '0 мин.', 'an arrival that has already passed'],
  [149.9, '2 мин.', '2 minutes 29.9 seconds remaining'],
  [150, '3 мин.', '2 minutes 30 seconds remaining'],
  [179, '3 мин.', '2 minutes 59 seconds remaining'],
  [541, '9 мин.', '9 minutes 1 second remaining'],
  [569, '9 мин.', '9 minutes 29 seconds remaining'],
  [570, '10 мин.', '9 minutes 30 seconds remaining']
];

for (const [offset, expected, label] of cases) {
  assert.equal(
    formatArrivalCountdown(now + offset, now),
    expected,
    `${label} should round to ${expected}`
  );
}

assert.equal(formatArrivalCountdown('not-a-timestamp', now), '', 'invalid timestamps should render as an empty label');

const scheduledMarkup = countdownHtml({ timestamp: 1_600, scheduled: true }, false);
assert.match(scheduledMarkup, /vb-arrival-calendar/, 'the first scheduled arrival should show the calendar icon');
assert.doesNotMatch(scheduledMarkup, /vb-arrival-live/, 'scheduled arrivals should not show the live indicator');

const realtimeMarkup = countdownHtml({ timestamp: 1_600, scheduled: false }, true);
assert.match(realtimeMarkup, /vb-arrival-live/, 'the first realtime arrival should show the live indicator');
assert.doesNotMatch(realtimeMarkup, /vb-arrival-calendar/, 'realtime arrivals should not show the calendar icon');

const secondaryRealtimeMarkup = countdownHtml({ timestamp: 1_600, scheduled: false }, false);
assert.doesNotMatch(secondaryRealtimeMarkup, /vb-arrival-live|vb-arrival-calendar/, 'subsequent times should have no source indicator');

// Realtime coverage must remain sticky for the selected stop. When ЦГМ drops
// an already-arrived course from its next response, its earlier timetable time
// must not come back as a static fallback for the same route direction.
const firstRealtimeResponse = prepareBoardDataForDisplay({
  status: 'ok',
  realtime_directions: [{ route_id: 'BUS11', direction_key: 'D1' }],
  routes: [{
    route_id: 'BUS11',
    direction_key: 'D1',
    realtime: true,
    times: [{ timestamp: 1_100, scheduled: false, source: 'realtime' }]
  }]
}, '0100');
assert.equal(firstRealtimeResponse.routes.length, 1, 'the first RT response should remain visible');

const responseAfterTheEarlyCoursePassed = prepareBoardDataForDisplay({
  status: 'ok',
  realtime_directions: [],
  routes: [
    {
      route_id: 'BUS11',
      direction_key: 'D1',
      scheduled: true,
      times: [{ timestamp: 1_200, scheduled: true, source: 'static', direction_keys: ['D1'] }]
    },
    {
      route_id: 'BUS11',
      direction_key: 'D2',
      scheduled: true,
      times: [{ timestamp: 1_260, scheduled: true, source: 'static', direction_keys: ['D2'] }]
    }
  ]
}, '0100');
assert.equal(responseAfterTheEarlyCoursePassed.routes.length, 1, 'the stale D1 fallback should be removed while D2 remains');
assert.equal(responseAfterTheEarlyCoursePassed.routes[0].direction_key, 'D2', 'an unrelated direction must retain timetable fallback');

const nextRealtimeCourse = prepareBoardDataForDisplay({
  status: 'ok',
  realtime_directions: [{ route_id: 'BUS11', direction_key: 'D1' }],
  routes: [{
    route_id: 'BUS11',
    direction_key: 'D1',
    realtime: true,
    times: [{ timestamp: 1_500, scheduled: false, source: 'realtime' }]
  }]
}, '0100');
assert.equal(nextRealtimeCourse.routes[0].times[0].source, 'realtime', 'the next course should appear as soon as its RT estimate becomes available');

// A merged visible row can contain a static timestamp originating in more
// than one GTFS direction. Only the already-covered direction is removed.
const mergedDirectionResponse = prepareBoardDataForDisplay({
  status: 'ok',
  realtime_directions: [],
  routes: [{
    route_id: 'BUS11',
    direction_key: 'D1',
    scheduled: true,
    times: [{ timestamp: 1_320, scheduled: true, source: 'static', direction_keys: ['D1', 'D2'] }]
  }]
}, '0100');
assert.deepEqual(
  Array.from(mergedDirectionResponse.routes[0].times[0].direction_keys),
  ['D2'],
  'a shared static time should remain only for the direction not covered by RT'
);

// The memory survives a page refresh and a new tab through localStorage, but
// it is scoped to both the selected stop and the Sofia service date.
resetRealtimeDirectionMemory('0100');
const afterReload = prepareBoardDataForDisplay({
  status: 'ok',
  realtime_directions: [],
  routes: [{
    route_id: 'BUS11',
    direction_key: 'D1',
    scheduled: true,
    times: [{ timestamp: 1_380, scheduled: true, source: 'static', direction_keys: ['D1'] }]
  }]
}, '0100');
assert.equal(afterReload.routes.length, 0, 'previously observed RT coverage should remain after reloading the tab');

const anotherStop = prepareBoardDataForDisplay({
  status: 'ok',
  realtime_directions: [],
  routes: [{
    route_id: 'BUS11',
    direction_key: 'D1',
    scheduled: true,
    times: [{ timestamp: 1_440, scheduled: true, source: 'static', direction_keys: ['D1'] }]
  }]
}, '0101');
assert.equal(anotherStop.routes.length, 1, 'RT coverage from one stop must not suppress fallback at another stop');

console.log('virtual-board-arrivals: presentation tests passed');
