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
