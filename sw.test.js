/* Run:  node test/sw.test.js   Runs public/sw.js against a simulated service worker environment. */
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const code = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');

function boot({ windows = [] } = {}) {
  const handlers = {}, shown = [], fetched = [], opened = [];
  const sandbox = {
    console, encodeURIComponent, JSON, URL,
    registration: { showNotification: async (title, o) => { shown.push({ title, o }); }, pushManager: { subscribe: async () => ({ toJSON: () => ({ endpoint: 'https://new/endpoint', keys: {} }) }) } },
    atob: s => Buffer.from(s, 'base64').toString('binary'), Uint8Array,
    fetch: async (u, o) => { fetched.push({ u, body: o && o.body ? JSON.parse(o.body) : null }); return { json: async () => ({ key: 'BAAA' }) }; },
    clients: { claim: async () => {}, matchAll: async () => windows, openWindow: async u => { opened.push(u); } },
    skipWaiting: () => {}
  };
  sandbox.self = sandbox; sandbox.addEventListener = (n, f) => { handlers[n] = f; };
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  const fire = async (name, ev) => { const ps = []; ev.waitUntil = p => ps.push(p); handlers[name](ev); await Promise.all(ps); };
  return { fire, shown, fetched, opened };
}
const win = (visible = true, url = 'https://site.example/') => ({ url, visibilityState: visible ? 'visible' : 'hidden', messages: [], focused: 0, postMessage(m) { this.messages.push(m); }, async focus() { this.focused++; } });
const pushEv = d => ({ data: { json: () => d, text: () => JSON.stringify(d) } });
const clickEv = (data, action = '', title = 'Time for Paracetamol', body = '1 tablet') => ({ action, notification: { title, body, data, close() {} } });
const VOICE = { type: 'dose', name: 'Paracetamol', dose: '1 tablet', afterFood: true };
const tests = []; const test = (n, f) => tests.push([n, f]);

test('a push shows the notification with the voice data attached and Taken / Snooze buttons', async () => {
  const w = boot(); await w.fire('push', pushEv({ title: 'Time for Paracetamol', body: '1 tablet', doseId: 'm1|t', profileId: 'p1', voice: VOICE }));
  assert.strictEqual(w.shown.length, 1); const n = w.shown[0];
  assert.strictEqual(n.title, 'Time for Paracetamol'); assert.deepStrictEqual(n.o.data.voice, VOICE);
  assert.strictEqual(JSON.stringify(n.o.actions.map(a => a.action)), '["taken","snooze"]');
});

test('a push while the app is on screen tells it to speak; a hidden page is not told', async () => {
  const vis = win(true), hid = win(false); const w = boot({ windows: [vis, hid] });
  await w.fire('push', pushEv({ title: 'T', doseId: 'm1|t', voice: VOICE }));
  assert.strictEqual(JSON.stringify(vis.messages.map(m => m.type)), '["push-received"]'); assert.strictEqual(hid.messages.length, 0);
});

test('tapping the notification with the app open: focus it and send the reminder card', async () => {
  const a = win(); const w = boot({ windows: [a] });
  await w.fire('notificationclick', clickEv({ doseId: 'm1|t', profileId: 'p1', voice: VOICE }));
  const m = a.messages.find(x => x.type === 'tap'); assert.ok(m);
  assert.strictEqual(m.tap.title, 'Time for Paracetamol'); assert.strictEqual(m.tap.body, '1 tablet'); assert.deepStrictEqual(m.tap.voice, VOICE);
  assert.strictEqual(a.focused, 1); assert.strictEqual(w.opened.length, 0);
});

test('tapping the notification with the app closed: open it with the reminder in the address', async () => {
  const w = boot(); await w.fire('notificationclick', clickEv({ doseId: 'm1|t', profileId: 'p1', voice: VOICE }));
  assert.strictEqual(w.opened.length, 1); assert.ok(w.opened[0].startsWith('/?tap='));
  const tap = JSON.parse(new URLSearchParams(w.opened[0].slice(2)).get('tap'));
  assert.strictEqual(tap.title, 'Time for Paracetamol'); assert.deepStrictEqual(tap.voice, VOICE);
});

test('Malayalam and special characters survive the trip through the address', async () => {
  const v = { type: 'dose', name: 'Metformin & "Co" \u0D2E\u0D30\u0D41\u0D28\u0D4D\u0D28\u0D4D', dose: '2 tablets' }; const w = boot();
  await w.fire('notificationclick', clickEv({ voice: v })); assert.deepStrictEqual(JSON.parse(new URLSearchParams(w.opened[0].slice(2)).get('tap')).voice, v);
});

test('a notification WITHOUT voice data still opens a card with its text (voice is null)', async () => {
  const w = boot(); await w.fire('notificationclick', clickEv({ profileId: 'c1' }, '', 'Amma missed a dose', 'Paracetamol was not marked as taken'));
  const tap = JSON.parse(new URLSearchParams(w.opened[0].slice(2)).get('tap')); assert.strictEqual(tap.title, 'Amma missed a dose'); assert.strictEqual(tap.voice, null);
  const a = win(); const w2 = boot({ windows: [a] }); await w2.fire('notificationclick', clickEv({ profileId: 'c1' }));
  assert.strictEqual(a.messages.find(m => m.type === 'tap').tap.voice, null); assert.strictEqual(a.focused, 1);
});

test('with several tabs open, the main page gets the card (not another test page)', async () => {
  const other = win(true, 'https://site.example/voice-test.html'), main = win(false, 'https://site.example/'); const w = boot({ windows: [other, main] });
  await w.fire('notificationclick', clickEv({ voice: VOICE }));
  assert.ok(main.messages.some(m => m.type === 'tap')); assert.ok(!other.messages.some(m => m.type === 'tap')); assert.strictEqual(main.focused, 1);
});

test('Taken and Snooze buttons record the answer and do not open anything', async () => {
  const a = win(); const w = boot({ windows: [a] });
  await w.fire('notificationclick', clickEv({ doseId: 'm1|t', profileId: 'p1', voice: VOICE }, 'taken'));
  assert.deepStrictEqual(w.fetched[0].body, { doseId: 'm1|t', profileId: 'p1', action: 'taken' });
  assert.ok(!a.messages.some(m => m.type === 'tap')); assert.strictEqual(a.focused, 0); assert.strictEqual(w.opened.length, 0);
});

test('the page can ask which service worker version is running', async () => {
  const w = boot(); const replies = [];
  await w.fire('message', { data: { type: 'version' }, source: { postMessage: m => replies.push(m) } });
  assert.strictEqual(replies.length, 1); assert.strictEqual(replies[0].type, 'version'); assert.ok(replies[0].version.length > 3);
});

test('when the browser rotates the subscription, the new one is sent to the server', async () => {
  const w = boot(); await w.fire('pushsubscriptionchange', { oldSubscription: { endpoint: 'https://old/endpoint' }, newSubscription: { toJSON: () => ({ endpoint: 'https://fresh/endpoint', keys: {} }) } });
  const call = w.fetched.find(f => f.u === '/api/resubscribe'); assert.ok(call); assert.strictEqual(call.body.oldEndpoint, 'https://old/endpoint'); assert.strictEqual(call.body.subscription.endpoint, 'https://fresh/endpoint');
  const w2 = boot(); await w2.fire('pushsubscriptionchange', { oldSubscription: { endpoint: 'https://old/endpoint' } });                 // no new subscription given: it subscribes itself
  assert.strictEqual(w2.fetched.find(f => f.u === '/api/resubscribe').body.subscription.endpoint, 'https://new/endpoint');
});

(async () => {
  let failed = 0;
  for (const [n, f] of tests) { try { await f(); console.log('  PASS  ' + n); } catch (e) { failed++; console.log('  FAIL  ' + n + '\n        ' + e.message); } }
  console.log(failed ? '\n' + failed + ' failed' : '\nAll ' + tests.length + ' tests passed'); process.exit(failed ? 1 : 0);
})();
