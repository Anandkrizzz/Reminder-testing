/* push-server.js (MediMate, Member 1)
   Web Push prototype: the SERVER sends the reminder, so it arrives even when the website is closed.
   Run:  npm install   then   npm start   (opens on http://localhost:3000)
   Member 3 can copy the logic of createService() into PHP (cron job every minute + a Web Push library). */
process.env.TZ = 'UTC';   // the server works in UTC; each profile's own offset is applied in localNow()
const http = require('http'), fs = require('fs'), path = require('path');
const Engine = require('./reminder-engine.js');
const ICS = require('./public/ics-export.js');

/* Time limits: a push that cannot be delivered in time is dropped by the push service instead of arriving hours late.
   TTL is in seconds. A late "take your 8:00 tablet" at 11:00 would be misleading, so dose reminders last 1 hour. */
const SEND_OPTIONS = {
  dose:   { TTL: 3600,      urgency: 'high' },     // dose and snooze reminders
  missed: { TTL: 6 * 3600,  urgency: 'high' },     // "Amma missed a dose" for caregivers
  alert:  { TTL: 12 * 3600, urgency: 'normal' },   // expiry and low-stock alerts (useful all day)
  test:   { TTL: 60,        urgency: 'high' }
};

/* ---------------- Core service (no HTTP, easy to test) ---------------- */
function createService(opts = {}) {
  const send = opts.send;                               // send(subscription, payloadString)
  const now = opts.now || (() => new Date());
  const statePath = opts.statePath || null;
  const snoozeMin = opts.snoozeMin ?? 5;
  let state = { subs: {}, tz: {}, meds: {}, fired: [], snoozes: [], doseLogs: [], profiles: {}, grace: {}, pending: {}, calendar: {}, alertsSent: {}, alertHour: {}, log: [], retryAt: {}, tries: {} };
  if (statePath && fs.existsSync(statePath)) { try { state = { ...state, ...JSON.parse(fs.readFileSync(statePath, 'utf8')) }; } catch (e) {} }
  const save = () => { if (statePath) fs.writeFileSync(statePath, JSON.stringify(state)); };

  // The profile's wall-clock time. getTimezoneOffset() is minutes BEHIND UTC (India = -330), so local = UTC - offset.
  const localNow = pid => new Date(now().getTime() - (state.tz[pid] || 0) * 60000);

  // Delivery log: what happened to every push (shown on the test page and in the terminal), so silent failures are visible.
  const record = e => {
    state.log.push({ at: now().toISOString(), ...e }); if (state.log.length > 60) state.log.splice(0, state.log.length - 60);
    if (opts.verbose) console.log('[push] ' + (e.ok ? 'sent  ' : 'FAILED') + ' -> ' + e.to + ': ' + e.title + (e.ok ? (e.note || '') : '  (' + (e.status || '') + ' ' + (e.message || '') + ')'));
  };

  async function pushTo(pid, payload, kind = 'dose') {
    let sent = 0;
    const to = (state.profiles[pid] || {}).name || pid;
    const list = [...(state.subs[pid] || [])];
    if (!list.length) record({ pid, to, title: payload.title, ok: false, message: 'no subscribed device for this person (press Enable push on their device)' });
    const o = SEND_OPTIONS[kind];
    for (const sub of list) {
      // If a push service rejects the time-limit headers, try again with fewer options: delivery matters more than the limit.
      const tries = [['', o], [' (retried with normal urgency)', { TTL: o.TTL }], [' (retried without time limit)', undefined]];
      for (const [note, options] of tries) {
        try { await send(sub, JSON.stringify(payload), options); sent++; record({ pid, to, title: payload.title, ok: true, note }); break; }
        catch (e) {
          const status = e && e.statusCode, gone = status === 404 || status === 410;   // 404 / 410 = the phone unsubscribed: forget it
          if (gone) state.subs[pid] = state.subs[pid].filter(s => s.endpoint !== sub.endpoint);
          const headerProblem = status === 400 || status === 422;                 // only a rejected header is worth trying again straight away
          if (gone || !headerProblem || note === tries[tries.length - 1][0]) {
            const keyHint = status === 401 || status === 403 ? 'The push service rejected the server key (vapid.json changed?). Open MediMate on that device once so it registers again. ' : '';
            record({ pid, to, title: payload.title, ok: false, status, message: (keyHint + String((e && (e.body || e.message)) || e)).slice(0, 240) }); break;
          }
        }
      }
    }
    save(); return sent;
  }

  // Family: who should hear about a missed dose (caregivers in the same family)
  const caregiversOf = pid => {
    const me = state.profiles[pid];
    if (!me || !me.familyId) return [];
    return Object.keys(state.profiles).filter(id => id !== pid && state.profiles[id].familyId === me.familyId && state.profiles[id].role === 'caregiver');
  };
  const graceMs = pid => (state.grace[pid] || 30) * 60000;     // minutes allowed before a dose counts as missed
  const MAX_TRIES = 5;
  function retryLater(id) {                                     // every device failed: try again shortly, still inside the 10 minute window
    const n = state.tries[id] = (state.tries[id] || 0) + 1;
    if (n >= MAX_TRIES) return;
    state.fired = state.fired.filter(x => x !== id); delete state.pending[id];
    state.retryAt[id] = now().getTime() + 30000 * n;           // waits 30 s, 60 s, 90 s ...
  }

  // Expiry and low-stock alerts: sent from 09:00 (profile's own time), each only once per situation, to the person and their caregivers.
  const EXPIRY_BANDS = [0, 1, 3, 7, 30];                       // alert when the expiry date is this many days away (or fewer)
  const LOW_STOCK_DAYS = opts.lowStockDays ?? 3;               // alert when the stock lasts this many days or fewer
  async function checkAlerts(pid) {
    const ln = localNow(pid);
    if (ln.getHours() < (state.alertHour[pid] ?? 9)) return 0;
    const who = (state.profiles[pid] || {}).name || 'A family member';
    const cgs = caregiversOf(pid); let total = 0;
    const once = key => { if (state.alertsSent[key]) return false; state.alertsSent[key] = 1; return true; };   // mark first: never twice
    const tell = async (title, body, tag, voice) => {
      total += await pushTo(pid, { title, body, tag, kind: 'alert', profileId: pid, voice }, 'alert');
      for (const cg of cgs) total += await pushTo(cg, { title: who + ': ' + title, body, tag: tag + '-' + cg, kind: 'alert', profileId: cg }, 'alert');
    };
    for (const m of state.meds[pid] || []) {
      const ex = Engine.expiryStatus(m, ln, 30);
      if (ex && ex.status !== 'safe') {
        const band = ex.days < 0 ? 'expired' : EXPIRY_BANDS.find(d => ex.days <= d);
        if (once(pid + '|' + m.id + '|expiry|' + band)) {
          if (ex.days < 0) await tell('Expired: ' + m.name, 'Expired ' + (-ex.days) + ' day(s) ago (' + m.expiry + '). Do not use it.', 'exp-' + m.id, { type: 'expired', name: m.name });
          else if (ex.days === 0) await tell('Expires today: ' + m.name, 'Check it and replace it if needed.', 'exp-' + m.id, { type: 'today', name: m.name });
          else await tell('Expiring soon: ' + m.name, 'Expires in ' + ex.days + ' day(s) (' + m.expiry + ').', 'exp-' + m.id, { type: 'expiring', name: m.name, days: ex.days });
        }
      }
      if (typeof m.quantity === 'number' && (m.times || []).length && Engine.nextDose(m, ln)) {      // only medicines still being taken
        const daysLeft = Math.floor(m.quantity / m.times.length);
        const kLow = pid + '|' + m.id + '|stock|low', kOut = pid + '|' + m.id + '|stock|out';
        if (m.quantity <= 0) { if (once(kOut)) await tell('Out of stock: ' + m.name, 'None left. Time to refill.', 'stock-' + m.id, { type: 'out', name: m.name }); }
        else if (daysLeft <= LOW_STOCK_DAYS) {
          delete state.alertsSent[kOut];
          if (once(kLow)) await tell('Running low: ' + m.name, m.quantity + ' left, ' + (daysLeft < 1 ? 'less than a day' : 'about ' + daysLeft + ' day(s)') + '. Time to refill.', 'stock-' + m.id, { type: 'low', name: m.name, quantity: m.quantity });
        } else { delete state.alertsSent[kLow]; delete state.alertsSent[kOut]; }                      // refilled: allow a new alert later
      }
    }
    return total;
  }

  return {
    state: () => state,
    registerProfile(pid, { name, familyId, role, tzOffset }) {
      state.profiles[pid] = { name: String(name || 'Family member').slice(0, 40), familyId: String(familyId || '').trim().toLowerCase(), role: role === 'caregiver' ? 'caregiver' : 'elder' };
      if (tzOffset !== undefined) state.tz[pid] = tzOffset;
      save();
    },
    // Calendar file for this profile (the phone downloads it from /calendar/<profileId>.ics)
    setCalendar(pid, tzOffset, medicines, careItems) { if (tzOffset !== undefined) state.tz[pid] = tzOffset; state.calendar[pid] = { medicines: medicines || [], careItems: careItems || [] }; save(); },
    calendarFor(pid) {
      const c = state.calendar[pid]; if (!c) return null;
      return ICS.buildICS(c.medicines, { now: localNow(pid), stamp: now(), careItems: c.careItems });
    },
    familyView(pid) {
      const me = state.profiles[pid];
      const members = me && me.familyId ? Object.keys(state.profiles).filter(id => state.profiles[id].familyId === me.familyId) : [pid];
      return { members: members.map(id => ({ profileId: id, devices: (state.subs[id] || []).length, ...(state.profiles[id] || {}) })),
               doseLogs: state.doseLogs.filter(l => members.includes(l.profileId)),
               deliveries: state.log.filter(l => members.includes(l.pid)).slice(-12) };
    },
    subscribe(pid, tzOffset, sub) {
      state.tz[pid] = tzOffset || 0;
      const list = state.subs[pid] = (state.subs[pid] || []).filter(s => s.endpoint !== sub.endpoint);
      list.push(sub); save();
    },
    resubscribe(oldEndpoint, sub) {
      for (const pid of Object.keys(state.subs)) {
        const i = state.subs[pid].findIndex(s => s.endpoint === oldEndpoint);
        if (i >= 0) { state.subs[pid].splice(i, 1, sub); save(); return true; }
      }
      return false;
    },
    setMedicines(pid, tzOffset, meds, options) {
      const o = typeof options === 'number' ? { graceMin: options } : (options || {});     // old form: 4th argument was graceMin
      state.tz[pid] = tzOffset || 0; state.meds[pid] = meds;
      if (o.graceMin) state.grace[pid] = Number(o.graceMin);
      if (o.alertHour !== undefined) state.alertHour[pid] = Number(o.alertHour);
      if (o.resetAlerts) for (const k of Object.keys(state.alertsSent)) if (k.startsWith(pid + '|')) delete state.alertsSent[k];
      save();
    },
    pushNow(pid, title, body) { return pushTo(pid, { title: title || 'MediMate test', body: body || 'Push works.', tag: 'test-' + Date.now(), profileId: pid }, 'test'); },

    // Call this every 15-60 seconds (setInterval here, a cron job in PHP).
    async checkDue() {
      let total = 0;
      for (const pid of Object.keys(state.meds)) {
        if (!(state.subs[pid] || []).length) continue;  // nobody to notify: leave doses unfired (10 minute catch-up window)
        const fired = new Set(state.fired);
        for (const d of Engine.dueNow(state.meds[pid], localNow(pid), fired)) {
          if ((state.retryAt[d.id] || 0) > now().getTime()) continue;     // waiting before the next try
          state.fired.push(d.id);                       // mark first, so it is never sent twice
          state.pending[d.id] = { profileId: pid, name: d.name, dose: d.dose, deadline: now().getTime() + graceMs(pid) };   // waiting for Taken
          const medObj = (state.meds[pid] || []).find(m => m.id === d.medId) || {};
          const sentNow = await pushTo(pid, { title: 'Time for ' + d.name, body: d.dose, doseId: d.id, profileId: pid, tag: d.id,
            voice: { type: 'dose', name: d.name, dose: d.dose, afterFood: !!medObj.afterFood } });   // the open app speaks this
          total += sentNow;
          if (sentNow === 0) retryLater(d.id); else { delete state.tries[d.id]; delete state.retryAt[d.id]; }
        }
      }
      for (const pid of Object.keys(state.meds)) { if ((state.subs[pid] || []).length) total += await checkAlerts(pid); }
      const t = now().getTime();
      const ready = state.snoozes.filter(s => s.at <= t); state.snoozes = state.snoozes.filter(s => s.at > t);
      for (const s of ready) total += await pushTo(s.profileId, { title: 'Reminder: ' + s.name, body: s.dose + ' (snoozed)', doseId: s.doseId, profileId: s.profileId, tag: s.doseId, voice: { type: 'dose', name: s.name, dose: s.dose } });
      // Missed doses: no Taken / Skipped before the deadline -> log it and alert the family caregivers
      const nowMs = now().getTime();
      for (const [id, pd] of Object.entries(state.pending)) {
        if (pd.deadline > nowMs) continue;
        delete state.pending[id];
        const [medId, scheduledAt] = id.split('|');
        state.doseLogs = state.doseLogs.filter(l => l.id !== id);
        state.doseLogs.push({ id, profileId: pd.profileId, medId, scheduledAt, status: 'missed', loggedAt: new Date(nowMs).toISOString(), synced: true });
        const who = (state.profiles[pd.profileId] || {}).name || 'A family member';
        for (const cg of caregiversOf(pd.profileId)) {
          total += await pushTo(cg, { title: who + ' missed a dose', body: pd.name + ' (' + pd.dose + ') was not marked as taken', tag: 'missed-' + id, kind: 'missed', profileId: cg }, 'missed');
        }
      }
      if (state.fired.length > 500) state.fired = state.fired.slice(-500);
      save(); return total;
    },

    // The Taken / Snooze buttons on the notification end up here.
    doseAction({ doseId, profileId, action }) {
      const [medId, scheduledAt] = String(doseId).split('|');
      if (action === 'taken' || action === 'skipped') {
        state.doseLogs = state.doseLogs.filter(l => l.id !== doseId);
        state.doseLogs.push({ id: doseId, profileId, medId, scheduledAt, status: action, loggedAt: now().toISOString(), synced: true });
        delete state.pending[doseId];                   // answered (a late Taken also replaces a 'missed' log)
      } else if (action === 'snooze') {
        const med = (state.meds[profileId] || []).find(m => m.id === medId) || {};
        state.snoozes.push({ profileId, doseId, name: med.name || 'Medicine', dose: med.dose || '', at: now().getTime() + snoozeMin * 60000 });
        if (state.pending[doseId]) state.pending[doseId].deadline = now().getTime() + snoozeMin * 60000 + graceMs(profileId);   // the grace time starts again after the snooze
      }
      save();
    }
  };
}

/* ---------------- HTTP layer ---------------- */
function createServer(service, vapidPublicKey) {
  const PUB = path.join(__dirname, 'public');
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const readBody = req => new Promise(r => { let s = ''; req.on('data', c => s += c); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch (e) { r({}); } }); });

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (p === '/api/vapid-public-key') return json(res, 200, { key: vapidPublicKey });
    if (p === '/api/state') {
      const pid = url.searchParams.get('profileId'), s = service.state();
      return json(res, 200, { subscriptions: (s.subs[pid] || []).length, medicines: s.meds[pid] || [],
        doseLogs: s.doseLogs.filter(l => l.profileId === pid), snoozes: s.snoozes.filter(x => x.profileId === pid).length });
    }
    const cal = p.match(/^\/calendar\/([\w-]+)\.ics$/);
    if (cal) {
      const text = service.calendarFor(cal[1]);
      if (!text) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('No calendar items saved for this profile yet.'); }
      res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="medimate-reminders.ics"', 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    if (p === '/api/family') return json(res, 200, service.familyView(url.searchParams.get('profileId')));
    if (req.method === 'POST' && p.startsWith('/api/')) {
      const b = await readBody(req);
      if (p === '/api/subscribe') { service.subscribe(b.profileId, b.tzOffset, b.subscription); return json(res, 200, { ok: true }); }
      if (p === '/api/medicines') { service.setMedicines(b.profileId, b.tzOffset, b.medicines || [], { graceMin: b.graceMin, alertHour: b.alertHour, resetAlerts: b.resetAlerts }); return json(res, 200, { ok: true }); }
      if (p === '/api/calendar-items') { service.setCalendar(b.profileId, b.tzOffset, b.medicines, b.careItems); return json(res, 200, { ok: true }); }
      if (p === '/api/profile') { service.registerProfile(b.profileId, b); return json(res, 200, { ok: true }); }
      if (p === '/api/resubscribe') return json(res, 200, { replaced: service.resubscribe(b.oldEndpoint, b.subscription) });
      if (p === '/api/push-now') return json(res, 200, { sent: await service.pushNow(b.profileId) });
      if (p === '/api/push-later') {
        const sec = Math.min(Number(b.delaySeconds) || 60, 600);
        setTimeout(() => service.pushNow(b.profileId, 'MediMate test', 'Sent by the server after ' + sec + ' seconds.'), sec * 1000);
        return json(res, 200, { scheduledInSeconds: sec });
      }
      if (p === '/api/dose-action') { service.doseAction(b); return json(res, 200, { ok: true }); }
      return json(res, 404, { error: 'unknown endpoint' });
    }
    const file = path.join(PUB, p === '/' ? 'push-test.html' : p);
    if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain', 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(file));
  });
}

module.exports = { createService, createServer };

if (require.main === module) {
  const webpush = require('web-push');
  const vapidFile = path.join(__dirname, 'vapid.json');
  if (!fs.existsSync(vapidFile)) fs.writeFileSync(vapidFile, JSON.stringify(webpush.generateVAPIDKeys()));
  const vapid = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
  webpush.setVapidDetails('mailto:medimate@example.com', vapid.publicKey, vapid.privateKey);
  const service = createService({ verbose: true, send: (sub, payload, options) => webpush.sendNotification(sub, payload, options), statePath: path.join(__dirname, 'data.json') });
  setInterval(() => service.checkDue().catch(e => console.log('check error', e.message)), 15000);
  const port = process.env.PORT || 3000;
  createServer(service, vapid.publicKey).listen(port, () => console.log('MediMate push demo: http://localhost:' + port));
}
