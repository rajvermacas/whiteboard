/* Boardy — the Super Teacher: a second tutor in the whole-board popup (right-click the empty board, or hold Z and talk).
 * It sees everything the teacher sees (the same lesson history, compacted the same way), the whole board and where the
 * lesson is paused, and answers in text that is read aloud in the lesson's voice. It never draws: a request to draw is
 * handed to the teacher (popup.js). Its own conversation is lesson.st.thread, kept with the session and summarised like
 * the teacher's once the request nears the model's budget. The teacher gets a short note of every exchange (stNotesPrompt).
 * One voice at a time: while it reads, the lesson's queue waits at its next line (stGateWait in teacher.js runQueue). A
 * lesson paused by holding Z stays paused until every answer asked with Z has been read, then plays on by itself. */
'use strict';
const ST_SYSTEM = `You are the Super Teacher: a second tutor beside a whiteboard lesson. The learner is taught by another teacher who speaks and draws on the board; you watch the whole lesson from outside. You see what the learner asked, what the teacher explained and drew, and where the lesson is right now. The learner comes to you when the teacher's explanation did not land, when they want another view, or for a quick question; answer as the more experienced tutor who knows exactly what was just taught.
Focus first on the moment the lesson is at (WHERE THE LESSON IS NOW below): that is usually what the question is about. Refer to the drawings by the words, numbers and labels the learner sees on them so they can find them (never by their ids, like wheel2 or ink25: those are internal and the learner never sees them, so never write or say one), and reuse the teacher's terms and examples.
Your answer is read aloud to the learner, so write it to be heard: short and direct, usually 2 to 6 sentences, plain sentences rather than lists, no tables or images, no preamble and no restating the question. Use Markdown lightly (**bold** for the key term). For maths use inline LaTeX between single dollar signs, like $W_1 x + b$.
You cannot draw, but the teacher can. When the learner asks for a drawing, diagram, picture, visual or worked explanation on the board (for example "draw it", "show me with a diagram", "explain it on the board", "visualise this"), do not answer it yourself: hand it to the teacher by replying with exactly one JSON line and nothing else:
{"handoff":"<the question for the teacher, as the learner asking it in the first person (\\"Draw …\\", \\"Show me …\\"), written to stand on its own: name the drawings it is about and what the learner wants explained or drawn, including anything from your conversation it depends on>","note":"<one short sentence to the learner saying what the teacher will draw>"}
Write both in the language of the learner's question. Hand off only when the learner asks for something to be drawn or shown on the board. Otherwise answer in text, never write drawing commands or board code, and if the question really needs a full drawn explanation, give the short answer and add one line saying they can ask "draw it" to have the teacher draw it.
Follow-up questions continue your conversation with the learner. Answer in the language of the learner's question.
When a WEB SEARCH CONTEXT block is given with the question, use it for anything current or recent, prefer it over memory, and cite the sources you used as Markdown links like [site](https://…) at the end of the sentence.`;
const ST_COMPACT_NOTE = 'This part is not the lesson itself but the side conversation between the learner and the Super Teacher, a second tutor who answers questions about the lesson without drawing. Use the same headings, about that conversation: what the learner asked it and what it explained.';

const stState = () => lesson.st || (lesson.st = { thread: [], summary: '', folded: 0, notes: [] });

// THE LESSON SO FAR: the teacher's own history (its compacted summary, then the messages it still has word for word)
function stTranscript() {
  const c = lesson.compact, out = [];
  if (c && c.summary) out.push(`SUMMARY OF THE EARLIER PART OF THE LESSON (compacted):\n${c.summary}\n`);
  for (const m of liveMsgs()) out.push(transcriptLine(m));
  return out.join('\n\n') || '(nothing asked or taught yet)';
}
// WHERE THE LESSON IS NOW: the answer it is at, its last lines and drawings, the task the plan is on
function stPausedHere() {
  const lines = [];
  const state = scrub ? `the learner is looking back at an earlier step (step ${scrub.i + 1} of ${steps.length})` : isPaused() ? 'paused' : liveWorking() ? 'playing' : 'idle (the last answer has finished)';
  lines.push(`The lesson is ${state}.`);
  const t = liveTurn || (parked && parked.turn);
  if (t && t.ask) lines.push(`The answer it is at: the teacher answering “${clip(t.ask, 240)}”.`);
  const upTo = scrub ? steps.slice(0, scrub.i + 1) : steps;
  const said = upTo.filter(s => s.by === 'teacher' && s.say).slice(-6).map(s => '- ' + clip(s.say, 300));
  if (said.length) lines.push(`The teacher's last lines${scrub ? ' up to that step' : ''}, the last one is where it is now:\n${said.join('\n')}`);
  const drawn = [...new Set(upTo.slice(-6).flatMap(s => (s.cmds || []).map(c => c.id)).filter(id => id && objs.has(id)))];
  if (drawn.length) lines.push('Drawn or changed in those lines: ' + drawn.map(id => `${id} (${nameOf(id)})`).join(', '));
  const td = lesson.todo, doing = td && td.items.find(x => x.s === 'doing');
  if (doing) lines.push(`The plan's task in progress: ${doing.task}`);
  return lines.join('\n');
}
function stBoard() {
  const lines = [], list = [...objs.values()];
  if (!list.length) lines.push('THE BOARD IS EMPTY.');
  else {
    lines.push(`EVERYTHING ON THE BOARD (${list.length} drawing${list.length > 1 ? 's' : ''}${list.length > 150 ? ', last 150 shown' : ''}), in the order drawn:`);
    list.slice(-150).forEach(o => lines.push('- ' + objLine(o, true)));
  }
  const sel = [...selection].filter(id => objs.has(id));
  if (sel.length) lines.push('\nSELECTED RIGHT NOW (only a hint): ' + sel.map(id => `${id} (${nameOf(id)})`).join(', '));
  lines.push('\nLAYOUT:\n' + boardSummary().split('\n').filter(l => !l.startsWith('- ') && !l.startsWith('Objects on the board')).join('\n'));
  return lines.join('\n');
}
// the request: the system prompt with the lesson, the board and where it is; then this conversation (its summary first)
function stMessages(q, steer) {
  const st = stState();
  const sys = `${ST_SYSTEM}\n\nLesson: ${lesson.topic}\n\nTHE LESSON SO FAR (what the learner asked and the teacher said and drew):\n${stTranscript()}\nEND OF THE LESSON SO FAR\n${todoPrompt() || ''}\nWHERE THE LESSON IS NOW:\n${stPausedHere()}\n\n${stBoard()}`;
  const msgs = [{ role: 'system', content: sys }];
  const live = st.thread.filter(x => !x.folded).slice(0, -1);
  if (st.summary) msgs.push({ role: 'user', content: `[SUMMARY OF OUR EARLIER CONVERSATION, compacted:]\n${st.summary}\n[END OF SUMMARY]` }, { role: 'assistant', content: 'Understood.' });
  for (const x of live) msgs.push({ role: 'user', content: x.q }, { role: 'assistant', content: x.a || '(no answer)' });
  msgs.push({ role: 'user', content: (steer || '') + q });
  stCompactSoon(msgs);
  return msgs;
}
// the conversation's older part becomes a summary once the request nears the budget (the same rule as the teacher's,
// memory.js): in the background, this request goes in full. The latest exchanges stay word for word.
let stCompactBusy = null;
function stCompactSoon(msgs) {
  if (stCompactBusy) return;
  const budget = compactBudget(), size = tokensOf(msgs);
  if (size < budget * COMPACT_AT) return;
  const L = lesson, st = stState(), live = st.thread.filter(x => !x.folded && x.a);
  const tok = x => tokensOf([{ role: 'user', content: x.q }, { role: 'assistant', content: x.a }]);
  const room = budget - (size - live.reduce((k, x) => k + tok(x), 0));   // what the conversation may take beside the lesson and board
  if (room < budget * 0.2) { dlog('super teacher: compaction skipped: the lesson and board alone take most of the budget; the teacher\'s compaction shrinks the lesson'); return; }
  let cut = live.length, kept = 0;   // keep about COMPACT_KEEP of that room word for word, and at least the latest exchange
  while (cut > 0 && (kept < room * COMPACT_KEEP || cut === live.length)) { cut--; kept += tok(live[cut]); }
  const fold = live.slice(0, cut);
  if (!fold.length) { dlog('super teacher: compaction needed (about', size, 'tokens of', budget, ') but its conversation is short: the lesson history takes it (the teacher\'s compaction folds that)'); return; }
  dlog('super teacher: compaction: about', size, 'tokens of', budget, ': folding', fold.length, 'exchanges');
  const text = fold.map(x => `LEARNER: ${x.q}\nSUPER TEACHER: ${x.a}`).join('\n\n');
  const call = () => quickText(settings.model, L.session + '-st-compact', [
    { role: 'system', content: COMPACT_SYSTEM + '\n\n' + ST_COMPACT_NOTE },
    { role: 'user', content: `${st.summary ? `THE SUMMARY SO FAR (carry everything in it forward):\n${st.summary}\n\n` : ''}THE PART OF THE CONVERSATION TO ADD:\n${text}` }], AbortSignal.timeout(300000));
  stCompactBusy = call().then(out => String(out || '').trim() || call().then(o => String(o || '').trim()))
    .then(summary => {
      if (!summary) throw new Error('the model wrote no summary');
      if (lesson !== L) return;
      st.summary = summary.slice(0, 16000); st.folded += fold.length; for (const x of fold) x.folded = true;
      saveSoon(); dlog('super teacher: compaction done,', summary.length, 'chars of summary');
    })
    .catch(e => dlog('super teacher: compaction failed (tried again with the next question):', String(e && e.message || e)))
    .finally(() => { stCompactBusy = null; });
}
// the teacher's note of each exchange: what the learner asked the Super Teacher and the start of its answer
function stNote(q, a) { stState().notes.push({ q: clip(q, 300), a: clip(a.replace(/\s+/g, ' '), 400), at: learnStamp() }); saveSoon(); }
function stNotesPrompt() {
  const n = lesson && lesson.st && lesson.st.notes.filter(x => !x.folded);
  if (!n || !n.length) return '';
  const older = n.length - 20;   // the latest 20 word for word; the teacher's compaction folds all of them into its summary
  return `THE LEARNER ALSO ASKED THE SUPER TEACHER (a second tutor beside you who answers without drawing; build on what it explained, do not teach that again unless I ask)${older > 0 ? ` (${older} earlier exchange${older > 1 ? 's' : ''} not shown)` : ''}:\n${n.slice(-20).map(x => `- Asked: “${x.q}” · It answered: “${x.a}”`).join('\n')}\nEND OF SUPER TEACHER NOTES\n\n`;
}

// ---- voice: one at a time, and the lesson held by Z ----
const stv = { gate: null, open: null, chain: Promise.resolve(), reading: null, readingItem: null, hold: 0, heldAt: null, gen: 0 };
async function stGateWait() { while (stv.gate) await stv.gate; }
// The Super Teacher's own voice, picked under any of its answers and kept: Maya (the lesson's Maya voice, or Vrinda when
// the lesson speaks with another engine; the default) or Kokoro's Heart, which starts sooner but is an English voice
const ST_VOICES = { maya: 'Maya', heart: 'Heart' };
const stVoicePick = () => settings.stVoice === 'heart' ? 'heart' : 'maya';
const stVoiceId = () => { const v = voiceCfg().voice; return stVoicePick() === 'heart' ? 'af_heart' : v.startsWith('my_') ? v : 'my_vrinda'; };
function stVoiceShow() { document.querySelectorAll('.apVoice button').forEach(b => { const on = b.dataset.v === stVoicePick(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); }
function stVoiceSet(v) {
  if (v === stVoicePick()) return;
  settings.stVoice = v; saveSettings(); stVoiceShow(); dlog('super teacher: voice', v);
  if (stv.swapVoice) stv.swapVoice();
}
function stVoiceBar() {
  const d = document.createElement('div'); d.className = 'apVoice'; d.setAttribute('role', 'group'); d.setAttribute('aria-label', "The Super Teacher's voice");
  for (const [v, name] of Object.entries(ST_VOICES)) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; b.textContent = name;
    b.title = v === 'maya' ? 'Read with Maya: natural Hindi and Hinglish, takes longer to start' : 'Read with Heart: starts quickly, an English voice';
    const on = v === stVoicePick(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    b.onclick = () => { Voice.primeReading(); stVoiceSet(v); }; d.appendChild(b);
  }
  return d;
}
// read text in that voice. The voice picked anew meanwhile goes on from the start of the sentence being said; to the
// callers it stays one reading (the same calls as voice.js readAloud, its parts and heard() counted over all of it).
// onStart(reading) is called at the start and again after each change of voice. Resolves to the reading
async function stRead(text, opts, onStart) {
  let said = [], left = text, r, again, closed = false;   // closed: stopped or steered, so a new voice does not start it again
  const reading = {
    get parts() { return [...said, ...r.parts]; }, heard: () => said.length + r.heard(),
    pause: () => r.pause(), resume: () => r.resume(), paused: () => r.paused(),
    stop: () => { closed = true; r.stop(); }, endAfterSentence: () => { closed = true; r.endAfterSentence(); },
  };
  const swap = () => {
    if (closed || again) return;
    const now = r.said();   // before the stop, which counts the sentence it cuts as said
    again = { said: [...said, ...now], left: r.parts.slice(now.length).join(' ') }; r.stop();
  };
  do {
    if (again) { said = again.said; left = again.left; }
    again = null; r = Voice.readAloud(left, { ...opts, voice: stVoiceId() });
    stv.swapVoice = swap; onStart(reading);
    try { await r.done; } finally { if (stv.swapVoice === swap) stv.swapVoice = null; }
  } while (again && again.left && !closed);
  return reading;
}
// read an answer aloud when its turn comes: the lesson's sentence ends first, a look-back playback pauses, and both
// carry on afterwards. Readings queue behind each other; the popup's ✕ stops one (Voice.stopReading).
// Resolves true once it was read, false if it was not (ended, steered before it began, or the voice failed).
function stSpeak(p, item, ad) {
  const g = stv.gen;
  const live = () => g === stv.gen && pops.includes(p) && !item.ended;
  const run = stv.chain.then(async () => {
    if (!live()) return false;
    let open; const gate = stv.gate = new Promise(r => { open = r; }); stv.open = open;
    let look = null, ok = false, btn = null, back = null;
    try {
      if (scrub && scrub.playing && !isPaused()) { setPaused(true); look = pausedAt; }
      // the lesson's line is said to its end. Real time, not the lesson clock (which stands still while paused, so a
      // pause during this wait would wait forever): a pause ends the wait (the paused line is silent), and so do ✕, a
      // steer or another session (live()). At most 30 s
      // (lineStarting: a lesson line already past the gate whose voice is still being made: it sounds first, then this)
      // (no cap while it is being made: Voice.play bounds that itself, and its audio would sound under this reading)
      // (the 30 s for a line that is sounding count from when it began to sound)
      for (let t0 = Date.now(); live() && !isPaused(); await sleep(150)) {
        if (lineStarting && lineStarting.gen === gen) { t0 = Date.now(); continue; }
        if (!Voice.speaking() || Date.now() - t0 >= 30000) break;
      }
      if (!live()) return false;   // ✕, a steer or another session meanwhile
      dlog('super teacher: reading the answer aloud,', item.a.length, 'chars');
      item.readStarted = true;
      stv.readingItem = item;
      const epoch = stv.noteEpoch, turn = liveTurn;   // a lesson question, ■ or the lesson ending meanwhile: no label (stBackNoteOff)
      const nb = ad.nextElementSibling; btn = nb && nb.querySelector('.apSpeak');
      const r = await stRead(readable(item.a), { keep: true }, x => { stv.reading = x; if (btn) btn.autoRead(x); });   // its button shows ⏸ while it reads (click: pause / resume)
      ok = !item.ended;
      if (r.heard() > 0 && epoch === stv.noteEpoch && turn) back = turn;
      if (item.cut) dlog('super teacher: reading stopped after', r.heard(), 'of', r.parts.length, 'sentences for the next question');
    } catch (e) {
      dlog('super teacher: read aloud failed', String(e.message || e));
      const n = document.createElement('div'); n.className = 'apA err apSpeakErr'; n.textContent = 'Could not read it aloud: ' + (e.message || e); ad.after(n);
    } finally {
      if (btn) btn.autoDone();
      if (stv.readingItem === item) { stv.reading = null; stv.readingItem = null; }
      if (stv.gate === gate) { stv.gate = null; stv.open = null; }
      // it was heard (to its end, or cut by ▶ or ✕) and the same lesson answer has more to say, which plays on now (not
      // paused, or paused only for this reading or by the Z that asked it, which stHoldDone lifts): that answer's next
      // line shows "Back to the lesson" (stBackNote)
      if (back && g === stv.gen && (!isPaused() || (look != null && pausedAt === look) || (stv.heldAt != null && pausedAt === stv.heldAt))
        && (queue.some(x => x.say != null && x.turn === back) || (currentItem && currentItem.say != null && currentItem.turn === back)
          || (back === liveTurn && streamingLive()))) stv.backNote = { turn: back };   // (currentItem: a line taken from the queue, waiting at the gate; if it already sounded, the idle end clears the note)
      open();
      if (look != null && pausedAt === look) setPaused(false);
    }
    return ok;
  });
  stv.chain = run.then(() => {}, () => {});
  return run;
}
// Z let go with a question: the pause Z made (if any) is now the Super Teacher's to lift
function stHoldTake(pause) { stv.hold++; if (pause != null) stv.heldAt = pause; }
// an answer asked with Z is done (read, failed, handed to the teacher, or ended with ✕): when it was the last one, the
// lesson Z paused plays on, unless the learner changed the pause meanwhile (▶ already played it) or it went to the teacher
function stHoldDone(why, resume = true) {
  if (stv.hold > 0) stv.hold--;
  if (stv.hold) return;
  const at = stv.heldAt; stv.heldAt = null;
  if (at == null) return;
  if (!resume) { dlog('super teacher: the lesson stays paused (' + why + ')'); return; }
  if (pausedAt !== at) { dlog('super teacher: the pause changed meanwhile: left as it is'); return; }
  dlog('super teacher: answered, the lesson plays on (' + why + ')'); setPaused(false);
}
// Z held while an answer is being read: it stops at the end of its sentence, and the next question goes on from there
// ▶ while the Super Teacher reads: the learner chose the lesson. The reading stops at once and nothing more of it (or of
// answers still waiting to be read) is read until they ask the Super Teacher again; that question goes on from where
// it was cut (stCutReading returns it once)
// (steer false: ■ or a new lesson question ended a paused reading: the next question to it is just a question)
function stInterrupt(steer = true) {
  if (!stv.reading || !stv.readingItem) return false;
  const item = stv.readingItem, r = stv.reading;
  if (steer) { item.cut = r; item.interrupted = true; stv.cutByPlay = item; } else item.ended = true;
  for (const p of pops) if (p.board) for (const x of p.thread) if (x !== item && x.done && !x.readStarted && !x.ended && !x.handoff) x.ended = true;
  r.stop();
  dlog('super teacher: ▶ pressed while it read: its reading stops; the lesson plays (asking it again goes on from there)');
  return true;
}
function stCutReading() {
  if (stv.cutByPlay) { const item = stv.cutByPlay; stv.cutByPlay = null; return item; }
  if (!stv.reading || !stv.readingItem) return null;
  const item = stv.readingItem, r = stv.reading; item.cut = r; r.endAfterSentence();
  dlog('super teacher: Z held while reading: stops at the end of the sentence');
  return item;
}
function stSteerNote(item) {
  if (!item) return '';
  if (item.cut) {
    const said = item.cut.parts.slice(0, item.cut.heard()), left = item.cut.parts.slice(said.length);   // the sentence being said is finished first
    if (!left.length) return '';
    return said.length ? `[I interrupted while your answer to “${clip(item.q, 80)}” was being read aloud, after “${clip(said[said.length - 1], 200)}”. Not read yet: “${clip(left.join(' '), 600)}”. Answer this message, then carry on with what of the rest still matters, without repeating what was said.] `
      : `[I interrupted your answer to “${clip(item.q, 80)}” before any of it was read aloud; it is on my screen but I did not listen to it. Answer this message, then add only what of that answer still matters.] `;
  }
  if (item.done) return `[I asked this before your last answer was read aloud; it is on my screen but I did not listen to it. Answer this message, then add only what of that answer still matters.] `;
  return `[I sent this while your last answer was still coming in; it is on my screen but was not read aloud. Answer this message, then add only what of that answer still matters.] `;
}
// the whole-board popup is the Super Teacher's: opened (or brought back) on the current tab
function stPop() {
  const had = pops.some(x => x.key === '*board*');
  openAskPop([]);   // opens it, or brings the lesson's one Super Teacher popup to this tab
  const p = pops.find(x => x.key === '*board*');
  if (!p) throw new Error('the Super Teacher popup did not open');
  if (!had) dlog('super teacher: opened by Z');
  $('#boardWrap').focus({ preventScroll: true });   // the board keeps the keys: Z again steers, space plays
  return p;
}
// ✕ on the Super Teacher's popup ends it: the answer streaming (closePop aborts it), its reading, the readings waiting.
// A lesson Z paused stays paused (▶ plays it)
function stClosed(p) {
  stv.cutByPlay = null;
  for (const x of p.thread) x.ended = true;
  Voice.stopReading(); Voice.resumeReading();
  if (stv.hold) dlog('super teacher: closed: its answers end and the lesson stays paused');
  stv.hold = 0; stv.heldAt = null;
  for (const x of p.thread) if (!x.done) { x.a = x.a || ''; x.done = true; }
}
// a session switch or reload: nothing of the last lesson's Super Teacher goes on
function stReset() { stv.cutByPlay = null; stBackNoteOff(); stv.gen++; stv.hold = 0; stv.heldAt = null; stv.chain = Promise.resolve(); Voice.resumeReading(); if (stv.open) { const o = stv.open; stv.gate = null; stv.open = null; o(); } }

// the lesson's first line after a Super Teacher reading (teacher.js runQueue): a small label at the bottom of the board
// says the lesson is back, with the plan task it is on. Only on a line of the answer the reading interrupted
let backNoteTimer = null;
stv.noteEpoch = 0;
function stBackNote(it) {
  if (!stv.backNote) return;
  const mine = it.turn === stv.backNote.turn; stv.backNote = null;
  if (!mine) return;
  const nx = todoNext(), n = $('#backNote');
  n.textContent = '↩ Back to the lesson' + (nx ? ' · ' + nx.task : '');
  n.hidden = false; n.classList.remove('out');
  dlog('super teacher: back to the lesson' + (nx ? ' (task ' + nx.n + ')' : ''));
  clearTimeout(backNoteTimer); backNoteTimer = setTimeout(() => n.classList.add('out'), 4000);
}
$('#backNote').addEventListener('transitionend', e => { if (e.target.classList.contains('out')) e.target.hidden = true; });
// a lesson question, ■, a look-back or the lesson going idle: no label is due any more, and one on screen goes.
// A pause (keepReading) only drops a label waiting for its line: a reading still going may earn one when ▶ cuts it
function stBackNoteOff(keepReading = false) {
  stv.backNote = null; if (!keepReading) stv.noteEpoch++;
  clearTimeout(backNoteTimer); const n = $('#backNote'); n.hidden = true; n.classList.remove('out');
}
