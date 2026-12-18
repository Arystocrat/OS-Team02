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
