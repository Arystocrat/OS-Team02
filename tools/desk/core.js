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

Desk.restoreCards = function(raw) {
  let saved;
  try { saved = JSON.parse(raw); }
  catch { return new Set(); }
  if (!Array.isArray(saved)) return new Set();
  const known = new Set(Desk.questions.map(card=>card[1]));
  return new Set(saved.filter(question=>known.has(question)));
};

Desk.searchJobs = function(jobs, query, filter) {
  const term = query.trim().toUpperCase();
  const id = /^\d+$/.test(term) ? 'T02-'+term : term;
  return jobs.filter(job => {
    if (id && job.id !== id) return false;
    if (filter === 'repeated') return job.runs > 1;
    return filter === 'all' || job.state.split(' ')[0] === filter;
  });
};

Desk.schedule = function(input,k) {
  if (!Number.isInteger(k) || k < 1 || k > 4) throw new RangeError('Choose 1 to 4 slots.');
  const values = input.trim().split(/[\s,]+/);
  if (values.length > 12 || values.some(s=>!/^\d+$/.test(s) || +s < 1 || +s > 60))
    throw new RangeError('Enter 1 to 12 whole durations from 1 to 60 seconds, separated by spaces or commas.');
  const slots = Array(k).fill(0);
  const jobs = values.map((value,i)=>{
    const start = Math.min(...slots);
    const slot = slots.indexOf(start);
    slots[slot] = start + Number(value);
    return { id:i+1, slot:slot+1, start, finish:slots[slot] };
  });
  const serial = slots.reduce((a,b)=>a+b,0);
  const duration = Math.max(...slots);
  return { jobs, duration, serial, busy:serial/(k*duration) };
};

Desk.wire = function(text) {
  const bytes = new TextEncoder().encode(text);
  const captured = bytes.subarray(0,65536);
  const preview = captured.subarray(0,32);
  const hex = Array.from(preview, b=>b.toString(16).padStart(2,'0')).join('');
  const short = preview.length < captured.length;
  return {
    bytes:bytes.length, kept:captured.length, short,
    result:'RESULT T02-1 '+(hex || '-')+(short ? '…' : '')+' DONE 0',
    header:'DATA '+captured.length
  };
};

Desk.exitReport = function(event, number) {
  if (event === 'exit') {
    if (!Number.isInteger(number) || number < 0 || number > 255)
      throw new RangeError('Enter an exit code from 0 to 255.');
    return ['DONE '+number, 'WIFEXITED is true. WEXITSTATUS returns '+number+'. '+
      (number === 0 ? 'The shell reported success.' : 'The shell finished with a nonzero code.')];
  }
  if (event === 'signal') {
    if (!Number.isInteger(number) || number < 1 || number > 64)
      throw new RangeError('Enter a signal number from 1 to 64.');
    return ['KILLED SIGNAL '+number, 'If this signal terminated the shell, WIFSIGNALED is true and WTERMSIG returns '+number+'.'];
  }
  const reasons = {
    timeout:['KILLED TIMEOUT','The job reached its deadline.'],
    cancel:['CANCELLED','The server requested a stop for the running job.'],
    shutdown:['KILLED SIGNAL 9','The worker is shutting down and stops its active jobs.']
  };
  if (!Object.hasOwn(reasons,event)) throw new RangeError('Choose an event.');
  const [state,reason] = reasons[event];
  return [state, reason+' The worker saves the reason before it sends SIGKILL to the process group.'];
};

Desk.questions = [
  ['Protocol and Client',
    'What happens if the client disconnects halfway through a SUBMIT line?',
    'receive_lines() in src/protocol.c buffers partial lines per connection. Only LF triggers the handler. An EOF before LF drops the partial request, so it gets no job ID.'],
  ['Protocol and Client',
    'How can fetch return output containing a zero byte or no final newline?',
    'The server sends DATA and a byte count followed by that many raw bytes. In src/client.c, answer() reads until the counter reaches zero and uses fwrite() instead of string functions.'],
  ['Scheduler and Policy',
    'Job A has priority 0 and has waited 5.2 seconds. Job B just arrived at priority 1. Who wins?',
    'A wins. Both score 1. In choose() in src/jobs.c, a candidate replaces the current choice only for a strictly greater score. The table keeps submission order.'],
  ['Scheduler and Policy',
    'How long does it take a job at priority 0 to reach 9? Does that guarantee immediate dispatch?',
    'Nine five-second intervals give 45 seconds. It still needs a free slot, and older jobs tied at 9 go first. The scheduler does not interrupt running jobs.'],
  ['Worker and Limits',
    'Why does terminate() call kill() with a negative PID?',
    'run_job() gives the shell its own process group. The negative PID targets that group, including ordinary children such as sleep. Killing only the shell could leave them running.'],
  ['Worker and Limits',
    'Why keep reading after capturing 65,536 bytes?',
    'A full pipe blocks the writer. collect() in src/worker.c keeps draining the pipe and discards excess bytes so the command can finish.'],
  ['Durability and Recovery',
    'Which code ensures the client cannot receive an ID before the journal records it?',
    'submit() calls record() in src/jobs.c. It calls journal_append(), which writes and calls fsync(), before apply(). Only after submit() returns does the server queue its reply.'],
  ['Durability and Recovery',
    'What if a job appended a sale before the server died without recording DONE?',
    'Recovery requeues the running job, so the same sale could appear twice. A real ledger can check a unique transaction ID before inserting the sale.'],
  ['Operations and Report',
    'Which commands show that the demonstration uses the submitted build?',
    'Check git log -1 against the uploaded commit and git status --short for local edits on each machine. Run make clean and make from the repository root.'],
  ['Operations and Report',
    'How can you reproduce the dispatch trace from the report?',
    'Run make extra on an isolated Linux network. tests/extra.sh queues jobs before the worker joins, waits 5.2 seconds and checks the sent lines for T02-4, T02-1, T02-3.'],
  ['Testing and Load',
    'How do you check for file descriptor leaks?',
    'In tests/check.sh, compare the number of entries under /proc/PID/fd for both server and worker when idle before and after 100 jobs. A stable count is evidence for that workload.'],
  ['Testing and Load',
    'Why submit a job while another client stays silent?',
    'The silent socket tests whether an incomplete request blocks other connections. The second client should get an ID within two seconds. poll() and per-peer buffers let the server keep working.']
];

Desk.deck = function(topic, pick = Desk.draw) {
  const cards = Desk.questions.filter(([role])=>!topic || role === topic);
  if (!cards.length) throw new RangeError('Unknown component');
  for (let i=cards.length-1;i>0;i--) {
    const j = pick(0,i);
    [cards[i],cards[j]] = [cards[j],cards[i]];
  }
  return cards;
};

// Read the complete records only, like journal_open() after a torn write.
Desk.replay = function(text) {
  const rows = text.split('\n');
  const partial = rows.pop().length > 0;
  const jobs = new Map();
  let skipped = 0;
  let last = 0;
  for (const line of rows) {
    const submit = /^SUBMIT (T02-([1-9]\d*)) (\d+) ([0-9]) (.+)$/s.exec(line);
    if (submit && +submit[2] > last && +submit[2] < 2147483647 &&
        +submit[3] >= 1 && +submit[3] <= 2147483647 &&
        new TextEncoder().encode(submit[5]).length <= 4000) {
      last = +submit[2];
      jobs.set(submit[1], { id:submit[1], state:'QUEUED', runs:0 });
      continue;
    }
    const state = /^STATE (T02-\d+) (RUNNING|QUEUED|CANCELLED|DONE (\d+)|KILLED TIMEOUT|KILLED SIGNAL (\d+))$/.exec(line);
    const job = state && jobs.get(state[1]);
    if (!job || !['QUEUED','RUNNING'].includes(job.state) ||
        +state[3] > 255 || +state[4] > 64 || +state[4] === 0) {
      skipped++;
      continue;
    }
    job.state = state[2];
    if (job.state === 'RUNNING') job.runs++;
  }
  return {
    jobs:Array.from(jobs.values(), job => ({
      ...job, restart:job.state === 'RUNNING' ? 'QUEUED' : job.state
    })),
    skipped, partial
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
