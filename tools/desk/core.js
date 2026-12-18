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
