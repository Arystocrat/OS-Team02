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

test('draw includes negative and positive endpoints and excludes biased samples', () => {
  const samples = [2**32-1,0,5];
  assert.equal(desk.draw(-2,3,()=>samples.shift()),-2);
  assert.equal(desk.draw(-2,3,()=>samples.shift()),3);
  assert.equal(desk.draw(42,42,()=>123),42);
  for (const bounds of [[2,1],[3.5,4],[NaN,2],[-1e6,0]])
    assert.throws(()=>desk.draw(...bounds),RangeError);
});
