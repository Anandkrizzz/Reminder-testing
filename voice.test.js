/* Run:  node test/voice.test.js */
const assert = require('assert');
const { createVoice, build, doseMl } = require('../public/voice-reminder.js');
const fakeStore = () => ({ d: {}, getItem(k) { return k in this.d ? this.d[k] : null; }, setItem(k, v) { this.d[k] = v; }, removeItem(k) { delete this.d[k]; } });
const cv = o => createVoice({ storage: fakeStore(), startTimeout: 80, ...o });

class U { constructor(t) { this.text = t; } }
function fakeSynth({ voices = [], late = false, block = false } = {}) {
  const listeners = {}; let list = late ? [] : voices;
  const s = { spoken: [], block, getVoices: () => list, cancelled: 0, cancel() { s.cancelled++; },
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    speak(u) { s.spoken.push(u); const name = u.voice && u.voice.name;
      setTimeout(() => {
        if (s.block) return u.onerror({ error: 'not-allowed' });
        if (s.interrupt) return u.onerror({ error: 'interrupted' });
        if ((s.failVoices || []).includes(name)) return u.onerror({ error: 'synthesis-failed' });
        if ((s.silentVoices || []).includes(name)) return;                         // listed, but never starts (no voice data installed)
        if (u.onstart) u.onstart(); setTimeout(() => u.onend(), s.speakMs || 0);
      }, 0); },
    release() { list = voices; (listeners.voiceschanged || []).forEach(f => f()); } };
  return s;
}
const ml = { name: 'Google Malayalam', lang: 'ml-IN' }, en = { name: 'Google US English', lang: 'en-US' };
const tests = []; const test = (n, f) => tests.push([n, f]);

test('doses are turned into Malayalam words', () => {
  assert.strictEqual(doseMl('1 tablet'), 'ഒരു ഗുളിക'); assert.strictEqual(doseMl('2 tablets'), 'രണ്ട് ഗുളിക');
  assert.strictEqual(doseMl('1/2 tablet'), 'അര ഗുളിക'); assert.strictEqual(doseMl('1.5 tablets'), 'ഒന്നര ഗുളിക');
  assert.strictEqual(doseMl('5 ml'), 'അഞ്ച് മില്ലിലിറ്റർ'); assert.strictEqual(doseMl('1 capsule'), 'ഒരു ക്യാപ്സ്യൂൾ');
  assert.strictEqual(doseMl('15 ml'), '15 മില്ലിലിറ്റർ');                      // numbers above 10 stay as digits
  assert.strictEqual(doseMl('after lunch'), 'after lunch'); assert.strictEqual(doseMl(''), '');   // unknown text is spoken as written
});

test('sentences: dose, after food, meal, exercise, expiry, stock (Malayalam and English)', () => {
  assert.strictEqual(build({ type: 'dose', name: 'Paracetamol', dose: '1 tablet', afterFood: true }), 'Paracetamol കഴിക്കാനുള്ള സമയമായി. ഒരു ഗുളിക. ഭക്ഷണത്തിന് ശേഷം കഴിക്കുക.');
  assert.strictEqual(build({ type: 'dose', name: 'Paracetamol', dose: '1 tablet' }), 'Paracetamol കഴിക്കാനുള്ള സമയമായി. ഒരു ഗുളിക.');
  assert.strictEqual(build({ type: 'dose', name: 'Paracetamol', dose: '1 tablet', afterFood: true }, 'en'), 'Time to take Paracetamol. 1 tablet. Take it after food.');
  assert.ok(build({ type: 'meal', title: 'Breakfast' }).includes('ഭക്ഷണ സമയമായി')); assert.ok(build({ type: 'exercise', title: 'Walk' }).includes('വ്യായാമ'));
  assert.ok(build({ type: 'expiring', name: 'Vitamin D', days: 5 }).includes('5 ദിവസത്തിനുള്ളിൽ'));
  for (const t of ['today', 'expired', 'low', 'out', 'test']) assert.ok(build({ type: t, name: 'X' }).length > 5, t);
  assert.strictEqual(build({ type: 'unknown' }), '');
});

test('uses the Malayalam voice, slowly, twice', async () => {
  const synth = fakeSynth({ voices: [en, ml] }); const v = cv({ synth, Utterance: U });
  const r = await v.announce({ type: 'dose', name: 'Paracetamol', dose: '1 tablet' });
  assert.strictEqual(r.spoken, true); assert.strictEqual(r.language, 'ml'); assert.strictEqual(r.voice, 'Google Malayalam');
  assert.strictEqual(synth.spoken.length, 2); assert.strictEqual(synth.spoken[0].lang, 'ml-IN'); assert.strictEqual(synth.spoken[0].rate, 0.85);
  assert.ok(synth.spoken[0].text.includes('കഴിക്കാനുള്ള'));
  assert.deepStrictEqual(v.status(), { supported: true, voices: 2, malayalam: true, voice: 'Google Malayalam', local: false, waiting: 0 });
});

test('accepts the ml_IN spelling used by some phones', async () => {
  const v = cv({ synth: fakeSynth({ voices: [{ name: 'Android ml', lang: 'ml_IN' }] }), Utterance: U }); assert.strictEqual(v.status().malayalam, true);
});

test('no Malayalam voice: speaks English and says so', async () => {
  const synth = fakeSynth({ voices: [en] }); const v = cv({ synth, Utterance: U });
  const r = await v.announce({ type: 'dose', name: 'Paracetamol', dose: '1 tablet' });
  assert.strictEqual(r.language, 'en'); assert.strictEqual(r.text, 'Time to take Paracetamol. 1 tablet.'); assert.strictEqual(v.status().malayalam, false);
});

test('voices that load late are waited for', async () => {
  const synth = fakeSynth({ voices: [ml], late: true }); const v = cv({ synth, Utterance: U });
  const p = v.announce({ type: 'test' }); setTimeout(() => synth.release(), 20); const r = await p; assert.strictEqual(r.language, 'ml');
});

test('a voice picked by name overrides the automatic choice', async () => {
  const synth = fakeSynth({ voices: [en, ml] }); const v = cv({ synth, Utterance: U });
  v.setVoice('Google US English'); const r = await v.announce({ type: 'test' }); assert.strictEqual(r.language, 'en'); assert.strictEqual(synth.spoken[0].voice.name, 'Google US English');
});

test('speech blocked before the user taps: reminder is kept and played after enable()', async () => {
  const synth = fakeSynth({ voices: [ml], block: true }); const v = cv({ synth, Utterance: U }); let told = null; v.onBlocked(x => { told = x; });
  const r = await v.announce({ type: 'dose', name: 'Paracetamol', dose: '1 tablet' });
  assert.strictEqual(r.reason, 'blocked'); assert.strictEqual(synth.spoken.length, 2); assert.strictEqual(told.name, 'Paracetamol');   // both repeats were queued, both were blocked, one reminder is kept assert.strictEqual(v.status().waiting, 1);
  synth.block = false; synth.spoken.length = 0; const e = await v.enable();          // the user taps the button
  assert.strictEqual(e.spoken, true); assert.strictEqual(v.status().waiting, 0);
  assert.ok(synth.spoken.some(u => u.text.includes('Paracetamol')));                   // the missed reminder is spoken too
});

test('announce with queue:false does not store a blocked reminder (the tap screen handles it)', async () => {
  const synth = fakeSynth({ voices: [ml], block: true }); const v = cv({ synth, Utterance: U }); let told = 0; v.onBlocked(() => { told++; });
  const r = await v.announce({ type: 'dose', name: 'X', dose: '1 tablet' }, { queue: false });
  assert.strictEqual(r.reason, 'blocked'); assert.strictEqual(told, 0); assert.strictEqual(v.status().waiting, 0);
  synth.block = false; assert.strictEqual((await v.announce({ type: 'dose', name: 'X', dose: '1 tablet' }, { queue: false })).spoken, true);   // after a tap it works
});

test('an on-device Malayalam voice is preferred over an online one (no network wait before the first word)', async () => {
  const online = { name: 'Online Malayalam', lang: 'ml-IN', localService: false }, local = { name: 'Phone Malayalam', lang: 'ml-IN', localService: true };
  const v = cv({ synth: fakeSynth({ voices: [online, local] }), Utterance: U }); const r = await v.announce({ type: 'test' });
  assert.strictEqual(r.voice, 'Phone Malayalam'); assert.strictEqual(r.local, true);
  assert.strictEqual(cv({ synth: fakeSynth({ voices: [online] }), Utterance: U }).status().local, false);     // only an online one: still used
});

test('the repeat is queued at once, not after the first one ends', async () => {
  const synth = fakeSynth({ voices: [ml] }); synth.speakMs = 60; const v = cv({ synth, Utterance: U });
  const p = v.announce({ type: 'test' }); await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(synth.spoken.length, 2);                                       // both are already queued while the first is still speaking
  const r = await p; assert.strictEqual(r.spoken, true); assert.ok(r.startMs !== null && r.startMs >= 0);
});

test('voices are found by polling even when the phone never fires "voiceschanged"', async () => {
  const synth = fakeSynth({ voices: [ml], late: true }); const v = cv({ synth, Utterance: U });
  const t0 = Date.now(); const p = v.announce({ type: 'test' }); setTimeout(() => { synth.getVoices = () => [ml]; }, 120);   // no event is fired
  const r = await p; assert.strictEqual(r.language, 'ml'); assert.ok(Date.now() - t0 < 600, 'took ' + (Date.now() - t0) + ' ms');
});

test('a voice that reports a failure is skipped, the next Malayalam voice is used and remembered', async () => {
  const bad = { name: 'Broken local', lang: 'ml-IN', localService: true }, good = { name: 'Good online', lang: 'ml-IN', localService: false }, st = fakeStore();
  const s1 = fakeSynth({ voices: [bad, good] }); s1.failVoices = ['Broken local'];
  const r = await createVoice({ synth: s1, Utterance: U, storage: st, startTimeout: 80 }).announce({ type: 'test' });
  assert.strictEqual(r.spoken, true); assert.strictEqual(r.voice, 'Good online'); assert.strictEqual(r.language, 'ml'); assert.deepStrictEqual(r.tried, ['Broken local (synthesis-failed)']);
  assert.strictEqual(st.d.mm_voice_ok, 'Good online');
  const s2 = fakeSynth({ voices: [bad, good] }); s2.failVoices = ['Broken local'];                          // next visit: the working voice goes first
  const r2 = await createVoice({ synth: s2, Utterance: U, storage: st, startTimeout: 80 }).announce({ type: 'test' });
  assert.strictEqual(s2.spoken[0].voice.name, 'Good online'); assert.deepStrictEqual(r2.tried, []);
});

test('a listed voice that stays silent is skipped after the start timeout', async () => {
  const silent = { name: 'Silent local', lang: 'ml-IN', localService: true }, good = { name: 'Good online', lang: 'ml-IN' };
  const synth = fakeSynth({ voices: [silent, good] }); synth.silentVoices = ['Silent local']; const t0 = Date.now();
  const r = await cv({ synth, Utterance: U }).announce({ type: 'test' });
  assert.strictEqual(r.voice, 'Good online'); assert.deepStrictEqual(r.tried, ['Silent local (silent)']); assert.ok(synth.cancelled >= 1); assert.ok(Date.now() - t0 < 1000);
});

test('if every Malayalam voice fails, English is spoken', async () => {
  const bad = { name: 'Broken', lang: 'ml-IN' }, synth = fakeSynth({ voices: [bad, en] }); synth.failVoices = ['Broken'];
  const r = await cv({ synth, Utterance: U }).announce({ type: 'dose', name: 'Paracetamol', dose: '1 tablet' });
  assert.strictEqual(r.spoken, true); assert.strictEqual(r.language, 'en'); assert.strictEqual(r.text, 'Time to take Paracetamol. 1 tablet.');
});

test('if every voice fails it says so instead of hanging', async () => {
  const bad = { name: 'Broken', lang: 'ml-IN' }, synth = fakeSynth({ voices: [bad] }); synth.failVoices = ['Broken'];
  const r = await cv({ synth, Utterance: U }).announce({ type: 'test' }); assert.strictEqual(r.spoken, false); assert.strictEqual(r.reason, 'error'); assert.strictEqual(r.tried.length, 1);
});

test('a voice chosen by the user is remembered between visits', async () => {
  const st = fakeStore(), synth = () => fakeSynth({ voices: [en, ml] });
  createVoice({ synth: synth(), Utterance: U, storage: st }).setVoice('Google US English');
  const v2 = createVoice({ synth: synth(), Utterance: U, storage: st }); assert.strictEqual(v2.preferredVoice(), 'Google US English'); assert.strictEqual(v2.status().voice, 'Google US English');
  v2.setVoice(''); assert.strictEqual(createVoice({ synth: synth(), Utterance: U, storage: st }).status().voice, 'Google Malayalam');     // back to automatic
});

test('speech that was cancelled by something else is not treated as a broken voice', async () => {
  const synth = fakeSynth({ voices: [ml, en] }); synth.interrupt = true; const r = await cv({ synth, Utterance: U }).announce({ type: 'test' });
  assert.strictEqual(r.spoken, false); assert.strictEqual(r.reason, 'cancelled'); assert.strictEqual(synth.spoken.length, 2);               // no other voice was tried
});

test('browsers without speech support fail quietly', async () => {
  const v = cv({ synth: null, Utterance: null }); assert.strictEqual(v.supported, false);
  assert.deepStrictEqual(await v.announce({ type: 'test' }), { spoken: false, reason: 'unsupported' }); assert.strictEqual(v.status().supported, false);
});

(async () => {
  let failed = 0;
  for (const [n, f] of tests) { try { await f(); console.log('  PASS  ' + n); } catch (e) { failed++; console.log('  FAIL  ' + n + '\n        ' + e.message); } }
  console.log(failed ? '\n' + failed + ' failed' : '\nAll ' + tests.length + ' tests passed'); process.exit(failed ? 1 : 0);
})();
