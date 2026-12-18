'use strict';

const Desk = {
  clock(date, zone) {
    const options = zone === 'local' ? {} : { timeZone: zone };
    const time = date.toLocaleTimeString('en-GB', { ...options, hourCycle:'h23' });
    const day = date.toLocaleDateString('en-GB', {
      ...options, weekday:'short', day:'numeric', month:'short', year:'numeric'
    });
    const [h,m,s] = time.split(':').map(Number);
    return { time, day, hour:(h%12)*30 + m/2 + s/120, minute:m*6 + s/10, second:s*6 };
  }
};

if (typeof module !== 'undefined') module.exports = Desk;

// Reject the incomplete last bucket so every integer has the same odds.
Desk.draw = function(min, max, sample = () => crypto.getRandomValues(new Uint32Array(1))[0]) {
  if (![min,max].every(n => Number.isInteger(n) && Math.abs(n) <= 999999) || min > max)
    throw new RangeError('Enter whole numbers with Min ≤ Max.');
  const span = max - min + 1;
  const limit = Math.floor(2**32 / span) * span;
  let value;
  do { value = sample(); } while (value >= limit);
  return min + value % span;
};

Desk.timer = function(seconds) {
  let total = 0;
  let started = null;
  const duration = seconds * 1000;
  return {
    toggle(now) {
      if (started === null) {
        if (duration && total >= duration) total = 0;
        started = now;
      } else {
        total += now - started;
        started = null;
      }
    },
    read(now) {
      const elapsed = total + (started === null ? 0 : now - started);
      const done = duration > 0 && elapsed >= duration;
      if (done) { total = duration; started = null; }
      const shown = duration ? Math.max(0,Math.ceil((duration-elapsed)/1000)) : Math.floor(elapsed/1000);
      const time = [Math.floor(shown/60), shown%60].map(v=>String(v).padStart(2,'0')).join(':');
      const phase = done ? 'Time up' : started !== null ? 'Running' : total ? 'Paused' : 'Ready';
      return { time, phase, fraction:duration ? Math.min(elapsed/duration,1) : null };
    }
  };
};

Desk.command = function(example, timeout, priority) {
  const samples = { hello:'echo hello', wait:'sleep 4', fail:'exit 3', pipe:'echo hello | tr a-z A-Z' };
  if (!Object.hasOwn(samples,example)) throw new RangeError('Choose a job example.');
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647)
    throw new RangeError('Timeout must be a whole number from 1 to 2147483647.');
  if (!Number.isInteger(priority) || priority < 0 || priority > 9)
    throw new RangeError('Priority must be a whole number from 0 to 9.');
  return './client 127.0.0.1 5000 submit "' + samples[example] + '" ' + timeout + ' ' + priority;
};

// Mirror choose() in src/jobs.c. This simulation only advances on a button press.
Desk.queue = function() {
  let ms = 5200;
  let id = 4;
  // The report's second job was cancelled before the worker joined.
  const waiting = [
    { id:1, priority:0, since:0 },
    { id:3, priority:1, since:ms },
    { id:4, priority:9, since:ms }
  ];
  const trace = [];
  function ranked() {
    return waiting.map(job => {
      const seconds = Math.floor((ms - job.since)/1000);
      const score = Math.min(9, job.priority + Math.floor(seconds/5));
      return { ...job, seconds, score };
    }).sort((a,b)=>b.score-a.score || a.id-b.id);
  }
  return {
    view:() => ({ ms, jobs:ranked(), trace:trace.slice() }),
    add(priority) {
      if (!Number.isInteger(priority) || priority < 0 || priority > 9) throw new RangeError();
      waiting.push({ id:++id, priority, since:ms });
    },
    advance() { ms += 5000; },
    dispatch() {
      const next = ranked()[0];
      if (!next) return;
      waiting.splice(waiting.findIndex(job=>job.id===next.id),1);
      trace.push('T02-' + next.id);
      return next.id;
    }
  };
};
