/* Run:  node test/ics.test.js */
const assert = require('assert');
const { buildICS } = require('../public/ics-export.js');
const NOW = new Date(2026, 10, 26, 7, 0, 0);       // 26 Nov 2026, 07:00 local
const med = (x = {}) => ({ id: 'med_1', name: 'Paracetamol', dose: '1 tablet', times: ['08:00', '20:00'], startDate: '2026-11-26', days: 7, expiry: '2027-03-01', afterFood: true, ...x });
const events = ics => ics.split('BEGIN:VEVENT').slice(1).map(e => e.split('END:VEVENT')[0]);
const unfold = ics => ics.replace(/\r\n /g, '');
const tests = []; const test = (n, f) => tests.push([n, f]);

test('valid calendar: header, CRLF line ends, one event per dose time plus expiry', () => {
  const ics = buildICS([med()], { now: NOW });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0')); assert.ok(ics.endsWith('END:VCALENDAR\r\n')); assert.ok(!/[^\r]\n/.test(ics));
  assert.strictEqual(events(ics).length, 3);                                        // 08:00, 20:00, expiry
});

test('each dose has a repeating daily alarm that rings at the dose time', () => {
  const u = unfold(buildICS([med()], { now: NOW })); const e = events(u)[0];
  assert.ok(e.includes('DTSTART:20261126T080000')); assert.ok(e.includes('RRULE:FREQ=DAILY;COUNT=7'));
  assert.ok(e.includes('BEGIN:VALARM') && e.includes('TRIGGER:PT0S') && e.includes('ACTION:DISPLAY'));
  assert.ok(e.includes('Take after food'));
  assert.ok(e.includes('SUMMARY:\u{1F48A} Paracetamol (1 tablet)'));
});

test('a dose time that has already passed today starts tomorrow with one day fewer', () => {
  const u = unfold(buildICS([med({ times: ['06:00'], expiry: null })], { now: NOW })); const e = events(u)[0];
  assert.ok(e.includes('DTSTART:20261127T060000')); assert.ok(e.includes('COUNT=6'));
});

test('a course that already started only exports the days that are left', () => {
  const u = unfold(buildICS([med({ startDate: '2026-11-23', days: 7, times: ['20:00'], expiry: null })], { now: NOW })); const e = events(u)[0];
  assert.ok(e.includes('DTSTART:20261126T200000')); assert.ok(e.includes('COUNT=4'));                // 23..29 Nov, 26..29 = 4 days
});

test('a finished course exports nothing', () => {
  assert.strictEqual(events(buildICS([med({ startDate: '2026-11-01', days: 5, expiry: null })], { now: NOW })).length, 0);
});

test('ongoing medicines (no end date) are exported for 90 days', () => {
  const u = buildICS([med({ days: null, times: ['20:00'], expiry: null })], { now: NOW }); assert.ok(u.includes('COUNT=90'));
});

test('expiry reminder is one week before, at 09:00; expired medicines get none', () => {
  const u = unfold(buildICS([med({ times: [], expiry: '2026-12-10' })], { now: NOW })); const e = events(u)[0];
  assert.ok(e.includes('DTSTART:20261203T090000')); assert.ok(e.includes('expires on 2026-12-10')); assert.ok(!e.includes('RRULE'));
  assert.strictEqual(events(buildICS([med({ times: [], expiry: '2026-11-01' })], { now: NOW })).length, 0);
});

test('diet and exercise items become daily alarms', () => {
  const u = unfold(buildICS([], { now: NOW, careItems: [{ id: 'care_1', type: 'meal', title: 'Breakfast', time: '07:30', note: 'Low salt' }, { id: 'care_2', type: 'exercise', title: 'Morning walk, 15 minutes', time: '06:30' }] }));
  const ev = events(u); assert.strictEqual(ev.length, 2); assert.ok(ev[0].includes('DTSTART:20261126T073000')); assert.ok(ev[1].includes('DTSTART:20261127T063000'));
  assert.ok(ev[1].includes('Morning walk\\, 15 minutes'));                                                   // comma is escaped
});

test('special characters are escaped and Malayalam text survives', () => {
  const u = unfold(buildICS([med({ name: 'Metformin; 500mg, "slow"', dose: '\u0D12\u0D30\u0D41 \u0D17\u0D41\u0D33\u0D3F\u0D15', expiry: null })], { now: NOW }));
  assert.ok(u.includes('Metformin\\; 500mg\\, "slow"')); assert.ok(u.includes('\u0D12\u0D30\u0D41 \u0D17\u0D41\u0D33\u0D3F\u0D15'));
});

test('no physical line is longer than 75 bytes (long names are folded, characters never split)', () => {
  const ics = buildICS([med({ name: 'A very long medicine name '.repeat(8) + '\u0D2E\u0D32\u0D2F\u0D3E\u0D33\u0D02'.repeat(10), expiry: null })], { now: NOW });
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, 'too long: ' + Buffer.byteLength(line));
  assert.ok(!unfold(ics).includes('\uFFFD'));
});

(() => { let failed = 0;
  for (const [n, f] of tests) { try { f(); console.log('  PASS  ' + n); } catch (e) { failed++; console.log('  FAIL  ' + n + '\n        ' + e.message); } }
  console.log(failed ? '\n' + failed + ' failed' : '\nAll ' + tests.length + ' tests passed'); process.exit(failed ? 1 : 0); })();
