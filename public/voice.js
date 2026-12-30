/* Narration engine for Boardy.
 * Two engines, both generated on this computer by the app's server (/api/tts): Kokoro, and Maya 2 (natural Hindi,
 * for Hinglish; voices my_…). There is no fallback voice: if the chosen engine is not ready or fails, the line is
 * silent (the lesson keeps its pace) and the status says why.
 * prepare(text) starts synthesis early so audio is ready when the pen reaches that step.
 * play(handle) resolves when audio starts, with {duration, done} so the caller can pace typing and drawing.
 */
window.Voice = (() => {
  'use strict';
  let cfg = { mode: 'kokoro', voice: 'my_vrinda', engine: 'server' };
  // Lesson speed: at 1× Kokoro speaks at BASE_SPEED. A faster lesson speeds the voice up: a new line is made at
  // BASE_SPEED × rate (Kokoro's own pace sounds most natural); a line made at another rate, a Maya line (one speed only),
  // or a sentence the speed changes in the middle of is time-stretched (pitch kept) so it plays at that rate.
  // A slower lesson never slows the voice (drawn-out speech sounds mechanical): the teacher talks at the natural pace
  // and the lesson clock gives the extra time to the pen and the pauses, so `rate` here is never below 1.
  const BASE_SPEED = 0.85;
  let rate = 1;
  let serverState = 'unknown';         // unknown | loading | ready | unavailable
  let ctx = null, current = null, epoch = 0, speakingNow = false, lastSource = '';
  const cache = new Map(), listeners = new Set();
  let status = { state: 'idle', text: '' };
  let failStreak = 0, narrErr = false;   // lines in a row that failed to synthesize; narrErr: the status shows that failure
  // pause: the learner froze the lesson. Audio is suspended, and every timer below counts only unpaused time.
  let paused = false, resumeWaiters = [];
  const whenResumed = () => paused ? new Promise(r => resumeWaiters.push(r)) : Promise.resolve();
  function activeTimeout(ms, fn) {
    let left = ms, last = performance.now();
    const id = setInterval(() => { const now = performance.now(); if (!paused) left -= now - last; last = now; if (left <= 0) { clearInterval(id); fn(); } }, 100);
  }
  const log = (...a) => { try { window.wbtLog && window.wbtLog('voice', ...a); } catch {} };
  const setStatus = (state, text = '') => { status = { state, text }; listeners.forEach(f => { try { f(status); } catch {} }); };

  function speakable(t) {
    return String(t)
      .replace(/\p{Extended_Pictographic}/gu, '')
      .replace(/[*_`#>]/g, '')
      .replace(/\s*(→|->|⟶)\s*/g, ' to ').replace(/\s*(←|<-)\s*/g, ' from ')
      .replace(/×/g, ' times ').replace(/÷/g, ' divided by ').replace(/≈/g, ' about ').replace(/≠/g, ' not equal to ')
      .replace(/≤/g, ' at most ').replace(/≥/g, ' at least ').replace(/±/g, ' plus or minus ').replace(/√/g, ' square root of ')
      .replace(/σ/g, 'sigma').replace(/η/g, 'eta').replace(/λ/g, 'lambda').replace(/θ/g, 'theta').replace(/α/g, 'alpha')
      .replace(/β/g, 'beta').replace(/μ/g, 'mu').replace(/π/g, 'pi').replace(/Δ/g, 'delta').replace(/∇/g, 'gradient of ').replace(/[Σ∑]/g, 'sum')
      .replace(/²/g, ' squared').replace(/³/g, ' cubed')
      .replace(/\s+/g, ' ').trim();
  }
  // Safari can hand a page a dead audio context (state 'suspended', or its own 'interrupted'), notably after a
  // reload. Anything started on it plays silently. So: rebuild it inside a user gesture, and check before playing.
  function newCtx() {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    if (ctx) { log('audio context rebuilt (was ' + ctx.state + ')'); try { ctx.close(); } catch {} }
    ctx = new AC(); return ctx;
  }
  // resume() settles a moment later: until then the context still reads 'suspended' and must not be taken for dead
  function resumeCtx(c) {
    c._resuming = true;
    c.resume().catch(() => {}).finally(() => { c._resuming = false; });
  }
  function ensureCtx() {
    if (!ctx || ctx.state === 'closed') newCtx();
    if (ctx && ctx.state !== 'running' && !paused && !ctx._resuming) resumeCtx(ctx);
    return ctx;
  }
  // inside a click or key press (the only moment Safari lets audio start)? Without the API, assume so.
  const inGesture = () => !navigator.userActivation || navigator.userActivation.isActive;
  // called from a click / key press, and also from code that runs later (a side answer taking over): only a real
  // gesture may replace a stuck context, since a context made outside one is born suspended and stays silent
  function unlockAudio() {
    if (paused) return;   // a click while paused must not restart the audio
    if (!inGesture()) { ensureCtx(); return; }
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed' && ctx._gestured && !ctx._resuming) newCtx();   // a resume in an earlier gesture didn't take
    const c = ensureCtx(); if (!c) return;
    c._gestured = true;
    try { const s = c.createBufferSource(); s.buffer = c.createBuffer(1, 1, 22050); s.connect(c.destination); s.start(0); } catch {}
  }
  // wait briefly for the context to run; false means sound would be silent
  async function running(c) {
    if (c.state === 'running') return true;
    try { await Promise.race([c.resume(), new Promise(r => setTimeout(r, 700))]); } catch {}
    return c.state === 'running';
  }
  // ---------- Kokoro on this computer (the app's server, /api/tts). There is no other voice: no fallback. ----------
  let polling = false;
  async function checkServer() {
    if (polling) return; polling = true;
    try {
      for (let i = 0; i < 900; i++) {
        const r = await fetch('/api/tts/status?voice=' + encodeURIComponent(cfg.voice), { signal: AbortSignal.timeout(15000) }); const j = await r.json();   // a hung check fails, so the next one can run
        if (j.state === 'ready') { serverState = 'ready'; failStreak = 0; narrErr = false; setStatus('ready', ''); break; }   // a healthy server check also clears a narration error
        if (j.state === 'unavailable' || j.state === 'error') {
          serverState = 'unavailable'; log('server voice unavailable:', j.error);
          if (cfg.mode === 'kokoro') setStatus('error', isMaya()
            ? (j.state === 'unavailable' ? 'Maya is not installed on this computer (see the README, "Natural Hindi voice"). The lesson goes on without sound.' : 'Maya failed (' + (j.error || 'unknown error') + '). The lesson goes on without sound.')
            : j.state === 'unavailable'
            ? 'Kokoro is not installed: run npm install in the project folder, then restart the server. The lesson goes on without sound.'
            : 'Kokoro failed to load on this computer (' + (j.error || 'unknown error') + '). Restart the server to try again.');
          break;
        }
        serverState = 'loading';
        setStatus('loading', j.progress ? `Preparing the voice on this computer ${j.progress}% (first time only)` : 'Preparing the voice on this computer…');
        await new Promise(r2 => setTimeout(r2, 1000));
      }
    } catch (e) { log('status check failed', String(e)); serverState = 'unavailable'; if (cfg.mode === 'kokoro') setStatus('error', 'Could not check the voice on this computer (' + (e.message || e) + '). The lesson goes on without sound.'); }
    polling = false;
  }
  async function synth(text, speed, voice) {
    const r = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice, speed }) });
    if (r.status === 501) { if (engine(voice) === engine()) { serverState = 'unavailable'; checkServer(); } throw new Error(engine(voice) + ' is not available on the server'); }
    if (!r.ok) { let why = ''; try { why = ((await r.json()).error || {}).message || ''; } catch {} throw new Error('server voice error ' + r.status + (why ? ': ' + why : '')); }
    const genMs = Number(r.headers.get('X-Gen-Ms') || 0);
    const arr = await r.arrayBuffer();
    const c = ensureCtx();
    const buf = await new Promise((res, rej) => { const p = c.decodeAudioData(arr, res, rej); if (p && p.catch) p.catch(rej); });
    if (genMs && buf.duration > 0.8) log(engine(voice) + ' generated', buf.duration.toFixed(1) + 's audio in', (genMs / 1000).toFixed(1) + 's');
    return { buf, genMs };
  }
  // resolves to {buf, g, genMs}: g is the lesson rate the audio was made for (its length at 1× is buf.duration × g),
  // genMs how long the server took to make it
  function synthKokoro(text, voice = cfg.voice) {
    const speed = isMaya(voice) ? 1 : Math.round(Math.min(2, Math.max(0.5, BASE_SPEED * rate)) * 1000) / 1000;   // the server's range
    const g = isMaya(voice) ? 1 : speed / BASE_SPEED;
    const key = `${voice}|${speed}|${text}`;
    if (cache.has(key)) return cache.get(key);
    const p = synth(text, speed, voice).then(r => ({ ...r, g }));
    p.catch(() => cache.delete(key));
    cache.set(key, p);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return p;
  }
  // WSOLA time-stretch: play buf `factor`× faster (factor < 1 slower) without changing its pitch. Each 32 ms frame is
  // taken near where it should be, at the offset that lines up best with where the previous frame would carry on.
  const stretched = new WeakMap();
  function stretchBuf(buf, factor) {
    if (Math.abs(factor - 1) < 0.01) return buf;
    const key = Math.round(factor * 1000);
    let m = stretched.get(buf); if (!m) stretched.set(buf, m = new Map());
    if (m.has(key)) return m.get(key);
    const sr = buf.sampleRate, N = Math.round(sr * 0.032) & ~1, Hs = N >> 1, Ha = Hs * factor, tol = Math.round(sr * 0.008);
    const inLen = buf.length, outLen = Math.max(1, Math.ceil(inLen / factor));
    const out = new AudioBuffer({ numberOfChannels: buf.numberOfChannels, length: outLen, sampleRate: sr });
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const x = buf.getChannelData(0), last = Math.max(0, inLen - N);
    const chans = Array.from({ length: buf.numberOfChannels }, (_, k) => [buf.getChannelData(k), out.getChannelData(k)]);
    let prev = 0;
    for (let k = 0, o = 0; o < outLen; k++, o += Hs) {
      let pos = Math.min(last, Math.round(k * Ha));
      if (k > 0) {
        const nat = prev + Hs, lo = Math.max(0, pos - tol), hi = Math.min(last, pos + tol), n = Math.min(N, inLen - nat);
        let best = -Infinity;
        for (let d = lo; d <= hi; d += 2) { let s = 0; for (let i = 0; i < n; i += 4) s += x[d + i] * x[nat + i]; if (s > best) { best = s; pos = d; } }
      }
      const n = Math.min(N, outLen - o, inLen - pos);
      for (const [src, dst] of chans) for (let i = 0; i < n; i++) dst[o + i] += win[i] * src[pos + i];
      prev = pos;
    }
    m.set(key, out);
    return out;
  }
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { timeout: true })), ms))]);
  // a line that cannot be spoken: no other voice steps in, the lesson keeps its pace in silence
  const silent = text => ({ duration: text.length / 14, done: Promise.resolve(), silent: true });

  // ---------- public API ----------
  function configure(next) {
    const was = engine();
    cfg = { ...cfg, ...next, engine: 'server' };
    if (engine() !== was) { serverState = 'unknown'; failStreak = 0; narrErr = false; }   // the other engine has its own state
    if (cfg.mode !== 'kokoro') { cfg.mode = cfg.mode === 'off' ? 'off' : 'kokoro'; }
    if (cfg.mode === 'off') { stop(); failStreak = 0; narrErr = false; setStatus('idle', ''); return; }   // Off silences the sentence being said, like the 🔊 button
    if (serverState !== 'ready') checkServer();
  }
  const enabled = () => cfg.mode !== 'off';
  function unlock() { if (cfg.mode === 'kokoro') unlockAudio(); }

  // Lines are voiced on demand, not all at once: the server's Kokoro makes one line at a time, so voicing every
  // line as it streams in would put a long queue in front of anything said next (a double-click's answer, a side
  // question). Only the line about to play and the next few (prefetch) are made, and a line that must play now
  // jumps to the front.
  const wantQ = []; let inflight = 0; const MAX_INFLIGHT = 1;   // one at a time: a line that must play next waits for at most one other
  const isMaya = (voice = cfg.voice) => voice.startsWith('my_');
  const engine = voice => isMaya(voice) ? 'Maya 2' : 'Kokoro';
  function prepare(text, voice = cfg.voice) {
    const said = speakable(text);
    // Maya: the server rewrites a Hinglish line in mixed script before voicing it (about a second): start that now,
    // when the line arrives, not when its turn to be voiced comes
    if (cfg.mode === 'kokoro' && isMaya(voice) && said) fetch('/api/tts/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: said, voice }) }).catch(() => {});
    return { text: said, raw: text, audio: null, started: false };
  }
  function want(h, urgent) {
    if (!h || !h.text || cfg.mode !== 'kokoro' || h.started) return;
    if (!h.audio) { h.audio = new Promise((res, rej) => { h.res = res; h.rej = rej; }); h.audio.catch(() => {}); }
    const i = wantQ.indexOf(h);
    if (i >= 0) { if (!urgent) return; wantQ.splice(i, 1); }
    if (urgent) { h.urgent = true; wantQ.unshift(h); } else wantQ.push(h);
    pump();
  }
  // (while an answer read aloud is still being made, lines voiced ahead wait: they would put a silence in the middle of it)
  function pump() {
    while (inflight < MAX_INFLIGHT) {
      const i = raMaking ? wantQ.findIndex(h => h.urgent) : 0, h = wantQ[i]; if (!h) break;
      wantQ.splice(i, 1); h.started = true; inflight++;
      synthKokoro(h.text).then(h.res, h.rej).finally(() => { h.settled = true; inflight--; pump(); });
    }
  }
  // the next lines in the order they will be said: voice them ahead (and before anything prefetched earlier)
  function prefetch(list) {
    const next = (list || []).filter(h => h && h.text && !h.started);
    for (let k = next.length - 1; k >= 0; k--) { const i = wantQ.indexOf(next[k]); if (i >= 0) wantQ.splice(i, 1); }
    for (const h of next) want(h, false);
    // move them in front of older prefetches (lines set aside or dropped)
    const mine = wantQ.filter(h => next.includes(h)), rest = wantQ.filter(h => !next.includes(h));
    wantQ.splice(0, wantQ.length, ...mine, ...rest);
  }
  // lines voiced in the background without jumping ahead of the lines playing now (a side answer waiting to take
  // over): queues each one that is not queued yet (again after a stop), and says whether all of them have audio
  // (a failed line counts: it plays silent)
  function ready(list) {
    const mine = (list || []).filter(h => h && h.text && cfg.mode === 'kokoro');
    // right behind the lesson's next line (so it is not leapfrogged by the lesson's own prefetch) but never before it
    const fresh = mine.filter(h => !h.started);
    for (const h of fresh) {
      if (!h.audio) { h.audio = new Promise((res, rej) => { h.res = res; h.rej = rej; }); h.audio.catch(() => {}); }
      const i = wantQ.indexOf(h); if (i >= 0) wantQ.splice(i, 1);
    }
    wantQ.splice(Math.min(1, wantQ.length), 0, ...fresh); pump();
    return mine.every(h => h.settled);
  }

  // from: start this many seconds into the line (a sentence cut short by looking back carries on where it stopped)
  async function play(h, from = 0) {
    const myEpoch = epoch;
    const none = { duration: 0, done: Promise.resolve(), cancelled: true };
    if (!h || !h.text || cfg.mode === 'off') return none;
    if (!h.started) want(h, true);
    // wait for Kokoro (longer while the model is still loading); never switch to another voice
    const limit = status.state === 'loading' || serverState !== 'ready' ? 300000 : Math.max(60000, h.text.length * 400);
    let buf, g;
    try { ({ buf, g } = await withTimeout(h.audio, limit)); }
    catch (e) {
      log(e.timeout ? 'kokoro audio not ready after ' + limit + 'ms: this line stays silent' : 'kokoro failed: ' + e.message + ' (this line stays silent)');
      if (myEpoch !== epoch) return none;   // stopped, Off or replaced meanwhile: a cancelled line is not a failure
      // one failure may be a blip; two in a row say the voice is down, so say so (the lesson still goes on in silence)
      if (++failStreak >= 2 && !narrErr) { narrErr = true; setStatus('error', e.timeout ? 'Narration failed: the voice is taking too long to make audio. The lesson goes on without sound.' : 'Narration failed: could not make audio for recent lines (' + e.message + '). The lesson goes on without sound.'); }
      return silent(h.text);
    }
    if (myEpoch !== epoch) return none;
    failStreak = 0; if (narrErr || serverState === 'unavailable') { narrErr = false; serverState = 'ready'; setStatus('ready', ''); }   // it spoke again: clear the error
    await whenResumed();
    if (myEpoch !== epoch) return none;
    let c = ensureCtx();
    let ok = await running(c);
    if (!ok && ctx !== c && ctx.state !== 'closed') { c = ctx; ok = await running(c); }   // rebuilt by a click meanwhile: use the new one
    if (!ok) {
      log('audio context is ' + c.state + ' (no sound possible until a click or key press): this line stays silent');
      setStatus('info', 'Click anywhere on the page to turn the sound on.');
      return myEpoch === epoch ? silent(h.text) : none;
    }
    if (status.state === 'info') setStatus('ready', '');
    if (myEpoch !== epoch) return none;
    let doneResolve; const done = new Promise(r => { doneResolve = r; });
    from = Math.min(Math.max(0, from || 0), Math.max(0, buf.duration - 0.05));
    current = { h, c, buf, g, done: doneResolve, stop() { try { this.src.stop(); } catch {} speakingNow = false; doneResolve(); } };
    speakingNow = true;
    startAt(current, from);
    lastSource = isMaya() ? 'maya-server' : 'kokoro-server';
    // the duration is in lesson time (its length at 1×): the caller paces drawing and typing on the lesson clock
    return { duration: (buf.duration - from) * g, audio: buf.duration, done };   // audio: the line's own length (Voice.position's seconds)
  }
  // (re)start the current line at `from` seconds into its audio, at the lesson rate
  function startAt(cur, from) {
    const k = rate / cur.g, src = cur.c.createBufferSource();
    src.buffer = stretchBuf(cur.buf, k); src.connect(cur.c.destination);
    const finish = () => { if (current === cur && cur.src === src) { current = null; speakingNow = false; cur.done(); } };
    src.onended = finish;
    Object.assign(cur, { src, k, from, t0: cur.c.currentTime });
    src.start(0, from / k);
    activeTimeout(((cur.buf.duration - from) / k + 1.5) * 1000, finish);   // never wait forever for onended
  }
  // how far into its audio the current line is (the audio clock stands still while paused)
  const at = cur => cur.from + (cur.c.currentTime - cur.t0) * cur.k;
  // a held J / L sends a step every ~30 ms: the line is restarted (and stretched) once the steps stop for a moment
  let rateTimer = null;
  function setRate(lessonRate) {
    const r = Math.max(1, lessonRate);
    if (r === rate) return;
    rate = r;
    clearTimeout(rateTimer); rateTimer = setTimeout(restartAtRate, 120);
  }
  function restartAtRate() {
    const cur = current;
    if (!cur || cur.k === rate / cur.g) return;
    // its audio context was closed (Safari rebuilt it): that line cannot play on, so it ends here
    if (cur.c.state === 'closed') { log('speed change: the line\'s audio context is closed, it ends here'); current = null; speakingNow = false; cur.done(); return; }
    const pos = at(cur), old = cur.src;
    old.onended = null; try { old.stop(); } catch {}
    if (pos >= cur.buf.duration - 0.02) { current = null; speakingNow = false; cur.done(); return; }
    startAt(cur, pos);
    // the drawing of this line keeps to where the voice really is (the clock changed speed up to 120 ms earlier)
    resyncers.forEach(f => f((cur.buf.duration - pos) * cur.g));
  }
  const resyncers = new Set();

  function pause() {
    if (paused) return; paused = true;
    if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
  }
  function resume() {
    if (!paused) return; paused = false;
    stopReading(false);   // the lesson carries on: a read-aloud answer makes way (one voice at a time; not the Super Teacher's, which holds the lesson itself)
    if (ctx && ctx.state !== 'closed') resumeCtx(ctx);
    resumeWaiters.splice(0).forEach(f => f());
  }
  // how far into its line the voice is (the clock stands still while paused)
  function position() { return current && current.h ? { h: current.h, at: at(current) } : null; }
  function stop() {
    epoch++;
    stopReading(false);   // Stop, Off / mute, a new question, a preview: a read-aloud answer stops too (not the Super Teacher's: only its popup's ✕ ends it)
    for (const h of wantQ.splice(0)) h.urgent = false;            // lines not started yet are voiced again when (if) they are played
    if (current) { const c = current; current = null; c.stop(); }
    speakingNow = false;
  }

  const VOICES = [
    ['af_bella', 'Bella (US, female)'], ['af_heart', 'Heart (US, female)'], ['af_nicole', 'Nicole (US, female, soft)'], ['af_sarah', 'Sarah (US, female)'],
    ['am_michael', 'Michael (US, male)'], ['am_fenrir', 'Fenrir (US, male)'], ['am_puck', 'Puck (US, male)'],
    ['bf_emma', 'Emma (UK, female)'], ['bf_isabella', 'Isabella (UK, female)'], ['bm_george', 'George (UK, male)'], ['bm_fable', 'Fable (UK, male)'],
    ['my_ishwari', 'Ishwari (Maya, female)'], ['my_vrinda', 'Vrinda (Maya, female)'], ['my_nivedita', 'Nivedita (Maya, female)'],
    ['my_ritvik', 'Ritvik (Maya, male)'], ['my_abhay', 'Abhay (Maya, male)'], ['my_shaunak', 'Shaunak (Maya, male)'],
  ];
  const voiceName = (voice = cfg.voice) => (VOICES.find(v => v[0] === voice) || [, voice])[1];

  // Which voice is (or will be) speaking, in plain words for the settings panel.
  function describe() {
    if (cfg.mode === 'off') return 'Narration is off.';
    const e = engine();
    if (serverState === 'unavailable') return `${e} · ${voiceName()} is not available on this computer, so the lesson has no sound.`;
    if (narrErr) return `${e} · ${voiceName()} had no sound for recent lines.`;
    return serverState === 'ready' ? `Speaking with ${e} · ${voiceName()}, generated on this computer.` : `${e} · ${voiceName()} on this computer, getting ready…`;
  }
  // The preview plays on its own audio context: a paused lesson holds every line on the lesson's context until it
  // goes on (so a preview would wait forever), and the paused sentence must stay as it is. Call it from the click
  // itself: Safari only lets a context start inside a gesture.
  let pv = null, pvSrc = null;
  async function preview() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!pv || pv.state === 'closed') pv = new AC();
    pv.resume().catch(() => {});
    if (pvSrc) { try { pvSrc.stop(); } catch {} pvSrc = null; }
    if (!paused) stop();   // a lesson that is talking makes way; a paused one keeps its sentence
    const name = voiceName().split(' (')[0];
    const text = speakable(isMaya() ? `Namaste, main ${name} hoon. Chaliye whiteboard pe saath mein kuch naya seekhte hain.` : `Hi, I'm ${name}. Let's learn something together on the whiteboard.`);
    const got = await withTimeout(synthKokoro(text), 120000), buf = stretchBuf(got.buf, rate / got.g);   // at the lesson speed
    const src = pvSrc = pv.createBufferSource(); src.buffer = buf; src.connect(pv.destination);
    const done = new Promise(r => { src.onended = r; setTimeout(r, (buf.duration + 1.5) * 1000); });
    src.start(0);
    return { duration: buf.duration, done };
  }

  // Read a whole answer aloud on demand (the ask popup's 🔊), in the chosen voice. Like the preview it plays on its own
  // audio context, so a paused lesson keeps its sentence (the caller pauses a talking lesson first). The text is said part by
  // part (a sentence or a few short ones: small parts, so the first one is soon ready). The parts are made one after another without waiting for the playback, and the first one
  // sounds once those made cover the making of the rest, so there is no silence between them. Only one reading at a time: a new one stops the last.
  // Call it from the click itself (Safari). Returns { done, stop }: done resolves when it finishes or is stopped,
  // and rejects if a sentence could not be made (no other voice steps in).
  let ra = null, raCur = null, raMaking = null;   // raMaking: the reading whose parts are still being made
  function chunks(text) {
    const out = [];
    const sentences = speakable(text).split(/(?<=[.!?;:])\s+/)
      .flatMap(s => s.length <= 160 ? [s] : s.split(/(?<=,)\s+/));
    for (const s of sentences) {
      const t = s.trim(); if (!t) continue;
      const last = out[out.length - 1];
      if (last && last.length + t.length < 80) out[out.length - 1] = last + ' ' + t; else out.push(t);
    }
    return out;
  }
  // would every part still to be made be ready before the parts ahead of it have been said? Judged by how long the parts
  // made so far took and sound (at the lesson speed now), with some room for a slower one
  function coversRest(parts, made) {
    let chars = 0, gen = 0, play = 0;
    made.forEach((m, i) => { chars += parts[i].length; gen += m.genMs / 1000; play += m.buf.duration * m.g / rate; });
    let need = 0, lead = play;
    for (const t of parts.slice(made.length)) {
      need += t.length * gen / chars * 1.2;
      if (need > lead) return false;
      lead += t.length * play / chars;
    }
    return true;
  }
  // keep: the Super Teacher's answer (supert.js), which a lesson that goes on or a new question does not stop.
  // endAfterSentence(): stop once the sentence being said ends (a steer); said(): the sentences said so far
  // voice: the voice it is read in (the lesson's, unless the Super Teacher's own choice says another)
  function readAloud(text, { keep = false, voice = cfg.voice } = {}) {
    stopReading();
    if (pvSrc) { try { pvSrc.stop(); } catch {} pvSrc = null; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ra || ra.state === 'closed') ra = new AC();
    ra.resume().catch(() => {});
    const parts = chunks(text);
    if (!parts.length) throw new Error('nothing to read aloud');
    const ctxRa = ra;
    const me = raCur = { stopped: false, src: null, wake: null, keep, end: false, n: 0 };
    const halted = new Promise(r => { me.halt = r; });   // a stop while a sentence is still being made ends at once
    // pause()/resume(): this reading holds still (the Super Teacher answer's ⏸), on its own: Z's hold (raHold) neither
    // lifts nor is lifted by it. A stop or a steer of a paused reading ends it at once (its sentence cannot finish)
    const unpause = () => { const g = me.pauseGate; me.paused = false; me.pauseGate = null; if (g) g.open(); if (!raHold && ctxRa.state === 'suspended') ctxRa.resume().catch(() => {}); };
    me.pause = () => { if (me.paused || me.stopped) return; me.paused = true; let o; me.pauseGate = new Promise(r => { o = r; }); me.pauseGate.open = o; if (me.sounding && ctxRa.state === 'running') ctxRa.suspend().catch(() => {}); log('read aloud: paused by its button'); };
    me.resume = () => { if (me.paused) { unpause(); log('read aloud: resumed by its button'); } };
    me.stop = () => { me.stopped = true; if (me.paused) unpause(); me.halt(null); if (me.src) { try { me.src.stop(); } catch {} } if (me.wake) me.wake(); };
    log('read aloud:', parts.length, 'part(s) with', voiceName(voice));
    const made = [], slots = parts.map(() => { const s = {}; s.audio = new Promise((res, rej) => { s.res = res; s.rej = rej; }); s.audio.catch(() => {}); return s; });
    raMaking = me;
    const madeAll = () => { if (raMaking === me) { raMaking = null; pump(); } };
    halted.then(madeAll);   // stopped or steered: the lesson's lines may be voiced ahead again at once
    (async () => {
      for (let i = 0; i < parts.length && !me.stopped && !me.end; i++) {
        try {
          for (const t of i ? parts.slice(i + 2, i + 3) : parts.slice(1, 3)) prepare(t, voice);   // a Hinglish part is rewritten before its turn to be made
          made.push(await withTimeout(synthKokoro(parts[i], voice), 120000)); slots[i].res(made[i]);
        } catch (e) { slots[i].rej(e); break; }
      }
      madeAll();
    })();
    me.done = (async () => {
      while (raHold && !me.stopped && !me.end) await Promise.race([raHold, halted]);   // a stop ends it at once, also while Z is held
      if (!(await running(ctxRa))) throw new Error('the browser is blocking sound (audio is ' + ctxRa.state + '): click the page and try again');
      for (const s of slots) { if (!(await Promise.race([s.audio.then(() => true, () => false), halted])) || coversRest(parts, made)) break; }   // (a part that failed: say those before it, then report it)
      for (let i = 0; i < parts.length && !me.stopped && !me.end; i++) {
        const w0 = Date.now(), got = await Promise.race([slots[i].audio, halted]);
        if (me.stopped || me.end) break;
        if (i && Date.now() - w0 > 300) log('read aloud: silent for', ((Date.now() - w0) / 1000).toFixed(1) + 's before part', i + 1);
        while ((raHold || me.pauseGate) && !me.stopped && !me.end) await Promise.race([raHold || me.pauseGate, halted]);   // (halted stays resolved after a stop or end)
        if (me.stopped || me.end) break;
        me.sounding = true;
        const buf = stretchBuf(got.buf, rate / got.g), src = me.src = ctxRa.createBufferSource();
        src.buffer = buf; src.connect(ctxRa.destination);
        // the fallback end counts the context's own clock, which stands still while the reading is paused (Z held)
        const t0 = ctxRa.currentTime;
        me.playing = true;
        await new Promise(r => { me.wake = r; src.onended = r; const end = () => { if (ctxRa.currentTime - t0 >= buf.duration + 1.5) r(); else me.tm = setTimeout(end, 500); }; me.tm = setTimeout(end, 500); src.start(0); });
        clearTimeout(me.tm);
        me.n = i + 1; me.playing = false;
      }
    })().finally(() => { me.stopped = true; me.halt(null); if (raCur === me) raCur = null; });   // (also when it could not play: nothing more is made for it)
    return { done: me.done, stop: me.stop, pause: me.pause, resume: me.resume, paused: () => !!me.paused, endAfterSentence: () => { if (me.paused) return me.stop(); me.end = true; me.halt(null); }, said: () => parts.slice(0, me.n), heard: () => me.n + (me.playing ? 1 : 0), parts };   // heard: said, or being said now
  }
  // from a click or key press: makes the reading context now, so a reading started later (the Super Teacher's answer
  // once it arrives) may sound in Safari
  function primeReading() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ra || ra.state === 'closed') ra = new AC();
    if (!(raCur && raCur.paused)) ra.resume().catch(() => {});   // a reading paused by its button stays paused
    try { const s = ra.createBufferSource(); s.buffer = ra.createBuffer(1, 1, 22050); s.connect(ra.destination); s.start(0); } catch {}
  }
  // Z held: the reading holds still (a sentence playing is suspended, the next one waits) until resumeReading
  let raHold = null;
  function pauseReading() {
    if (raHold) return;
    let open; raHold = new Promise(r => { open = r; }); raHold.open = open;
    if (raCur && raCur.sounding && ra && ra.state === 'running') ra.suspend().catch(() => {});
    if (raCur) log('read aloud: paused');
  }
  function resumeReading() {
    const h = raHold; raHold = null; if (!h) return;
    if (ra && ra.state === 'suspended' && !(raCur && raCur.paused)) ra.resume().catch(() => {});   // a reading paused by its button stays paused
    h.open();
  }
  function stopReading(all = true) { if (raCur && (all || !raCur.keep)) { raCur.stop(); raCur = null; } }

  return {
    configure, enabled, unlock, prepare, prefetch, ready, play, stop, position, pause, resume, speakable, describe, preview, setRate, readAloud, stopReading, primeReading, pauseReading, resumeReading,
    speaking: () => speakingNow,
    status: () => status,
    device: () => 'server',
    audioState: () => (ctx ? ctx.state : 'none'),
    source: () => lastSource,
    onStatus: f => { listeners.add(f); return () => listeners.delete(f); },
    onResync: f => { resyncers.add(f); return () => resyncers.delete(f); },   // f(lesson seconds left in the line being said)
    VOICES,
  };
})();
