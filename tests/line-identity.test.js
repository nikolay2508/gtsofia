const assert = require('node:assert/strict');

global.window = global;
global.document = {
  body: {
    classList: {
      contains() { return false; }
    }
  }
};

require('../assets/js/line-identity');
const renderer = global.GTSofiaLineIdentity;

const line = {
  id: 'A274',
  number: '806',
  type: 'bus',
  subtype: '',
  icon: 'assets/icons/bus.svg',
  color: '#BE1E2D',
  textColor: '#FFFFFF'
};

const identity = renderer.lineIdentityHtml(line);
assert.match(identity, /schedule-line-icon/);
assert.match(identity, /assets\/icons\/bus\.svg/);
assert.match(renderer.lineIconHtml(line), /assets\/icons\/bus\.svg/);
assert.match(identity, /schedule-line-pill/);
assert.match(identity, />\s*806\s*</);
assert.match(identity, /data-route-id="A274"/);

const metro = renderer.lineIdentityHtml({
  ...line,
  id: 'M1',
  number: '1',
  type: 'metro',
  icon: 'assets/icons/metro.svg'
});
assert.match(metro, /schedule-line-pill metro/);

const xss = renderer.linePillHtml({ ...line, number: '<img src=x>' });
assert.match(xss, /&lt;img src=x&gt;/);
assert.doesNotMatch(xss, /<img src=x>/);

console.log('line-identity: shared icon + pill rendering tests passed');
