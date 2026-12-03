/* ics-export.js (MediMate, Member 1)
   Makes a calendar file (.ics) with a repeating alarm for every medicine dose, meal, exercise and expiry date.
   The phone's own Calendar app rings the alarm, so it works with NO internet and the app closed.
   Times are "floating" (no time zone), so 08:00 means 08:00 wherever the phone is. */
(function (root) {
  const CRLF = '\r\n', DAY = 86400000;
  const pad = n => String(n).padStart(2, '0');
  const local = d => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + 'T' + pad(d.getHours()) + pad(d.getMinutes()) + '00';
  const utc = d => d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + 'T' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
  const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const at = (day, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0); };
  const esc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

  // Lines may be at most 75 bytes; longer lines continue on the next line after one space. Never split a character.
  function fold(line) {
    const out = []; let cur = '', bytes = 0;
    for (const ch of line) {
      const c = ch.codePointAt(0), b = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
      if (bytes + b > 75) { out.push(cur); cur = ' ' + ch; bytes = 1 + b; } else { cur += ch; bytes += b; }
    }
    out.push(cur); return out.join(CRLF);
  }

  function event(o) {
    const L = ['BEGIN:VEVENT', 'UID:' + o.uid, 'DTSTAMP:' + utc(o.stamp || o.now), 'DTSTART:' + local(o.start),
      'DTEND:' + local(new Date(o.start.getTime() + 5 * 60000)), 'SUMMARY:' + esc(o.summary)];
    if (o.description) L.push('DESCRIPTION:' + esc(o.description));
    if (o.count) L.push('RRULE:FREQ=DAILY;COUNT=' + o.count);
    L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(o.summary), 'TRIGGER:PT0S', 'END:VALARM', 'END:VEVENT');
    return L;
  }

  /* medicines: [{id,name,dose,times:["08:00"],startDate,days|null,expiry,afterFood}]
     options: { now, maxDays (default 90: ongoing medicines are exported for 90 days), careItems:[{id,type,title,time,note}] } */
  function buildICS(medicines, options = {}) {
    const now = options.now || new Date(), maxDays = options.maxDays || 90;
    const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MediMate//Medicine Reminders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:MediMate'];
    let events = 0;
    const add = o => { L.push(...event({ ...o, now, stamp: options.stamp })); events++; };

    // first occurrence after now, and how many days are left
    function schedule(timeStr, startDate, days) {
      let first = startDate ? parseDay(startDate) : day0;
      if (first < day0) first = day0;
      let count;
      if (days) { const end = addDays(parseDay(startDate), days); count = Math.round((end - first) / DAY); } else count = maxDays;
      if (at(first, timeStr) <= now) { first = addDays(first, 1); count -= 1; }
      return count > 0 ? { start: at(first, timeStr), count } : null;
    }

    for (const m of medicines) {
      for (const t of (m.times || [])) {
        const s = schedule(t, m.startDate, m.days);
        if (!s) continue;
        add({ uid: m.id + '-' + t.replace(':', '') + '@medimate', start: s.start, count: s.count,
          summary: '\u{1F48A} ' + m.name + (m.dose ? ' (' + m.dose + ')' : ''),
          description: (m.dose || '') + (m.afterFood ? '\nTake after food' : '') + '\nCreated by MediMate' });
      }
      if (m.expiry) {                                    // one reminder a week before the expiry date, at 09:00
        const exp = parseDay(m.expiry); let day = addDays(exp, -7); if (day < day0) day = day0;
        let start = at(day, '09:00'); if (start <= now) start = at(addDays(day, 1), '09:00');
        if (start <= addDays(exp, 1)) add({ uid: m.id + '-expiry@medimate', start,
          summary: '\u26A0\uFE0F ' + m.name + ' expires on ' + m.expiry, description: 'Check this medicine and replace it if needed.\nCreated by MediMate' });
      }
    }
    for (const c of (options.careItems || [])) {
      const start = schedule(c.time, null, null);
      if (start) add({ uid: c.id + '@medimate', start: start.start, count: start.count,
        summary: (c.type === 'exercise' ? '\u{1F6B6} ' : '\u{1F37D}\uFE0F ') + c.title, description: (c.note || '') + '\nCreated by MediMate' });
    }
    L.push('END:VCALENDAR');
    return L.map(fold).join(CRLF) + CRLF;
  }

  function downloadICS(text, filename = 'medimate-reminders.ics') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
    a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  }

  const api = { buildICS, downloadICS };
  root.MediMateICS = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
