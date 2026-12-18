'use strict';

const byId = id => document.getElementById(id);
function preference(key, fallback) {
  try { return localStorage.getItem('desk.' + key) ?? fallback; }
  catch { return fallback; }
}
function remember(key, value) {
  try { localStorage.setItem('desk.' + key, value); }
  catch { /* Controls still work in private windows. */ }
}
function setTheme(light) {
  document.documentElement.classList.toggle('light',light);
  byId('theme').textContent = light ? 'Dark mode' : 'Light mode';
}
setTheme(preference('theme','dark') === 'light');
byId('theme').onclick = () => {
  const light = !document.documentElement.classList.contains('light');
  setTheme(light);
  remember('theme',light ? 'light' : 'dark');
};

const zone = byId('zone');
zone.value = preference('zone','local');
if (!zone.value) zone.value = 'local';
function updateClock() {
  const now = Desk.clock(new Date(),zone.value);
  byId('time').textContent = now.time;
  byId('day').textContent = now.day;
  for (const hand of ['hour','minute','second'])
    byId(hand).setAttribute('transform','rotate(' + now[hand] + ')');
}
zone.onchange = () => { remember('zone',zone.value); updateClock(); };
updateClock();
setInterval(updateClock,1000);

const recent = [];
byId('random').onsubmit = event => {
  event.preventDefault();
  const error = byId('range-error');
  try {
    const result = Desk.draw(byId('min').valueAsNumber, byId('max').valueAsNumber);
    error.textContent = '';
    byId('pick').textContent = result;
    recent.unshift(result);
    if (recent.length > 5) recent.pop();
    byId('history').textContent = recent.join(' · ');
  } catch (e) { error.textContent = e.message; }
};
function preset(min,max) {
  byId('min').value = min;
  byId('max').value = max;
  byId('random').requestSubmit();
}
byId('priority').onclick = () => preset(0,9);
byId('dice').onclick = () => preset(1,6);

const sessionLimit = byId('limit');
let session;
let sessionTick;
function renderSession() {
  const { time, phase, fraction } = session.read(performance.now());
  byId('elapsed').textContent = time;
  byId('progress').hidden = fraction === null;
  byId('progress').value = fraction ?? 0;
  const running = phase === 'Running';
  if (byId('phase').textContent !== phase) byId('phase').textContent = phase;
  byId('toggle').textContent = running ? 'Pause' : phase === 'Paused' ? 'Resume' : phase === 'Time up' ? 'Restart' : 'Start';
  sessionLimit.disabled = running;
  if (!running) clearInterval(sessionTick);
}
function resetSession() {
  session = Desk.timer(Number(sessionLimit.value));
  renderSession();
}
byId('toggle').onclick = () => {
  session.toggle(performance.now());
  clearInterval(sessionTick);
  sessionTick = setInterval(renderSession,200);
  renderSession();
};
byId('reset').onclick = sessionLimit.onchange = resetSession;
resetSession();

function buildCommand() {
  try {
    const timeout = byId('timeout').valueAsNumber;
    const example = byId('example').value;
    byId('command').textContent = Desk.command(example,timeout,byId('weight').valueAsNumber);
    byId('copy').disabled = false;
    byId('command-note').textContent = example === 'wait' && timeout < 4 ?
      'Expect KILLED TIMEOUT before sleep finishes.' : 'Preview only. Run in the project folder on the server machine.';
  } catch (error) {
    byId('command').textContent = '—';
    byId('copy').disabled = true;
    byId('command-note').textContent = error.message;
  }
}
for (const id of ['example','timeout','weight']) byId(id).oninput = buildCommand;
byId('copy').onclick = async () => {
  const command = byId('command');
  try {
    await navigator.clipboard.writeText(command.textContent);
    byId('command-note').textContent = 'Copied to clipboard.';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    byId('command-note').textContent = 'Command selected. Press Ctrl+C or ⌘C to copy.';
  }
};
buildCommand();

let simulation = Desk.queue();
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function renderQueue() {
  const { ms, jobs, trace } = simulation.view();
  byId('virtual').textContent = (ms/1000).toFixed(1) + ' s';
  byId('queue').replaceChildren(...jobs.map((job,index) => {
    const row = element('div',undefined,'job');
    const bar = element('div',undefined,'score');
    bar.setAttribute('aria-hidden','true');
    for (let i=0;i<9;i++)
      bar.append(element('i',undefined,i<job.priority ? 'base' : i<job.score ? 'bonus' : ''));
    row.append(element('strong','T02-' + job.id),bar,
      element('span',job.seconds+'s · '+job.priority+' → '+job.score),
      element('span',index===0 ? 'Next' : 'Wait'));
    return row;
  }));
  byId('dispatch').disabled = byId('advance').disabled = !jobs.length;
  byId('add-job').disabled = jobs.length >= 10;
  byId('trace').textContent = (jobs.length ? '' : 'Queue empty. ') +
    (trace.length ? 'Dispatched  ' + trace.join(' → ') : 'Report example · T02-2 was cancelled. Bars show base priority and waiting bonus.');
}
byId('advance').onclick = () => { simulation.advance(); renderQueue(); };
byId('dispatch').onclick = () => { simulation.dispatch(); renderQueue(); };
byId('add-job').onclick = () => { simulation.add(Desk.draw(0,9)); renderQueue(); };
byId('restore').onclick = () => { simulation = Desk.queue(); renderQueue(); };
renderQueue();

let journal;
const findId = byId('find-id');
const findState = byId('find-state');
function showJournal(name,text) {
  journal = { name, ...Desk.replay(text) };
  clearFilters();
}
function clearFilters() {
  findId.value = '';
  findState.value = 'all';
  renderJournal();
}
findId.oninput = findState.onchange = renderJournal;
byId('clear-filters').onclick = clearFilters;
function renderJournal() {
  const result = journal;
  const found = Desk.searchJobs(result.jobs,findId.value,findState.value);
  const summary = [result.name,found.length+' of '+result.jobs.length+' jobs',result.skipped+' skipped records'];
  if (result.partial) summary.push('Incomplete last line ignored');
  if (found.length > 500) summary.push('Showing last 500 matches');
  if (!found.length) summary.push(result.jobs.length ? 'No matching jobs' : 'Empty journal');
  byId('log-summary').textContent = summary.join(' · ');
  byId('entries').replaceChildren(...found.slice(-500).map(job => {
    const row = element('tr');
    row.append(element('td',job.id),element('td',job.state),
      element('td',job.restart,job.restart!==job.state ? 'requeued' : ''),
      element('td',job.runs));
    return row;
  }));
}
const logFile = byId('logfile');
byId('open').onclick = () => logFile.click();
logFile.onchange = async () => {
  const file = logFile.files[0];
  if (!file) return;
  logFile.value = '';
  byId('sample').disabled = byId('open').disabled = true;
  byId('log-error').textContent = '';
  try {
    if (file.size > 4*1024*1024) throw new Error('Select a log up to 4 MiB.');
    showJournal(file.name,await file.text());
  } catch (error) {
    byId('log-error').textContent = error.message;
  } finally {
    byId('sample').disabled = byId('open').disabled = false;
  }
};
byId('sample').onclick = () => {
  byId('log-error').textContent = '';
  showJournal('Example',[
    'SUBMIT T02-1 10 0 echo a','STATE T02-1 RUNNING','STATE T02-1 DONE 0',
    'SUBMIT T02-2 20 0 sleep 4','STATE T02-2 RUNNING','SUBMIT T02-3 10 0 echo c',''
  ].join('\n'));
};
byId('sample').click();

const topic = byId('topic');
for (const role of new Set(Desk.questions.map(card=>card[0])))
  topic.add(new Option(role,role));
let deck, cardIndex;
const review = byId('review');
const bookmark = byId('bookmark');
const savedCards = Desk.restoreCards(preference('cards','[]'));
let reviewing = false;
function updateBookmark() {
  const saved = savedCards.has(deck[cardIndex][1]);
  bookmark.textContent = saved ? 'Remove from review' : 'Save for review';
  bookmark.setAttribute('aria-pressed',String(saved));
  review.textContent = (reviewing ? 'All questions' : 'Review list')+' ('+savedCards.size+' saved)';
  review.setAttribute('aria-pressed',String(reviewing));
  review.disabled = !savedCards.size;
  topic.disabled = reviewing;
}
function showCard() {
  const [role, question, answer] = deck[cardIndex];
  byId('category').textContent = role;
  byId('question').textContent = question;
  byId('answer').textContent = answer;
  byId('answer').hidden = true;
  byId('reveal').textContent = 'Show answer';
  byId('reveal').setAttribute('aria-expanded','false');
  byId('counter').textContent = (cardIndex+1)+' / '+deck.length;
  byId('next').textContent = cardIndex === deck.length-1 ? 'Shuffle again' : 'Next question';
  updateBookmark();
}
function shuffleCards() {
  deck = reviewing ? Desk.deck('').filter(card=>savedCards.has(card[1])) : Desk.deck(topic.value);
  cardIndex = 0;
  showCard();
}
topic.onchange = () => {
  byId('review-note').textContent = '';
  shuffleCards();
};
review.onclick = () => {
  reviewing = !reviewing;
  byId('review-note').textContent = reviewing ? 'Reviewing saved cards from all components.' : '';
  shuffleCards();
};
bookmark.onclick = () => {
  const question = deck[cardIndex][1];
  if (savedCards.has(question)) savedCards.delete(question);
  else savedCards.add(question);
  const serialized = JSON.stringify([...savedCards]);
  remember('cards',serialized);
  const stored = preference('cards',null) === serialized;
  byId('review-note').textContent = (savedCards.has(question) ? 'Saved for review.' : 'Removed from review.') +
    (stored ? '' : ' Changes apply only in this session.');
  if (!reviewing) return updateBookmark();
  if (!savedCards.size) {
    reviewing = false;
    shuffleCards();
    return;
  }
  deck.splice(cardIndex,1);
  cardIndex %= deck.length;
  showCard();
};
byId('next').onclick = () => {
  if (++cardIndex === deck.length) shuffleCards();
  else showCard();
};
byId('reveal').onclick = () => {
  const answer = byId('answer');
  answer.hidden = !answer.hidden;
  byId('reveal').textContent = answer.hidden ? 'Show answer' : 'Hide answer';
  byId('reveal').setAttribute('aria-expanded',String(!answer.hidden));
};
shuffleCards();

const exitEvent = byId('exit-event');
const exitNumber = byId('exit-number');
function renderExit() {
  try {
    const [state,detail] = Desk.exitReport(exitEvent.value,exitNumber.valueAsNumber);
    byId('exit-state').textContent = state;
    byId('exit-detail').textContent = detail;
  } catch (error) {
    byId('exit-state').textContent = '—';
    byId('exit-detail').textContent = error.message;
  }
}
function chooseExit() {
  const normal = exitEvent.value === 'exit';
  byId('exit-label').textContent = normal ? 'Exit code' : 'Signal number';
  exitNumber.disabled = !normal && exitEvent.value !== 'signal';
  exitNumber.min = normal ? 0 : 1;
  exitNumber.max = normal ? 255 : 64;
  exitNumber.value = normal ? 3 : 9;
  renderExit();
}
exitEvent.onchange = chooseExit;
exitNumber.oninput = renderExit;
chooseExit();

const payload = byId('payload');
function inspectWire() {
  const wire = Desk.wire(payload.value);
  byId('wire-count').textContent = wire.kept+' of '+wire.bytes+' bytes kept';
  byId('wire-messages').textContent = wire.result+'\n'+wire.header;
  byId('wire-note').textContent =
    (wire.short ? 'Preview shows the first 32 bytes in hex. ' : '') +
    (wire.kept ? 'The server sends '+wire.kept+' raw bytes after the DATA line.' : 'A dash means empty output. No bytes follow DATA 0.') +
    (wire.kept < wire.bytes ? ' The worker drains and discards the excess.' : '');
}
payload.oninput = inspectWire;
byId('wire-cap').onclick = () => {
  payload.value = 'a'.repeat(65537);
  payload.select();
  inspectWire();
};
inspectWire();

const durations = byId('durations');
const slots = byId('slots');
function renderSchedule() {
  const timeline = byId('timeline');
  timeline.replaceChildren();
  byId('schedule').replaceChildren();
  byId('totals').textContent = '';
  byId('timeline-error').textContent = '';
  const k = Number(slots.value);
  let plan;
  try { plan = Desk.schedule(durations.value,k); }
  catch (error) {
    byId('timeline-error').textContent = error.message;
    byId('schedule-details').hidden = true;
    return;
  }
  byId('schedule-details').hidden = false;
  const tracks = Array.from({length:k},(_,i)=>{
    const lane = element('div',undefined,'lane');
    const track = element('div',undefined,'track');
    lane.append(element('span','Slot '+(i+1)),track);
    timeline.append(lane);
    return track;
  });
  for (const job of plan.jobs) {
    const width = 100*(job.finish-job.start)/plan.duration;
    const bar = element('span',width>=9 ? job.id : '', 'block tone'+((job.id-1)%3));
    bar.style.width = width+'%';
    bar.title = 'Job '+job.id+' · '+job.start+'–'+job.finish+' s';
    tracks[job.slot-1].append(bar);
    const row = element('tr');
    for (const value of [job.id,job.slot,job.start+' s',job.finish+' s'])
      row.append(element('td',value));
    byId('schedule').append(row);
  }
  const axis = element('div',undefined,'axis');
  axis.append(element('span','0 s'),element('span',plan.duration+' s'));
  timeline.append(axis);
  byId('totals').textContent = plan.duration+' s elapsed · '+(plan.serial-plan.duration)+
    ' s saved vs K=1 · '+Math.round(100*plan.busy)+'% slot utilization';
}
durations.oninput = slots.onchange = renderSchedule;
byId('series').onclick = () => { durations.value = '3 3 3'; slots.value = '1'; renderSchedule(); };
byId('burst').onclick = () => { durations.value = '2 2 2 2 2 2 2 2'; renderSchedule(); };
renderSchedule();

const viewLinks = [...document.querySelectorAll('nav a')];
function renderView() {
  const current = viewLinks.find(link=>link.hash === location.hash) || viewLinks[0];
  for (const link of viewLinks) {
    if (link === current) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  const view = current.hash.slice(1);
  for (const panel of document.querySelectorAll('main section'))
    panel.hidden = view !== 'all' && !panel.dataset.view.split(' ').includes(view);
  document.title = 'OS Lab · Desk · '+current.textContent;
}
window.addEventListener('hashchange',renderView);
renderView();
