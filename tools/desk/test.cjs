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

test('countdown preserves fractions on pause and stops after background time', () => {
  const t = desk.timer(120);
  assert.equal(t.read(0).time,'02:00');
  t.toggle(0); t.toggle(1350);
  assert.equal(t.read(8000).phase,'Paused');
  t.toggle(9000);
  assert.equal(t.read(9650).time,'01:58');
  assert.deepEqual(t.read(200000),{ time:'00:00', phase:'Time up', fraction:1 });
  t.toggle(201000);
  assert.equal(t.read(201000).time,'02:00');
});

test('stopwatch counts upwards past an hour', () => {
  const t = desk.timer(0);
  t.toggle(100);
  assert.deepEqual(t.read(3661100),{ time:'61:01', phase:'Running', fraction:null });
});

test('job previews quote shell pipelines and enforce the C client limits', () => {
  assert.equal(desk.command('pipe',10,7),'./client 127.0.0.1 5000 submit "echo hello | tr a-z A-Z" 10 7');
  for (const args of [['wait',0,1],['hello',10,10],['fail',2147483648,0],['other',1,0]])
    assert.throws(()=>desk.command(...args),RangeError);
});

test('dispatch reproduces the report trace, including the tie after aging', () => {
  const q = desk.queue();
  assert.deepEqual(q.view().jobs.map(j=>j.score),[9,1,1]);
  assert.deepEqual([q.dispatch(),q.dispatch(),q.dispatch()],[4,1,3]);
  assert.equal(q.dispatch(),undefined);
  assert.deepEqual(q.view().trace,['T02-4','T02-1','T02-3']);
});
test('priority caps at nine and an old job beats a new maximum', () => {
  const q = desk.queue();
  for (let i=0;i<10;i++) q.advance();
  q.add(9);
  assert.deepEqual(q.view().jobs.map(j=>j.score),[9,9,9,9]);
  assert.equal(q.dispatch(),1);
  assert.throws(()=>q.add(-1),RangeError);
});
