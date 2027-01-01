// Speak a question: hold E on the board (or hold 🎙️ Speak) and talk; the playback pauses while held. Letting go sends what
// Hex heard to the chat, the same as typing it and pressing Enter, and plays the lesson again. Hold Z to ask the Super
// Teacher instead (supert.js): the lesson stays paused until its answer has been read aloud. Hold Q instead to steer:
// letting go sends it as ⌘/Ctrl+Enter (↪ Steer) does. Hex records and transcribes with its selected model (see hex.js);
// with ⚙ → I speak → Hindi, the browser records and TinyASR transcribes (hindimic.js).
const mic = { state: 'idle', started: null, src: null, via: '', mode: 'fork', heldPause: null };   // idle → listening → transcribing → idle
// Holding to speak pauses whatever is playing (the live lesson, or a look-back playback) so the learner is not talked
// over. It plays again once Hex has stopped recording (its stop returns the transcript, so the teacher's voice never
// gets into it), in the same tick as the message is sent, so E goes in as a side question and Q steers. Already paused by the learner: it stays paused. A pause or play
// the learner makes during the hold is theirs: letting go leaves it as it is. Ready side answers wait (chat.js).
const micBusy = () => mic.state !== 'idle';
function micHoldPause() {
  const playing = scrub ? !!scrub.playing : liveWorking();
  mic.heldPause = null;
  if (!playing || isPaused()) return;
  setPaused(true); mic.heldPause = pausedAt; dlog('dictate: playback paused while held');
}
function micReleasePause(why) {
  const mine = mic.heldPause; mic.heldPause = null;
  if (mine == null) return;
  if (pausedAt !== mine) { dlog('dictate: the learner changed the pause during the hold: left as it is'); return; }
  dlog('dictate: playback resumed (' + why + ')'); setPaused(false);
}
let micNoteTimer = 0;
function micNote(t, err) {
  const n = $('#micNote'); clearTimeout(micNoteTimer);
  n.textContent = t; n.classList.toggle('err', !!err); n.hidden = !t;
  if (t && err !== undefined) micNoteTimer = setTimeout(() => { n.hidden = true; }, err ? 6000 : 3000);
}
function micShow(state) {
  mic.state = state;
  const b = $('#micBtn'); b.classList.toggle('listening', state === 'listening'); b.setAttribute('aria-pressed', state === 'listening');
  micNote(state === 'listening' ? `🎙️ Listening… ${mic.via === 'keyboard' ? 'press the button again' : 'let go of ' + mic.via} to ${mic.mode === 'steer' ? 'steer' : mic.mode === 'super' ? 'ask the Super Teacher' : 'send'}` : state === 'transcribing' ? 'Transcribing…' : '');
}
async function dictationPost(act, body) {
  const res = await fetch('/api/dictation/' + act, { method: 'POST', body });
  if (!res.ok) { let msg = 'HTTP ' + res.status; try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch {} throw new Error(msg); }
  return res.json();
}
const hexDictation = { start: () => dictationPost('start'), stop: () => dictationPost('stop'), cancel: () => dictationPost('cancel') };
function dictateDown(via, mode = 'fork') {
  if (mic.state !== 'idle') return;
  mic.via = via; mic.mode = mode; micShow('listening'); dlog('user: hold', via, '→ dictate', mode === 'steer' ? '(steer)' : mode === 'super' ? '(Super Teacher)' : '');
  micHoldPause();
  if (mode === 'super') { Voice.primeReading(); Voice.pauseReading(); }   // Z: the Super Teacher's reading waits while you talk (supert.js)
  mic.src = settings.speech === 'hi' ? hindiDictation() : hexDictation;
  const started = mic.started = mic.src.start();
  started.catch(e => {
    dlog('dictate: start failed', e.message);
    if (mic.started !== started || mic.state !== 'listening') return;   // an earlier hold's start; this hold's own path reports it
    micShow('idle'); micReleasePause('start failed'); if (mode === 'super') Voice.resumeReading(); micNote(e.message, true);
  });
}
async function dictateUp() {
  if (mic.state !== 'listening') return;
  micShow('transcribing');
  try {
    await mic.started;
    const { text } = await mic.src.stop();
    micShow('idle');
    if (!text) { micReleasePause('nothing heard'); if (mic.mode === 'super') Voice.resumeReading(); micNote("Didn't hear anything", false); return; }
    dlog('dictate: heard', text);
    if (mic.mode === 'super') {   // Z: to the Super Teacher; the pause the hold made is now its to lift once it has answered aloud
      stHoldTake(mic.heldPause); mic.heldPause = null;
      const p = stPop(); askQuick(p, text, { z: true }); Voice.resumeReading();
      return;
    }
    input.value = input.value.trim() ? input.value.trim() + ' ' + text : text;
    // played again and sent in the same tick: nothing of the lesson moves in between, so the route sees it as it was
    // when paused (E: a side question while it carries on, not one that holds it paused; Q: a steer)
    micReleasePause('let go');
    submitMode = mic.mode; $('#composer').requestSubmit();
  } catch (e) {
    if (mic.state !== 'idle') { micShow('idle'); micNote(e.message, true); }
    micReleasePause('failed'); if (mic.mode === 'super') Voice.resumeReading();
    dlog('dictate: failed', e.message);
  }
}
// the key or the window went away mid-recording (⌘-Tab, a dialog): nothing is sent
function dictateCancel(why) {
  if (mic.state !== 'listening') return;
  micShow('idle'); micReleasePause('cancelled'); if (mic.mode === 'super') Voice.resumeReading(); micNote('Cancelled', false); dlog('dictate: cancelled', why);
  const { src, started } = mic;
  started.then(() => src.cancel()).catch(e => { dlog('dictate: cancel failed', e.message); if (mic.started === started) micNote(e.message, true); });   // not over a newer hold's note
}
// letting go of the key that started it (E, Q or Z) sends
document.addEventListener('keyup', e => {
  const k = e.code === 'KeyE' || e.key === 'e' || e.key === 'E' ? 'E' : e.code === 'KeyQ' || e.key === 'q' || e.key === 'Q' ? 'Q' : e.code === 'KeyZ' || e.key === 'z' || e.key === 'Z' ? 'Z' : '';
  if (k && mic.via === k) dictateUp();
});
window.addEventListener('blur', () => dictateCancel('window lost focus'));
const micBtn = $('#micBtn');
micBtn.addEventListener('pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); micBtn.setPointerCapture(e.pointerId); dictateDown('the button'); });
micBtn.addEventListener('pointerup', () => dictateUp());
micBtn.addEventListener('pointercancel', () => dictateCancel('pointer cancelled'));
// Enter/Space on the focused button (a click with no pointer, detail 0): press to start, press again to send.
// A held key's repeats do not press it again, and Space here is the button's, not the board's ▶/⏸ (popup.js).
micBtn.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (e.repeat) e.preventDefault();
  if (e.key === ' ') e.stopPropagation();
});
micBtn.addEventListener('click', e => {
  e.preventDefault(); if (e.detail !== 0) return;
  if (mic.state === 'idle') dictateDown('keyboard'); else if (mic.via === 'keyboard') dictateUp();
});
