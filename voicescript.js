// A Hinglish line as Maya should read it. The teacher writes Hinglish in Roman letters ("Hawa neeche jaati hai"), and
// Maya reads Roman letters with English sounds. So before a Hinglish line is voiced, a fast model (DeepSeek V4.1 Flash
// on OpenCode Go, thinking off) rewrites it in mixed script: Hindi words in Devanagari, English words as written
// ("हवा नीचे जाती है"). The chat keeps the line as written; only the voice gets this. A Hindi word the model leaves in
// Roman is then changed by hinglish.js's word list (it touches only Roman words). If the call fails, is slow, or comes
// back as a different sentence, it is asked once more; if that fails too, the line fails (no voice for it, and the
// reason in the server log): it is never voiced from the Roman text instead.
const { toDevanagari, isHindiWord } = require('./hinglish');

const TIMEOUT_MS = 8000;
const FAILED_MS = 30000;   // a failed line fails again for this long without a new call (the warm-up and its /api/tts share one try)
const AT_ONCE = 3;         // calls in flight; the rest wait (a long answer's lines arrive in a burst)
const SYSTEM = 'You prepare Hinglish lines for a Hindi text-to-speech voice. It reads Devanagari as Hindi and Roman letters as English. ' +
  'Rewrite the line with every Hindi word in Devanagari, and every English word (technical terms, names, abbreviations), number and symbol exactly as written in Roman. ' +
  'Hindi words that look like English words are Hindi here and go to Devanagari: use (उसे), me (में), par (पर), to (तो), do (दो), main (मैं), hi (ही), is (इस), us (उस), ho (हो), ye (ये). ' +
  'Keep the same words in the same order with the same punctuation: do not translate, explain, add or drop anything. Reply with only the rewritten line.';

// upstreamFor(model, session) → { base, headers }: the provider and key the teacher uses (server.js); hasKey: an
// OpenCode Go key is set (the model runs there)
function makeVoiceScript(upstreamFor, hasKey) {
  const model = process.env.VOICE_SCRIPT_MODEL || 'deepseek-v4.1-flash';   // read after server.js has loaded .env
  const cache = new Map();   // line → { p: promise of its mixed-script text, done } (a line is voiced again on replay)
  let running = 0; const waiting = [];
  const slot = () => running < AT_ONCE ? (running++, Promise.resolve()) : new Promise(r => waiting.push(r)).then(() => { running++; });
  const free = () => { running--; const next = waiting.shift(); if (next) next(); };
  // one call to the model; throws with the reason (timeout, HTTP error, cut off, or an answer that is not the line)
  async function ask(line, temperature) {
    const up = upstreamFor(model, 'wbt-voice-script');
    const body = { model, stream: false, temperature, max_tokens: 2000, reasoning_effort: 'none',
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: line }] };
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(`${up.base}/chat/completions`, { method: 'POST', headers: up.headers, body: JSON.stringify(body), signal: ac.signal });
      if (!r.ok) throw new Error(`${model} HTTP ${r.status}`);
      const j = await r.json(), ch = j.choices && j.choices[0];
      if (ch && ch.finish_reason === 'length') throw new Error('the answer was cut off');
      const out = String((ch && ch.message && ch.message.content) || '').trim().replace(/^["“]|["”]$/g, '');
      try { check(line, out); } catch (e) { e.message += ' · answer: ' + JSON.stringify(out.slice(0, 160)); throw e; }
      return toDevanagari(out);
    } catch (e) {
      throw new Error(ac.signal.aborted ? `no answer from ${model} in ${TIMEOUT_MS / 1000}s` : e.message || String(e));
    } finally { clearTimeout(timer); }
  }
  // fail fast with one retry: the same call again (sampled a little differently, so a rejected answer is not simply
  // repeated); if that fails too, the line fails. Nothing else ever stands in for the model's rewrite.
  async function convert(line) {
    if (!hasKey()) throw new Error('the Hinglish voice needs OPENCODE_API_KEY in .env (it rewrites each line with ' + model + ' on OpenCode Go)');
    await slot();
    try {
      try { return await ask(line, 0); }
      catch (e) { console.warn('  Voice: retrying the Hinglish rewrite:', e.message, '·', JSON.stringify(line.slice(0, 80))); }
      return await ask(line, 0.3);
    } catch (e) {
      const err = new Error('could not prepare the Hinglish line for the voice (tried twice): ' + e.message);
      console.warn('  Voice:', err.message, '·', JSON.stringify(line.slice(0, 80)));
      throw err;
    } finally { free(); }
  }
  return function voiceScript(line) {
    let e = cache.get(line);
    if (!e) {
      e = { p: convert(line), done: false }; cache.set(line, e);
      e.p.then(() => { e.done = true; }, () => { e.done = true; setTimeout(() => { if (cache.get(line) === e) cache.delete(line); }, FAILED_MS); });
      if (cache.size > 500) for (const [k, v] of cache) if (v.done) { cache.delete(k); break; }   // never drop a call still running
    }
    return e.p;
  };
}
// the answer must be the same line in mixed script: one line, with Devanagari, about as many words, and no Roman word
// the line did not have. This catches a model that answered, explained, refused or repeated the line, or added to it.
const wordsOf = t => String(t).match(/[A-Za-z]+|[ऀ-ॣ०-ॿ]+/g) || [];
function check(line, out) {
  if (!out) throw new Error('empty answer');
  if (/\n/.test(out)) throw new Error('answer is more than one line');
  if (!/[ऀ-ॿ]/.test(out)) throw new Error('answer has no Devanagari');
  const a = wordsOf(line).length, b = wordsOf(out).length;
  if (Math.abs(a - b) > Math.max(2, Math.round(a * 0.2))) throw new Error(`answer has ${b} words, the line ${a}`);
  const had = new Set((line.toLowerCase().match(/[a-z]+/g) || []));
  // a Hindi word the model left in Roman (perhaps spelled its own way) is fine: the word list changes it
  const extra = (out.toLowerCase().match(/[a-z]+/g) || []).filter(w => !had.has(w) && !isHindiWord(w));
  if (extra.length) throw new Error('answer added words: ' + extra.slice(0, 3).join(', '));
}
module.exports = { makeVoiceScript, check };
