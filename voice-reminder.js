/* voice-reminder.js (MediMate, Member 1)
   Speaks reminders in Malayalam with the phone's own text-to-speech (Web Speech API).
   - Uses a Malayalam voice if the device has one; otherwise speaks English and tells you so.
   - Speaks slowly (elderly users) and twice.
   - Browsers only allow speech after the user has tapped something on the page once: call enable() from a button.
   - It can only speak while the app/page is open. A closed app gets the normal notification sound.
   The Malayalam wording below should be checked by a native speaker before the final demo. */
(function (root) {
  /* ---------- Wording ---------- */
  const NUMS = { 0.5: 'അര', 1: 'ഒരു', 1.5: 'ഒന്നര', 2: 'രണ്ട്', 2.5: 'രണ്ടര', 3: 'മൂന്ന്', 4: 'നാല്', 5: 'അഞ്ച്', 6: 'ആറ്', 7: 'ഏഴ്', 8: 'എട്ട്', 9: 'ഒൻപത്', 10: 'പത്ത്' };
  const UNITS = [
    [/^(tablets?|tabs?|pills?)$/i, 'ഗുളിക'], [/^capsules?$/i, 'ക്യാപ്സ്യൂൾ'], [/^(ml|millilit(?:er|re)s?)$/i, 'മില്ലിലിറ്റർ'],
    [/^drops?$/i, 'തുള്ളി'], [/^(tsp|teaspoons?)$/i, 'ടീസ്പൂൺ'], [/^(tbsp|tablespoons?)$/i, 'ടേബിൾസ്പൂൺ'],
    [/^units?$/i, 'യൂണിറ്റ്'], [/^puffs?$/i, 'പഫ്'], [/^mg$/i, 'മില്ലിഗ്രാം']
  ];

  // "1 tablet" -> "ഒരു ഗുളിക". Anything it does not understand is spoken as written.
  function doseMl(text) {
    const m = /^\s*(\d+(?:\.\d+)?|1\/2)\s*([a-zA-Z]+)\s*$/.exec(text || '');
    if (!m) return text || '';
    const n = m[1] === '1/2' ? 0.5 : Number(m[1]);
    const unit = UNITS.find(u => u[0].test(m[2]));
    if (!unit) return text;
    return (NUMS[n] || String(n)) + ' ' + unit[1];
  }

  const ML = {
    test: () => 'മെഡിമേറ്റ് ശബ്ദ ഓർമ്മപ്പെടുത്തൽ പ്രവർത്തിക്കുന്നു.',
    dose: v => v.name + ' കഴിക്കാനുള്ള സമയമായി.' + (v.dose ? ' ' + doseMl(v.dose) + '.' : '') + (v.afterFood ? ' ഭക്ഷണത്തിന് ശേഷം കഴിക്കുക.' : ''),
    meal: v => 'ഭക്ഷണ സമയമായി. ' + v.title + '.',
    exercise: v => 'വ്യായാമത്തിനുള്ള സമയമായി. ' + v.title + '.',
    expiring: v => v.name + ' എന്ന മരുന്നിന്റെ കാലാവധി ' + v.days + ' ദിവസത്തിനുള്ളിൽ കഴിയും.',
    today: v => v.name + ' എന്ന മരുന്നിന്റെ കാലാവധി ഇന്ന് കഴിയും.',
    expired: v => v.name + ' എന്ന മരുന്നിന്റെ കാലാവധി കഴിഞ്ഞു. ഉപയോഗിക്കരുത്.',
    low: v => v.name + ' തീരാറായി. പുതിയത് വാങ്ങാൻ സമയമായി.',
    out: v => v.name + ' തീർന്നു. പുതിയത് വാങ്ങണം.'
  };
  const EN = {
    test: () => 'MediMate voice reminders are working.',
    dose: v => 'Time to take ' + v.name + '.' + (v.dose ? ' ' + v.dose + '.' : '') + (v.afterFood ? ' Take it after food.' : ''),
    meal: v => 'Meal time. ' + v.title + '.',
    exercise: v => 'Time for exercise. ' + v.title + '.',
    expiring: v => v.name + ' expires in ' + v.days + ' days.',
    today: v => v.name + ' expires today.',
    expired: v => v.name + ' has expired. Do not use it.',
    low: v => v.name + ' is running low. Time to refill.',
    out: v => v.name + ' is finished. Time to buy more.'
  };
  const build = (v, lang = 'ml') => { const t = (lang === 'ml' ? ML : EN)[v && v.type]; return t ? t(v) : ''; };

  /* ---------- Speaking ---------- */
  function createVoice(env = {}) {
    const synth = env.synth || (typeof speechSynthesis !== 'undefined' ? speechSynthesis : null);
    const Utt = env.Utterance || (typeof SpeechSynthesisUtterance !== 'undefined' ? SpeechSynthesisUtterance : null);
    let storage = env.storage;
    if (storage === undefined) { try { storage = typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { storage = null; } }
    const get = k => { try { return storage ? storage.getItem(k) : null; } catch (e) { return null; } };
    const put = (k, val) => { try { if (storage) { if (val) storage.setItem(k, val); else storage.removeItem(k); } } catch (e) {} };
    const supported = !!(synth && Utt);
    const state = { rate: env.rate || 0.85, repeat: env.repeat || 2, startTimeout: env.startTimeout || 3000,
      preferred: get('mm_voice'),        // chosen by the user on the voice test page
      lastOk: get('mm_voice_ok'),        // the Malayalam voice that worked last time
      bad: new Set(),                    // voices that failed in this session
      onBlocked: null, blocked: [] };
    const isMl = v => /^ml([-_]|$)/i.test(v.lang || ''), isEn = v => /^en([-_]|$)/i.test(v.lang || '');
    const voices = () => (supported ? synth.getVoices() : []);

    // Voices load a moment after the page opens. Check every 50 ms (some phones never fire "voiceschanged") for at most 1.5 s.
    function ready(ms = 1500) {
      return new Promise(res => {
        if (!supported || voices().length) return res(voices());
        let done = false, iv = null;
        const finish = () => { if (!done) { done = true; clearInterval(iv); res(voices()); } };
        iv = setInterval(() => { if (voices().length) finish(); }, 50);
        if (synth.addEventListener) synth.addEventListener('voiceschanged', finish);
        setTimeout(finish, ms);
      });
    }

    // Voices to try, best first: the user's choice, the one that worked last time, then Malayalam voices (on-device first), then English.
    function candidates() {
      const all = voices().filter(v => !state.bad.has(v.name));
      const order = []; const push = v => { if (v && !order.includes(v)) order.push(v); };
      const byName = n => n && all.find(v => v.name === n);
      const localFirst = list => list.filter(v => v.localService).concat(list.filter(v => !v.localService));
      push(byName(state.preferred)); push(byName(state.lastOk));
      localFirst(all.filter(isMl)).forEach(push); localFirst(all.filter(isEn)).forEach(push);
      return order.map(v => ({ voice: v, ml: isMl(v), lang: isMl(v) ? 'ml-IN' : v.lang || 'en-US' }));
    }

    // Speak with one voice. Result: ok, blocked (needs a tap), cancelled, error (the voice reported a failure) or silent (it never started).
    function attempt(text, c) {
      return new Promise(resolve => {
        const t0 = Date.now(); let settled = false, startMs = null, ended = 0, watch = null, hard = null;
        const finish = r => { if (settled) return; settled = true; clearTimeout(watch); clearTimeout(hard); resolve({ ...r, startMs }); };
        for (let i = 0; i < state.repeat; i++) {           // all repeats are queued at once, so there is no pause between them
          const u = new Utt(text); u.lang = c.lang; if (c.voice) u.voice = c.voice; u.rate = state.rate; u.volume = 1;
          if (i === 0) u.onstart = () => { startMs = Date.now() - t0; clearTimeout(watch); };
          u.onend = () => { ended++; if (ended === state.repeat) finish({ result: 'ok' }); };
          u.onerror = e => { const code = e && e.error; finish({ result: code === 'not-allowed' ? 'blocked' : (code === 'canceled' || code === 'interrupted') ? 'cancelled' : 'error', code }); };
          synth.speak(u);
        }
        // A voice that is listed but has no voice data installed stays silent: give up on it after a few seconds
        watch = setTimeout(() => { if (startMs === null && !synth.speaking) { try { synth.cancel(); } catch (e) {} finish({ result: 'silent' }); } }, state.startTimeout);
        hard = setTimeout(() => finish({ result: 'ok' }), 20000);                          // some browsers never report the end
      });
    }

    async function announce(v, o = {}) {
      if (!supported) return { spoken: false, reason: 'unsupported' };
      await ready();
      const list = candidates(); if (!list.length) list.push({ voice: null, ml: false, lang: 'en-US' });   // no voices listed: use the default
      const tried = []; let lastText = '';
      for (const c of list.slice(0, 4)) {
        const text = build(v, c.ml ? 'ml' : 'en'); if (!text) return { spoken: false, reason: 'nothing to say' };
        lastText = text;
        const r = await attempt(text, c);
        if (r.result === 'blocked') {
          if (o.queue !== false) { state.blocked.push(v); if (state.onBlocked) state.onBlocked(v); }
          return { spoken: false, reason: 'blocked', text };
        }
        if (r.result === 'cancelled') return { spoken: false, reason: 'cancelled', text };
        if (r.result === 'ok') {
          if (c.voice && c.ml) { state.lastOk = c.voice.name; put('mm_voice_ok', c.voice.name); }      // remember the Malayalam voice that works
          return { spoken: true, language: c.ml ? 'ml' : 'en', text, voice: c.voice ? c.voice.name : null, local: c.voice ? !!c.voice.localService : null, startMs: r.startMs, tried };
        }
        if (c.voice) state.bad.add(c.voice.name); tried.push((c.voice ? c.voice.name : 'default') + ' (' + (r.code || r.result) + ')');
      }
      return { spoken: false, reason: 'error', text: lastText, tried };
    }

    return {
      announce,
      ready,
      supported,
      // Call from a button tap: it unlocks speech and plays anything that was blocked earlier.
      async enable() {
        const first = await announce({ type: 'test' });
        if (first.spoken) { const q = state.blocked.splice(0); for (const v of q) await announce(v); }
        return first;
      },
      stop() { if (supported) synth.cancel(); },
      setVoice(name) { state.preferred = name || null; put('mm_voice', name || null); },
      preferredVoice() { return state.preferred; },
      setRate(r) { state.rate = Number(r) || 0.85; },
      onBlocked(fn) { state.onBlocked = fn; },
      status() {
        const c = supported ? candidates()[0] : null;
        return { supported, voices: voices().length, malayalam: !!(c && c.ml), voice: c ? c.voice.name : null, local: c ? !!c.voice.localService : null, waiting: state.blocked.length };
      },
      listVoices() { return voices().map(v => ({ name: v.name, lang: v.lang, local: !!v.localService })).sort((a, b) => (isMl(b) - isMl(a)) || a.name.localeCompare(b.name)); }
    };
  }

  const api = { createVoice, build, doseMl };
  root.MediMateVoice = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
