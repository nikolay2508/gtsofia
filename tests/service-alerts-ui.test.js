const assert = require('node:assert/strict');

// The module registers browser event handlers at load time. These minimal
// browser stubs let the pure formatting helpers be verified in Node.js.
global.window = global;
global.document = {
  addEventListener() {},
  getElementById() { return null; },
  querySelectorAll() { return []; },
  body: { classList: { contains() { return false; } } }
};

require('../assets/js/service-alerts');
const alerts = global.GTSofiaServiceAlerts;

assert.equal(
  alerts.sanitizeText('<p>Промяна&nbsp;на <span>маршрута</span></p><p>Виж&nbsp;подробности.</p>'),
  'Промяна на маршрута\nВиж подробности.'
);
assert.equal(
  alerts.sanitizeText('&lt;p&gt;Обходен&nbsp;маршрут&lt;/p&gt;'),
  'Обходен маршрут'
);
assert.equal(
  alerts.sanitizeText('<p>Текст</p><script>alert(1)</script><style>.x{}</style>'),
  'Текст'
);

const date = alerts.formatDate(Date.UTC(2026, 0, 1) / 1000);
assert.match(date, /^\d{2}\.\d{2}\.\d{4}( г\.)?$/);
assert.doesNotMatch(date, /:/, 'alert periods must show dates without times');

const grouped = alerts.groupRoutesByTransport([
  { id: 'B1', number: '84', type: 'bus', icon: 'assets/icons/bus.svg' },
  { id: 'B2', number: '184', type: 'bus', icon: 'assets/icons/night-bus.svg' },
  { id: 'T1', number: '5', type: 'tram', icon: 'assets/icons/tram.svg' }
]);
assert.equal(grouped.length, 2, 'each transport type should produce one icon group');
assert.deepEqual(grouped.map(group => group.type), ['bus', 'tram']);
assert.deepEqual(grouped[0].lines.map(line => line.number), ['84', '184']);

console.log('service-alerts-ui: text cleanup, date-only formatting and transport grouping passed');
