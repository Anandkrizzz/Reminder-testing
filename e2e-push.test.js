/* Run:  node test/e2e-push.test.js
   A fake push service checks what the server really sends, the way a browser's push service and the phone would:
   the VAPID signature, the headers and the encrypted payload (RFC 8291) are verified and decrypted with the device's own keys. */
process.env.TZ = 'UTC';
const assert = require('assert'), crypto = require('crypto'), http = require('http');
const webpush = require('web-push');
const { createService, createServer } = require('../push-server.js');

const b64u = b => Buffer.from(b).toString('base64url'), fromB64u = s => Buffer.from(s, 'base64url');
const VAPID = webpush.generateVAPIDKeys(); webpush.setVapidDetails('mailto:medimate@example.com', VAPID.publicKey, VAPID.privateKey);

function newDevice() { const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); return { ecdh, publicKey: ecdh.getPublicKey(), auth: crypto.randomBytes(16) }; }
function decrypt(body, ua) {                                   // RFC 8291 aes128gcm, single record
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), cipher = body.subarray(21 + idlen);
  const secret = ua.ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, ua.auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.publicKey, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  let end = plain.length; while (end > 0 && plain[end - 1] === 0) end--;
  assert.strictEqual(plain[end - 1], 2, 'missing end-of-record marker'); return plain.subarray(0, end - 1).toString();
}
function verifyVapid(header, audience) {
  const m = /^vapid t=([^,\s]+),\s*k=(\S+)$/.exec(header || ''); assert.ok(m, 'Authorization header: ' + header);
  const [h, p, s] = m[1].split('.'); assert.strictEqual(m[2], VAPID.publicKey, 'wrong public key');
  const claims = JSON.parse(fromB64u(p)); const left = claims.exp - Date.now() / 1000;
  assert.strictEqual(claims.aud, audience); assert.ok(left > 0 && left <= 86400, 'exp must be within 24 hours'); assert.ok(/^(mailto:|https:)/.test(claims.sub));
  const pub = fromB64u(m[2]); const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' }, fromB64u(s)), 'VAPID signature does not verify');
}
function mockPushService(statusFor) {
  const got = []; const srv = http.createServer((req, res) => { const c = []; req.on('data', x => c.push(x)); req.on('end', () => { got.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(c) }); const code = statusFor(got.length, got[got.length - 1]); res.writeHead(code); res.end(); }); });
  return { srv, got, start: () => new Promise(r => srv.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + srv.address().port))) };
}
// Same bytes webpush.sendNotification would send, but to the fake push service over http
const transport = async (sub, payload, options) => {
  const d = webpush.generateRequestDetails(sub, payload, options); delete d.headers['Content-Length'];
  const r = await fetch(sub.endpoint, { method: 'POST', headers: d.headers, body: d.body });
  if (r.status < 200 || r.status > 299) { const e = new Error('push service answered ' + r.status); e.statusCode = r.status; throw e; }
};
async function setup(statusFor, extra = {}) {
  const push = mockPushService(statusFor); const base = await push.start(); const ua = newDevice(); let t = new Date('2026-11-26T08:00:30.000Z').getTime();
  const svc = createService({ now: () => new Date(t), send: transport, ...extra });
  const sub = { endpoint: base + '/push/device-1', keys: { p256dh: b64u(ua.publicKey), auth: b64u(ua.auth) } };
  svc.registerProfile('p1', { name: 'Amma', familyId: 'f', role: 'elder' }); svc.subscribe('p1', 0, sub);
  svc.setMedicines('p1', 0, [{ id: 'm1', name: 'Paracetamol', dose: '1 tablet', times: ['08:00'], startDate: '2026-11-26', days: 1, afterFood: true }], 30);
  return { push, base, ua, svc, advance: ms => { t += ms; } };
}
const tests = []; const test = (n, f) => tests.push([n, f]);

test('the server sends a signed, encrypted Web Push message that the device can read', async () => {
  const { push, base, ua, svc } = await setup(() => 201); await svc.checkDue();
  assert.strictEqual(push.got.length, 1); const r = push.got[0];
  assert.strictEqual(r.method, 'POST'); assert.strictEqual(r.url, '/push/device-1');
  assert.strictEqual(r.headers.ttl, '3600'); assert.strictEqual(r.headers.urgency, 'high'); assert.strictEqual(r.headers['content-encoding'], 'aes128gcm');
  verifyVapid(r.headers.authorization, base);
  const msg = JSON.parse(decrypt(r.body, ua));
  assert.strictEqual(msg.title, 'Time for Paracetamol'); assert.strictEqual(msg.body, '1 tablet'); assert.deepStrictEqual(msg.voice, { type: 'dose', name: 'Paracetamol', dose: '1 tablet', afterFood: true });
  assert.ok(msg.doseId.startsWith('m1|')); assert.strictEqual(svc.state().log[0].ok, true); push.srv.close();
});

test('a message cannot be read by a different device (it is encrypted for one device only)', async () => {
  const { push, svc } = await setup(() => 201); await svc.checkDue();
  assert.throws(() => decrypt(push.got[0].body, newDevice())); push.srv.close();
});

test('if the push service is briefly down, the reminder is retried and still delivered', async () => {
  const { push, ua, svc, advance } = await setup(n => (n <= 2 ? 503 : 201));
  await svc.checkDue(); assert.strictEqual(svc.state().log.filter(l => !l.ok).length, 1);                  // first attempt failed (503)
  await svc.checkDue(); assert.strictEqual(push.got.length, 1);                                              // not retried instantly (waits 30 s)
  advance(31000); await svc.checkDue(); assert.strictEqual(push.got.length, 2);                              // second attempt fails (503)
  advance(61000); await svc.checkDue(); assert.strictEqual(push.got.length, 3);                              // third attempt succeeds
  assert.strictEqual(JSON.parse(decrypt(push.got[2].body, ua)).title, 'Time for Paracetamol');
  advance(15000); await svc.checkDue(); assert.strictEqual(push.got.length, 3);                              // and it is not sent again
  push.srv.close();
});

test('a push service that rejects the "high" urgency (400) gets a second try with normal urgency', async () => {
  const { push, ua, svc } = await setup((n, req) => (req.headers.urgency === 'high' ? 400 : 201)); await svc.checkDue();
  assert.strictEqual(push.got.length, 2); assert.strictEqual(push.got[1].headers.urgency, 'normal'); assert.strictEqual(JSON.parse(decrypt(push.got[1].body, ua)).title, 'Time for Paracetamol');
  push.srv.close();
});

test('a rejected server key (403) is explained in the log, and a gone device (410) is forgotten', async () => {
  const a = await setup(() => 403); await a.svc.checkDue();
  const bad = a.svc.state().log.find(l => !l.ok); assert.strictEqual(bad.status, 403); assert.ok(bad.message.includes('vapid.json')); assert.ok(bad.message.includes('registers again')); a.push.srv.close();
  const b = await setup(() => 410); await b.svc.checkDue(); assert.strictEqual(b.svc.state().subs.p1.length, 0); b.push.srv.close();
});

test('a notification rotated by the browser can be replaced with /api/resubscribe', async () => {
  const { push, base, svc } = await setup(() => 201); const server = createServer(svc, VAPID.publicKey); await new Promise(r => server.listen(0, r));
  const url = 'http://localhost:' + server.address().port; const ua2 = newDevice();
  const fresh = { endpoint: base + '/push/device-2', keys: { p256dh: b64u(ua2.publicKey), auth: b64u(ua2.auth) } };
  const post = (p, b) => fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  assert.strictEqual((await post('/api/resubscribe', { oldEndpoint: base + '/push/unknown', subscription: fresh })).replaced, false);
  assert.strictEqual((await post('/api/resubscribe', { oldEndpoint: base + '/push/device-1', subscription: fresh })).replaced, true);
  assert.deepStrictEqual(svc.state().subs.p1.map(s => s.endpoint), [base + '/push/device-2']); server.close(); push.srv.close();
});

(async () => {
  let failed = 0;
  for (const [n, f] of tests) { try { await f(); console.log('  PASS  ' + n); } catch (e) { failed++; console.log('  FAIL  ' + n + '\n        ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n        ')); } }
  console.log(failed ? '\n' + failed + ' failed' : '\nAll ' + tests.length + ' tests passed'); process.exit(failed ? 1 : 0);
})();
