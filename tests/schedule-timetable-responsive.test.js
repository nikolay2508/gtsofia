const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, '../assets/js/schedules.js'),
  'utf8'
);

const timetableContainer = {
  innerHTML: '',
  querySelectorAll() {
    return [];
  }
};

const document = {
  addEventListener() {
    // The test invokes renderTimetable directly without booting the page.
  },
  getElementById(id) {
    if (id === 'timetableSection') {
      return { hidden: true };
    }

    if (id === 'timetableContainer') {
      return timetableContainer;
    }

    throw new Error(`Unexpected element requested: ${id}`);
  }
};

const context = vm.createContext({
  document,
  console,
  Date,
  Intl
});

vm.runInContext(source, context, {
  filename: 'assets/js/schedules.js'
});

vm.runInContext(`
  selectedStopIndex = 0;
  renderTimetable([
    { times: ['01:05'] },
    { times: ['01:15'] },
    { times: ['02:00'] }
  ]);
`, context);

const html = timetableContainer.innerHTML;
const css = fs.readFileSync(
  path.join(__dirname, '../assets/css/style.css'),
  'utf8'
);

assert.match(
  html,
  /schedule-timetable-desktop/,
  'The existing horizontal desktop timetable should remain available.'
);
assert.match(
  html,
  /schedule-timetable-mobile/,
  'A separate mobile timetable should be rendered.'
);

const mobileTable = html.split('schedule-timetable-mobile')[1];
const mobileRows = mobileTable.match(/<tr>/g) || [];
assert.equal(
  mobileRows.length,
  24,
  'The mobile timetable should contain exactly 24 hour rows and no extra header row.'
);
assert.doesNotMatch(
  mobileTable,
  /<thead|Час|Минути/,
  'The mobile timetable should not add labels that are absent from the desktop timetable.'
);
assert.doesNotMatch(
  mobileTable,
  /schedule-mobile-minute-list|schedule-mobile-no-minutes/,
  'The mobile timetable should reuse the desktop timetable classes.'
);
assert.match(
  css,
  /\.schedule-timetable-mobile \.schedule-minute-list\s*\{[^}]*flex-direction:\s*row;/s,
  'The shared desktop minute list should be arranged horizontally on mobile.'
);
assert.match(
  css,
  /\.schedule-timetable-mobile \.schedule-minute\s*\{[^}]*width:\s*auto;/s,
  'Mobile minute buttons should use their natural width rather than boxed full-width cells.'
);
assert.match(
  css,
  /\.schedule-timetable-mobile \.schedule-minute-list\s*\{[^}]*flex-wrap:\s*nowrap;/s,
  'Minutes for each hour should stay on a single horizontal row on mobile.'
);
assert.match(
  css,
  /\.schedule-timetable-mobile \.schedule-minute-list\s*\{[^}]*overflow-x:\s*auto;/s,
  'The mobile minute row should scroll horizontally when it exceeds the available width.'
);
assert.match(
  css,
  /\.schedule-timetable-mobile\s*\{[^}]*table-layout:\s*fixed;/s,
  'The mobile timetable should keep the minute column constrained to the viewport.'
);

assert.match(
  mobileTable,
  /<th scope="row">01<\/th>[\s\S]*?<div class="schedule-minute-list">[\s\S]*?>\s*05\s*<\/button>[\s\S]*?>\s*15\s*<\/button>/,
  'Minutes for the same hour should appear beside that hour using the shared desktop minute-list class.'
);
assert.match(
  mobileTable,
  /<th scope="row">02<\/th>[\s\S]*?>\s*00\s*<\/button>/,
  'The next hour should have its own vertical row.'
);
assert.match(
  mobileTable,
  /<th scope="row">00<\/th>/,
  'The last row should represent midnight.'
);

console.log('Responsive schedule timetable tests passed.');
