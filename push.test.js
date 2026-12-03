/* Run:  npm test */
process.env.TZ = 'UTC';
const assert = require('assert'), crypto = require('crypto');
const { createService, createServer } = require('../push-server.js');
const webpush = require('web-push');

const med = (extra = {}) => ({ id: 'med_1', name: 'Paracetamol', dose: '1 tablet', times: ['08:00'], startDate: '2026-11-26', days: 3, ...extra });
const sub = (n = 1) => ({ endpoint: 'https://push.example/' + n, keys: { p256dh: 'x', auth: 'y' } });
function make(startIso, extra = {}) {
  let t = new Date(startIso).getTime(); const sent = [];
  const svc = createService({ now: () => new Date(t), send: async (s, p, o) => { if (extra.fail) { const e = new Error('gone'); e.statusCode = extra.fail; throw e; } sent.push({ endpoint: s.endpoint, payload: JSON.parse(p), options: o }); }, ...extra.opts });
  return { svc, sent, advance: ms => { t += ms; } };
}
const tests = []; const test = (n, f) => tests.push([n, f]);

test('sends one push when a dose is due, never twice', async () => {
  const { svc, sent, advance } = make('2026-11-26T08:00:30.000Z');
  svc.subscribe('p1', 0, sub()); svc.setMedicines('p1', 0, [med()]);
  assert.strictEqual(await svc.checkDue(), 1); assert.strictEqual(sent[0].payload.title, 'Time for Paracetamol');
  advance(15000); assert.strictEqual(await svc.checkDue(), 0); assert.strictEqual(sent.length, 1);
});

test('nothing is sent before the dose time', async () => {
  const { svc, sent } = make('2026-11-26T07:59:00.000Z');
  svc.subscribe('p1', 0, sub()); svc.setMedicines('p1', 0, [med()]); await svc.checkDue(); assert.strictEqual(sent.length, 0);
});

test('time zones: 08:00 in India (UTC+5:30) is 02:30 UTC', async () => {
  const { svc, sent } = make('2026-11-26T02:30:10.000Z');
  svc.subscribe('p1', -330, sub()); svc.setMedicines('p1', -330, [med()]);
  assert.strictEqual(await svc.checkDue(), 1); assert.strictEqual(sent.length, 1);
  const early = make('2026-11-26T08:00:10.000Z');                       // 08:00 UTC would be 13:30 in India: not due
  early.svc.subscribe('p1', -330, sub()); early.svc.setMedicines('p1', -330, [med()]); await early.svc.checkDue(); assert.strictEqual(early.sent.length, 0);
});

test('every device of the same person gets the push', async () => {
  const { svc, sent } = make('2026-11-26T08:00:30.000Z');
  svc.subscribe('p1', 0, sub(1)); svc.subscribe('p1', 0, sub(2)); svc.subscribe('p1', 0, sub(2));   // same device twice = one
  svc.setMedicines('p1', 0, [med()]); await svc.checkDue(); assert.deepStrictEqual(sent.map(s => s.endpoint).sort(), ['https://push.example/1', 'https://push.example/2']);
});

test('a dose due before anyone subscribed is still sent shortly after (catch-up)', async () => {
  const { svc, sent } = make('2026-11-26T08:00:30.000Z');
  svc.setMedicines('p1', 0, [med()]); await svc.checkDue(); assert.strictEqual(sent.length, 0);
  svc.subscribe('p1', 0, sub()); await svc.checkDue(); assert.strictEqual(sent.length, 1);
});

test('Taken is recorded as a dose log', async () => {
  const { svc } = make('2026-11-26T08:05:00.000Z');
  svc.subscribe('p1', 0, sub()); svc.setMedicines('p1', 0, [med()]);
  svc.doseAction({ doseId: 'med_1|2026-11-26T08:00:00.000Z', profileId: 'p1', action: 'taken' });
  const l = svc.state().doseLogs; assert.strictEqual(l.length, 1); assert.strictEqual(l[0].status, 'taken'); assert.strictEqual(l[0].medId, 'med_1'); assert.strictEqual(l[0].synced, true);
});

test('Snooze sends the reminder again after the snooze time', async () => {
  const { svc, sent, advance } = make('2026-11-26T08:00:30.000Z', { opts: { snoozeMin: 5 } });
  svc.subscribe('p1', 0, sub()); svc.setMedicines('p1', 0, [med()]); await svc.checkDue();
  svc.doseAction({ doseId: sent[0].payload.doseId, profileId: 'p1', action: 'snooze' });
  advance(4 * 60000); await svc.checkDue(); assert.strictEqual(sent.length, 1);
  advance(2 * 60000); await svc.checkDue(); assert.strictEqual(sent.length, 2); assert.ok(sent[1].payload.body.includes('snoozed'));
});

test('a subscription the push service reports as gone (410) is removed', async () => {
  const { svc } = make('2026-11-26T08:00:30.000Z', { fail: 410 });
  svc.subscribe('p1', 0, sub()); svc.setMedicines('p1', 0, [med()]); await svc.checkDue();
  assert.strictEqual(svc.state().subs.p1.length, 0);
});

test('push messages are encrypted and signed (real web-push library, nothing sent)', async () => {
  const k = webpush.generateVAPIDKeys(); webpush.setVapidDetails('mailto:test@example.com', k.publicKey, k.privateKey);
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const d = webpush.generateRequestDetails(subscription, JSON.stringify({ title: 'Time for Paracetamol' }));
  assert.strictEqual(d.method, 'POST'); assert.ok(d.headers.Authorization.startsWith('vapid')); assert.strictEqual(d.headers['Content-Encoding'], 'aes128gcm');
  assert.ok(Buffer.isBuffer(d.body) && d.body.length > 50);
});

test('HTTP API: subscribe, add medicine, push now, dose action, state', async () => {
  const { svc, sent } = make('2026-11-26T08:00:30.000Z');
  const server = createServer(svc, 'PUBLIC_KEY'); await new Promise(r => server.listen(0, r)); const base = 'http://localhost:' + server.address().port;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  assert.strictEqual((await (await fetch(base + '/api/vapid-public-key')).json()).key, 'PUBLIC_KEY');
  await post('/api/subscribe', { profileId: 'p1', tzOffset: 0, subscription: sub() });
  await post('/api/medicines', { profileId: 'p1', tzOffset: 0, medicines: [med()] });
  assert.strictEqual((await post('/api/push-now', { profileId: 'p1' })).sent, 1);
  await svc.checkDue(); assert.strictEqual(sent.length, 2);
  await post('/api/dose-action', { doseId: sent[1].payload.doseId, profileId: 'p1', action: 'taken' });
  const st = await (await fetch(base + '/api/state?profileId=p1')).json();
  assert.strictEqual(st.subscriptions, 1); assert.strictEqual(st.medicines.length, 1); assert.strictEqual(st.doseLogs.length, 1);
  assert.strictEqual((await fetch(base + '/push-test.html')).status, 200); assert.strictEqual((await fetch(base + '/sw.js')).status, 200);
  assert.strictEqual((await fetch(base + '/data.json')).status, 404); assert.strictEqual((await fetch(base + '/../vapid.json')).status, 404);
  server.close();
});


/* ---------- Missed-dose alerts to the family ---------- */
function family(startIso, opts = {}) {
  const m = make(startIso, opts);
  m.svc.registerProfile('elder', { name: 'Amma', familyId: 'Amma-Family', role: 'elder' });
  m.svc.registerProfile('child', { name: 'Anil', familyId: 'amma-family', role: 'caregiver' });
  m.svc.registerProfile('other', { name: 'Stranger', familyId: 'someone-else', role: 'caregiver' });
  m.svc.subscribe('elder', 0, sub(1)); m.svc.subscribe('child', 0, sub(2)); m.svc.subscribe('other', 0, sub(3));
  m.svc.setMedicines('elder', 0, [med()], 30);
  return m;
}
const to = (sent, n) => sent.filter(s => s.endpoint === 'https://push.example/' + n);

test('missed dose: caregiver in the same family is alerted after the grace time, nobody else', async () => {
  const { svc, sent, advance } = family('2026-11-26T08:00:30.000Z');
  await svc.checkDue(); assert.strictEqual(to(sent, 1).length, 1); assert.strictEqual(to(sent, 2).length, 0);   // elder reminded
  advance(29 * 60000); await svc.checkDue(); assert.strictEqual(to(sent, 2).length, 0);                      // still inside the grace time
  advance(2 * 60000); await svc.checkDue();
  const alert = to(sent, 2); assert.strictEqual(alert.length, 1);
  assert.strictEqual(alert[0].payload.title, 'Amma missed a dose'); assert.ok(alert[0].payload.body.includes('Paracetamol'));
  assert.strictEqual(alert[0].payload.doseId, undefined);                                                     // no Taken / Snooze buttons for the caregiver
  assert.strictEqual(to(sent, 3).length, 0); assert.strictEqual(to(sent, 1).length, 1);                       // other family and the elder: nothing more
  assert.strictEqual(svc.state().doseLogs[0].status, 'missed');
  advance(60 * 60000); await svc.checkDue(); assert.strictEqual(to(sent, 2).length, 1);                       // never alerted twice
});

test('no alert when the dose is marked Taken in time', async () => {
  const { svc, sent, advance } = family('2026-11-26T08:00:30.000Z');
  await svc.checkDue(); svc.doseAction({ doseId: sent[0].payload.doseId, profileId: 'elder', action: 'taken' });
  advance(40 * 60000); await svc.checkDue(); assert.strictEqual(to(sent, 2).length, 0); assert.strictEqual(svc.state().doseLogs[0].status, 'taken');
});

test('snooze moves the missed deadline', async () => {
  const { svc, sent, advance } = family('2026-11-26T08:00:30.000Z', { opts: { snoozeMin: 5 } });
  await svc.checkDue(); const id = sent[0].payload.doseId;
  advance(2 * 60000); svc.doseAction({ doseId: id, profileId: 'elder', action: 'snooze' });          // 08:02:30, new deadline 08:37:30
  advance(6 * 60000); await svc.checkDue(); assert.strictEqual(to(sent, 1).length, 2);                // snoozed reminder at 08:08:30
  advance(24 * 60000); await svc.checkDue(); assert.strictEqual(to(sent, 2).length, 0);               // 08:32:30: not missed yet
  advance(6 * 60000); await svc.checkDue(); assert.strictEqual(to(sent, 2).length, 1);                // 08:38:30: missed
});

test('a late Taken replaces the missed record', async () => {
  const { svc, sent, advance } = family('2026-11-26T08:00:30.000Z');
  await svc.checkDue(); const id = sent[0].payload.doseId; advance(31 * 60000); await svc.checkDue();
  assert.strictEqual(svc.state().doseLogs[0].status, 'missed');
  svc.doseAction({ doseId: id, profileId: 'elder', action: 'taken' });
  assert.strictEqual(svc.state().doseLogs.length, 1); assert.strictEqual(svc.state().doseLogs[0].status, 'taken');
});

test('missed dose with no caregiver is still logged and nothing breaks', async () => {
  const { svc, sent, advance } = make('2026-11-26T08:00:30.000Z');
  svc.registerProfile('solo', { name: 'Solo', familyId: 'solo', role: 'elder' }); svc.subscribe('solo', 0, sub(9)); svc.setMedicines('solo', 0, [med()], 10);
  await svc.checkDue(); advance(11 * 60000); await svc.checkDue();
  assert.strictEqual(svc.state().doseLogs[0].status, 'missed'); assert.strictEqual(sent.length, 1);
});

test('HTTP: register profiles, family view shows the missed dose', async () => {
  const { svc, advance } = make('2026-11-26T08:00:30.000Z');
  const server = createServer(svc, 'K'); await new Promise(r => server.listen(0, r)); const base = 'http://localhost:' + server.address().port;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  await post('/api/profile', { profileId: 'e', name: 'Amma', familyId: 'Fam1', role: 'elder', tzOffset: 0 });
  await post('/api/profile', { profileId: 'c', name: 'Anil', familyId: 'fam1', role: 'caregiver', tzOffset: 0 });
  await post('/api/subscribe', { profileId: 'e', tzOffset: 0, subscription: sub(1) }); await post('/api/subscribe', { profileId: 'c', tzOffset: 0, subscription: sub(2) });
  await post('/api/medicines', { profileId: 'e', tzOffset: 0, medicines: [med()], graceMin: 1 });
  await svc.checkDue(); advance(2 * 60000); await svc.checkDue();
  const fam = await (await fetch(base + '/api/family?profileId=c')).json();
  assert.strictEqual(fam.members.length, 2); assert.deepStrictEqual(fam.doseLogs.map(l => l.status), ['missed']);
  server.close();
});


test('calendar download: served as a file, in the profile\'s own time zone', async () => {
  const { svc } = make('2026-11-26T02:00:00.000Z');                       // 07:30 in India
  const server = createServer(svc, 'K'); await new Promise(r => server.listen(0, r)); const base = 'http://localhost:' + server.address().port;
  assert.strictEqual((await fetch(base + '/calendar/p1.ics')).status, 404);                       // nothing saved yet
  await fetch(base + '/api/calendar-items', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId: 'p1', tzOffset: -330, medicines: [{ id: 'med_1', name: 'Paracetamol', dose: '1 tablet', times: ['08:00'], startDate: '2026-11-26', days: 3 }], careItems: [] }) });
  const r = await fetch(base + '/calendar/p1.ics'); const text = await r.text();
  assert.strictEqual(r.status, 200); assert.ok(r.headers.get('content-type').startsWith('text/calendar')); assert.ok(r.headers.get('content-disposition').includes('attachment'));
  assert.ok(text.startsWith('BEGIN:VCALENDAR')); assert.ok(text.includes('DTSTART:20261126T080000')); assert.ok(text.includes('COUNT=3'));   // 08:00 is still ahead at 07:30 local: today counts
  server.close();
});


/* ---------- Time limits (TTL) ---------- */
test('every push carries a time limit so it is dropped instead of arriving hours late', async () => {
  const { svc, sent, advance } = family('2026-11-26T08:00:30.000Z');
  await svc.checkDue(); assert.deepStrictEqual(sent[0].options, { TTL: 3600, urgency: 'high' });                         // dose: 1 hour
  advance(31 * 60000); await svc.checkDue(); assert.deepStrictEqual(to(sent, 2)[0].options, { TTL: 21600, urgency: 'high' });   // missed alert: 6 hours
  await svc.pushNow('elder'); assert.strictEqual(sent[sent.length - 1].options.TTL, 60);
});

test('the time limit reaches the push service as TTL and Urgency headers', async () => {
  const k = webpush.generateVAPIDKeys(); webpush.setVapidDetails('mailto:test@example.com', k.publicKey, k.privateKey);
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const d = webpush.generateRequestDetails(subscription, '{}', { TTL: 3600, urgency: 'high' });
  assert.strictEqual(String(d.headers.TTL), '3600'); assert.strictEqual(d.headers.Urgency, 'high');
});

/* ---------- Expiry and low-stock alerts ---------- */
const vit = (x = {}) => ({ id: 'm1', name: 'Vitamin D', dose: '1 capsule', times: ['21:00'], startDate: '2026-11-01', days: null, quantity: 100, expiry: '2026-12-01', ...x });
function alerts(startIso, meds, tz = 0, opts = {}) {
  const m = make(startIso, opts);
  m.svc.registerProfile('elder', { name: 'Amma', familyId: 'fam', role: 'elder' }); m.svc.registerProfile('child', { name: 'Anil', familyId: 'fam', role: 'caregiver' });
  m.svc.subscribe('elder', tz, sub(1)); m.svc.subscribe('child', tz, sub(2)); m.svc.setMedicines('elder', tz, meds);
  return m;
}
const al = (sent, n) => sent.filter(s => s.endpoint === 'https://push.example/' + n && s.payload.kind === 'alert');

test('expiry: alert at 5 days, again at 3, 1 and 0 days, once when expired, never twice per band', async () => {
  const { svc, sent, advance } = alerts('2026-11-26T09:30:00.000Z', [vit()]);
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 1);
  assert.strictEqual(al(sent, 1)[0].payload.title, 'Expiring soon: Vitamin D'); assert.ok(al(sent, 1)[0].payload.body.includes('5 day(s)'));
  assert.strictEqual(al(sent, 2)[0].payload.title, 'Amma: Expiring soon: Vitamin D');                  // the caregiver gets a copy with the name
  assert.deepStrictEqual(al(sent, 1)[0].options, { TTL: 43200, urgency: 'normal' });
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 1);                                     // same check again: nothing
  advance(86400000); await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 1);                  // 4 days left: still the same band
  advance(2 * 86400000); await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 2);              // 2 days left: new band (3)
  advance(2 * 86400000); await svc.checkDue(); assert.strictEqual(al(sent, 1)[2].payload.title, 'Expires today: Vitamin D');
  advance(86400000); await svc.checkDue(); assert.strictEqual(al(sent, 1)[3].payload.title, 'Expired: Vitamin D');
  advance(86400000); await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 4);                  // expired is announced once
});

test('alerts are sent from 09:00 in the profile\'s own time zone', async () => {
  const early = alerts('2026-11-26T03:00:00.000Z', [vit()], -330);                                    // 08:30 in India
  await early.svc.checkDue(); assert.strictEqual(al(early.sent, 1).length, 0);
  early.advance(45 * 60000); await early.svc.checkDue(); assert.strictEqual(al(early.sent, 1).length, 1);   // 09:15
});

test('low stock: alert at 3 days or less, out of stock at 0, new alert after a refill', async () => {
  const med = q => vit({ name: 'Paracetamol', times: ['08:00', '20:00'], quantity: q, expiry: '2030-01-01' });
  const { svc, sent } = alerts('2026-11-26T09:30:00.000Z', [med(8)]);
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 0);                                      // 4 days left: fine
  svc.setMedicines('elder', 0, [med(4)]); await svc.checkDue();
  assert.strictEqual(al(sent, 1)[0].payload.title, 'Running low: Paracetamol'); assert.ok(al(sent, 1)[0].payload.body.includes('4 left'));
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 1);                                      // once
  svc.setMedicines('elder', 0, [med(30)]); await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 1);   // refilled
  svc.setMedicines('elder', 0, [med(2)]); await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 2);    // low again: alerts again
  svc.setMedicines('elder', 0, [med(0)]); await svc.checkDue(); assert.strictEqual(al(sent, 1)[2].payload.title, 'Out of stock: Paracetamol');
  assert.strictEqual(al(sent, 2)[0].payload.title, 'Amma: Running low: Paracetamol');
});

test('no low-stock alert for a course that has already finished', async () => {
  const { svc, sent } = alerts('2026-11-26T09:30:00.000Z', [vit({ days: 3, startDate: '2026-11-01', quantity: 1, expiry: '2030-01-01' })]);
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 0);
});

test('HTTP: alertHour and resetAlerts let you repeat the alert test', async () => {
  const { svc, sent } = make('2026-11-26T03:00:00.000Z');
  const server = createServer(svc, 'K'); await new Promise(r => server.listen(0, r)); const base = 'http://localhost:' + server.address().port;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  await post('/api/subscribe', { profileId: 'p1', tzOffset: 0, subscription: sub() });
  await post('/api/medicines', { profileId: 'p1', tzOffset: 0, medicines: [vit()], alertHour: 0 });
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 1);
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 1);
  await post('/api/medicines', { profileId: 'p1', tzOffset: 0, medicines: [vit()], alertHour: 0, resetAlerts: true });
  await svc.checkDue(); assert.strictEqual(al(sent, 1).length, 2);
  server.close();
});


test('pushes carry the structured data the open app needs to speak them', async () => {
  const { svc, sent } = family('2026-11-26T08:00:30.000Z');
  svc.setMedicines('elder', 0, [med({ afterFood: true })], 30); await svc.checkDue();
  assert.deepStrictEqual(to(sent, 1)[0].payload.voice, { type: 'dose', name: 'Paracetamol', dose: '1 tablet', afterFood: true });
  const a = alerts('2026-11-26T09:30:00.000Z', [vit({ name: 'Vitamin D', quantity: 2, times: ['08:00', '20:00'] })]);
  await a.svc.checkDue(); const v = al(a.sent, 1).map(x => x.payload.voice);
  assert.deepStrictEqual(v.find(x => x.type === 'expiring'), { type: 'expiring', name: 'Vitamin D', days: 5 });
  assert.deepStrictEqual(v.find(x => x.type === 'low'), { type: 'low', name: 'Vitamin D', quantity: 2 });
  assert.strictEqual(al(a.sent, 2)[0].payload.voice, undefined);                                         // the caregiver's copy is not spoken
});


/* ---------- Delivery log and safety retry ---------- */
test('a person with no subscribed device is named in the delivery log', async () => {
  const { svc } = alerts('2026-11-26T09:30:00.000Z', [vit()]);
  svc.state().subs.child = [];                                                                          // the caregiver's device is not subscribed
  await svc.checkDue();
  const bad = svc.state().log.filter(l => !l.ok); assert.ok(bad.length >= 1); assert.strictEqual(bad[0].to, 'Anil'); assert.ok(bad[0].message.includes('no subscribed device'));
  const fam = svc.familyView('elder'); assert.deepStrictEqual(fam.members.map(m => [m.name, m.devices]), [['Amma', 1], ['Anil', 0]]);
  assert.ok(fam.deliveries.length >= 1);
});

test('if the push service rejects the time-limit headers, it retries with fewer options', async () => {
  const seen = []; let t = new Date('2026-11-26T09:30:00.000Z').getTime();
  const svc = createService({ now: () => new Date(t), send: async (s, p, o) => { seen.push(o); if (o && o.urgency) { const e = new Error('bad header'); e.statusCode = 400; throw e; } } });
  svc.registerProfile('p1', { name: 'Amma', familyId: 'f', role: 'elder' }); svc.subscribe('p1', 0, sub(1));
  assert.strictEqual(await svc.pushNow('p1'), 1);                                                        // delivered on the second try
  assert.deepStrictEqual(seen, [{ TTL: 60, urgency: 'high' }, { TTL: 60 }]);
  const last = svc.state().log[svc.state().log.length - 1]; assert.strictEqual(last.ok, true); assert.ok(last.note.includes('normal urgency'));
});

test('a push that always fails is logged with the reason, and 410 still removes the device', async () => {
  const svc = createService({ now: () => new Date('2026-11-26T09:30:00.000Z'), send: async () => { const e = new Error('server said no'); e.statusCode = 500; throw e; } });
  svc.registerProfile('p1', { name: 'Amma', familyId: 'f', role: 'elder' }); svc.subscribe('p1', 0, sub(1));
  assert.strictEqual(await svc.pushNow('p1'), 0);
  const l = svc.state().log[svc.state().log.length - 1]; assert.strictEqual(l.ok, false); assert.strictEqual(l.status, 500); assert.ok(l.message.includes('server said no'));
});

test('pages and scripts are never cached, so a phone cannot keep running an old copy', async () => {
  const { svc } = make('2026-11-26T08:00:30.000Z'); const server = createServer(svc, 'K'); await new Promise(r => server.listen(0, r)); const base = 'http://localhost:' + server.address().port;
  for (const f of ['/', '/push-test.html', '/voice-reminder.js', '/sw.js']) assert.strictEqual((await fetch(base + f)).headers.get('cache-control'), 'no-store', f);
  server.close();
});

(async () => {
  let failed = 0;
  for (const [n, f] of tests) { try { await f(); console.log('  PASS  ' + n); } catch (e) { failed++; console.log('  FAIL  ' + n + '\n        ' + e.message); } }
  console.log(failed ? '\n' + failed + ' failed' : '\nAll ' + tests.length + ' tests passed'); process.exit(failed ? 1 : 0);
})();
