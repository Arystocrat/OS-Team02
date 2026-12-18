const test = require('node:test');
const assert = require('node:assert/strict');
const desk = require('./core.js');

test('Tashkent clock rolls over midnight with matching hands', () => {
  const instant = new Date('2026-12-18T19:00:00Z');
  const tz = desk.clock(instant,'Asia/Tashkent');
  assert.equal(tz.time,'00:00:00');
  assert.match(tz.day,/19 Dec 2026/);
  assert.equal(tz.hour,0);
  assert.equal(desk.clock(instant,'UTC').hour,210);
});
