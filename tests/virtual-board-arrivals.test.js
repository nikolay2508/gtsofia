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
  arrivalTimesHtml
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

const distantRealtimeMarkup = arrivalTimesHtml([
  { timestamp: now + 95 * 60, scheduled: false },
  { timestamp: now + 125 * 60, scheduled: false },
  { timestamp: now + 155 * 60, scheduled: false }
]);
assert.match(distantRealtimeMarkup, /vb-arrival-minutes/, 'the first RT arrival should be shown even when it is more than 90 minutes away');
assert.equal((distantRealtimeMarkup.match(/class="vb-next-time"/g) || []).length, 2, 'all subsequent RT arrivals should remain visible regardless of how far away they are');
assert.doesNotMatch(distantRealtimeMarkup, />-<\//, 'distant RT arrivals should not be replaced with dashes');
assert.match(distantRealtimeMarkup, /data-arrival-timestamp/, 'distant RT arrivals should retain their timestamps and countdown behavior');

const twoDistantRealtimeMarkup = arrivalTimesHtml([
  { timestamp: now + 95 * 60, scheduled: false },
  { timestamp: now + 125 * 60, scheduled: false }
]);
assert.match(twoDistantRealtimeMarkup, /vb-arrival-minutes/, 'a single secondary RT arrival should not suppress the first arrival');
assert.equal((twoDistantRealtimeMarkup.match(/class="vb-next-time"/g) || []).length, 1, 'the second RT arrival should remain visible when it is more than 90 minutes away');

const oneDistantRealtimeMarkup = arrivalTimesHtml([
  { timestamp: now + 95 * 60, scheduled: false }
]);
assert.match(oneDistantRealtimeMarkup, /vb-arrival-minutes/, 'a lone RT arrival should be shown normally even when it is more than 90 minutes away');
assert.doesNotMatch(oneDistantRealtimeMarkup, /vb-next-times/, 'a lone RT arrival should not render secondary arrival slots');

const distantMetroMarkup = arrivalTimesHtml([
  { timestamp: now + 120 * 60, scheduled: true },
  { timestamp: now + 150 * 60, scheduled: true }
]);
assert.match(distantMetroMarkup, /vb-arrival-calendar/, 'metro timetable arrivals should remain visible beyond 90 minutes');
assert.match(distantMetroMarkup, /vb-next-times/, 'subsequent metro timetable arrivals should remain visible beyond 90 minutes');

// The browser only renders the source flag from the API: realtime arrivals
// use the live dot and metro timetable arrivals use the calendar icon.
assert.equal(typeof context.__gtsofiaVirtualBoardTestInternals.prepareBoardDataForDisplay, 'undefined');
assert.equal(typeof context.__gtsofiaVirtualBoardTestInternals.resetRealtimeDirectionMemory, 'undefined');

console.log('virtual-board-arrivals: countdown and source presentation tests passed');
