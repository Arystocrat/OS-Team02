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

test('journal preserves terminal jobs and requeues only unfinished work', () => {
  const result = desk.replay([
    'SUBMIT T02-1 10 0 echo a','STATE T02-1 RUNNING','STATE T02-1 DONE 3',
    'STATE T02-1 RUNNING','SUBMIT T02-2 20 0 sleep 4','STATE T02-2 RUNNING',
    'STATE T02-2 RUNNING','SUBMIT T02-3 10 0 echo c','STATE T02-2 KILLED TIME'
  ].join('\n'));
  assert.equal(result.partial,true);
  assert.equal(result.skipped,1);
  assert.deepEqual(result.jobs.map(j=>[j.restart,j.runs]),[['DONE 3',1],['QUEUED',2],['QUEUED',0]]);
});
test('unknown records and invalid signal numbers cannot finish a job', () => {
  const log = 'unknown\nSUBMIT T02-1 1 0 echo a\nSTATE T02-1 KILLED SIGNAL 99\n';
  assert.equal(desk.replay(log).skipped,2);
  assert.equal(desk.replay(log).jobs[0].state,'QUEUED');
  assert.deepEqual(desk.replay('').jobs,[]);
});

test('practice decks cover all six components without duplicates', () => {
  const full = desk.deck('',()=>0);
  const roles = new Set(full.map(c=>c[0]));
  assert.equal(roles.size,6);
  assert.equal(new Set(full.map(c=>c[1])).size,12);
  for (const role of roles) {
    const cards = desk.deck(role,()=>0);
    assert.equal(cards.length,2);
    assert.ok(cards.every(c=>c[0]===role && c[2]));
  }
});

test('portable HTML embeds the scripts and stylesheet without network dependencies', () => {
  const html = require('./pack.cjs')();
  assert.doesNotMatch(html,/<(?:link|script|img)\b[^>]*(?:href|src)=/i);
  assert.match(html,/<style>[\s\S]*--mint/);
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m=>m[1]);
  assert.equal(scripts.length,2);
  const vm = require('node:vm');
  for (const source of scripts) new vm.Script(source);
});

test('worker distinguishes nonzero exit from signals and stored kill reasons', () => {
  assert.equal(desk.exitReport('exit',137)[0],'DONE 137');
  assert.equal(desk.exitReport('signal',9)[0],'KILLED SIGNAL 9');
  assert.equal(desk.exitReport('timeout')[0],'KILLED TIMEOUT');
  assert.equal(desk.exitReport('shutdown')[0],'KILLED SIGNAL 9');
  assert.equal(desk.exitReport('cancel')[0],'CANCELLED');
  for (const args of [['exit',-1],['exit',256],['signal',0],['signal',65],['exit',1.1]])
    assert.throws(()=>desk.exitReport(...args),RangeError);
});

test('wire view measures UTF-8, NUL and LF in bytes and handles empty output', () => {
  const wire = desk.wire('A\0🙂\n');
  assert.equal(wire.result,'RESULT T02-1 4100f09f99820a DONE 0');
  assert.equal(wire.header,'DATA 7');
  assert.equal(desk.wire('').result,'RESULT T02-1 - DONE 0');
  assert.equal(desk.wire('').header,'DATA 0');
});
test('wire view truncates by byte count even inside a multibyte character', () => {
  const wire = desk.wire('a'.repeat(65535)+'é');
  assert.equal(wire.bytes,65537);
  assert.equal(wire.kept,65536);
  assert.equal(wire.short,true);
  assert.equal(wire.header,'DATA 65536');
});

test('a worker runs three sleeps in sequence and scales to four slots', () => {
  assert.equal(desk.schedule('3 3 3',1).duration,9);
  const burst = desk.schedule('2 2 2 2 2 2 2 2',4);
  assert.equal(burst.duration,4);
  assert.equal(burst.busy,1);
  assert.deepEqual(burst.jobs[4],{id:5,slot:1,start:2,finish:4});
});
test('a shorter job releases its slot first and an empty slot stays idle', () => {
  const plan = desk.schedule('5, 1, 2',2);
  assert.equal(plan.duration,5);
  assert.equal(plan.busy,0.8);
  assert.deepEqual(plan.jobs[2],{id:3,slot:2,start:1,finish:3});
  assert.equal(desk.schedule('2',4).busy,0.25);
  for (const s of ['', '2.5', '0', '1 61', '1 '.repeat(13)])
    assert.throws(()=>desk.schedule(s,2),RangeError);
});

test('journal search reaches earlier jobs and distinguishes exact IDs and repeated runs', () => {
  const jobs = Array.from({length:620},(_,i)=>({
    id:'T02-'+(i+1), state:i ? 'DONE 0' : 'KILLED TIMEOUT', runs:i ? 1 : 2
  }));
  assert.deepEqual(desk.searchJobs(jobs,'  t02-1 ','all'),[jobs[0]]);
  assert.deepEqual(desk.searchJobs(jobs,'1','KILLED'),[jobs[0]]);
  assert.deepEqual(desk.searchJobs(jobs,'','repeated'),[jobs[0]]);
  assert.deepEqual(desk.searchJobs(jobs,'1','DONE'),[]);
  assert.equal(desk.searchJobs(jobs,'','DONE').length,619);
});

test('saved practice cards survive shuffles and ignore stale, duplicate or broken data', () => {
  const [a,b] = desk.deck('',()=>0);
  const saved = desk.restoreCards(JSON.stringify([a[1],b[1],a[1],'retired']));
  assert.deepEqual([...saved],[a[1],b[1]]);
  for (const bad of ['{', 'null','{}','42','["unknown"]'])
    assert.equal(desk.restoreCards(bad).size,0);
});

test('desk navigation reaches every panel and provides no empty views', () => {
  const html = require('./pack.cjs')();
  const views = Array.from(html.matchAll(/<a href="#([a-z]+)">/g),m=>m[1]);
  assert.equal(views[0],'all');
  const groups = Array.from(html.matchAll(/<section[^>]*data-view="([^"]+)"/g), m=>m[1].split(' '));
  assert.equal(groups.length,html.match(/<section\b/g).length);
  assert.deepEqual(new Set(groups.flat()),new Set(views.slice(1)));
});
