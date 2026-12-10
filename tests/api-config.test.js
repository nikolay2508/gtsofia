const assert = require('node:assert/strict');

global.window = global;
require('../assets/js/api-config');

assert.equal(global.GTSofiaApi.getUrl('api/service-alerts'), 'api/service-alerts');
assert.equal(global.GTSofiaApi.getUrl('/api/virtual-board?stop_code=123'), 'api/virtual-board?stop_code=123');

console.log('api-config: relative API URL resolution tests passed');
