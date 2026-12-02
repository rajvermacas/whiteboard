// What Boardy keeps knowing about the lesson beyond the last few messages, given to the teacher with every question:
//  - the outline: which parts were really taught (their lines played), not only planned
//  - what the learner found hard, from what they did (looked back, slowed down, asked again, said it was unclear)
//  - notes on the earlier lesson: what was explained, terms and examples used, kept by a short model call as messages
//    fall out of the conversation the teacher is sent (the last HIST_WINDOW messages)
const HIST_WINDOW = 8;

// ---------------------------------------------------------------- outline
// A deep answer's plan says which parts it teaches (applyPlan): they are "being taught" until every line that answer
// streamed has played (lines: set when its stream ends), and only then done
const playedLines = key => steps.filter(st => st.t === key && st.by === 'teacher' && st.say).length;   // a line said again on coming back is not recorded again
function settleOutline() {
  const o = lesson && lesson.outline, p = o && o.pending;
  if (!p || p.lines == null || playedLines(p.key) < p.lines) return;   // lines null: still streaming, or stopped before its end (so not taught)
  o.done = Math.max(o.done, p.upTo); delete o.pending; dlog('outline: part', p.upTo, 'taught (all its lines played)'); saveSoon();
}
function outlineStreamed(turn, failed) {
  const p = lesson && lesson.outline && lesson.outline.pending;
  if (p && p.key === turn.key && failed) { delete lesson.outline.pending; saveSoon(); return; }   // it failed: that part is not taught (and the course does not move on)
  if (p && p.key === turn.key) { p.lines = turn.saidLines || 0; settleOutline(); const g = gen; setTimeout(() => { if (gen === g) nextChapter(); }, 1500); }   // its lines may all have played before the stream ended
}
// A course goes on by itself: once a chapter has played to its end, the next one is asked for, unless the learner is
// doing something else (a question waiting or set aside, paused, looking back, dictating, drawing, another lesson part
// running). ■ stop stops it (courseHalted); the "Continue: chapter N" chip still works any time
let courseHalted = false;   // ■ stop pressed: no chapter starts by itself until the learner asks something (chat.js ask)
const courseNextQ = o => `Continue the course with chapter ${o.done + 1}: ${o.parts[o.done]}.`;
function nextChapter() {
  settleOutline();
  const o = lesson && lesson.outline;
  if (courseHalted || !o || !o.course || o.pending || o.done >= o.parts.length) return;
  if (queueRunning || streamingLive() || pendingHeld.size || parked || isPaused() || scrub || micBusy() || penMode || sendsPending) return;
  dlog('course: chapter', o.done, 'done, starting chapter', o.done + 1, 'of', o.parts.length);
  ask(courseNextQ(o));
}
function outlinePrompt() {
  settleOutline();
  const o = lesson && lesson.outline;
  if (!o || o.done >= o.parts.length) return '';
  const p = o.pending, said = p ? playedLines(p.key) : 0;
  const mark = i => i < o.done ? '✓' : p && i < p.upTo ? '▶' : '·';
  const unit = o.course ? 'chapters' : 'parts';
  return `\n${o.course ? 'COURSE' : 'LESSON'} IN PROGRESS (✓ taught: ${o.done} of ${o.parts.length} ${unit}${p ? `; ▶ started, not finished: ${said} line${said === 1 ? '' : 's'} of it played so far, so do not treat it as taught` : ''}):\n${o.parts.map((x, i) => `${mark(i)} ${i + 1}. ${x}`).join('\n')}\n`;
}

// ---------------------------------------------------------------- what the learner found hard
// k: lookback (went back to a line), slower (slowed the lesson down at a line), again (asked again: a second opinion),
// unclear (said it was unclear). Kept on the lesson, so a reload or a later visit still knows
const UNCLEAR = /\b(don'?t|do not|didn'?t|did not|still( don'?t)?) (get|understand|follow)|confus|unclear|lost me|makes? no sense|explain (it |that |this )?again|samajh (nahi|nhi|ni)|nahi samjh|kya matlab/i;
function noteSignal(k, line, q) {
  if (!lesson || !line) return;
  const s = lesson.signals || (lesson.signals = []);
  if (q && s.some(x => x.q === clip(q, 140))) return;   // the same question, said unclear and then sent for a second opinion
  s.push({ k, line: clip(line, 160), q: q ? clip(q, 140) : undefined, at: Date.now() });
  if (s.length > 40) s.splice(0, s.length - 40);
  dlog('signal:', k, JSON.stringify(clip(line, 60)), q ? '· ' + JSON.stringify(clip(q, 60)) : '');
  saveSoon();
}
// stepping back passes several lines: the one the learner stops on (no further step for 1.5 s) is the one that counts
let lookTimer = null;
function noteLookback(line) { clearTimeout(lookTimer); const L = lesson; lookTimer = setTimeout(() => { if (lesson === L) noteSignal('lookback', line); }, 1500); }
const lineNow = () => { const m = momentOf(scrub ? scrub.i : undefined); return m ? m.said[m.said.length - 1] : ''; };
function signalsPrompt() {
  const s = (lesson && lesson.signals) || [];
  if (!s.length) return '';
  const rows = [], seen = new Map();
  for (const x of [...s].reverse()) {
    if (x.k === 'lookback') { const n = seen.get(x.line); if (n) { n.c++; continue; } const r = { c: 1, line: x.line }; seen.set(x.line, r); rows.push(() => `- looked back ${r.c > 1 ? r.c + ' times ' : ''}at “${r.line}”`); }
    else if (x.k === 'slower') rows.push(() => `- slowed the lesson down while you said “${x.line}”`);
    else rows.push(() => `- ${x.k === 'again' ? 'asked again' : 'said it was unclear'}: “${x.q}” (at “${x.line}”)`);
    if (rows.length >= 6) break;
  }
  return `\nWHAT THE LEARNER FOUND HARD (from what they did in this lesson, newest first). Where it touches what you explain now, go slower there: start from the idea they are missing, with a worked example; do not just repeat the same words:\n${rows.map(f => f()).join('\n')}\n`;
}

// ---------------------------------------------------------------- notes on the earlier lesson
// lesson.notes = { text, upTo }: upTo messages (of the lesson's user/assistant messages) are summarised in text. Updated
// when an answer's stream ends, for the messages the next question will no longer send in full
let notesBusy = null;
const histMsgs = () => chat.filter(m => m.role === 'user' || m.role === 'assistant');
function updateNotes() {
  if (!lesson || notesBusy) return;
  const L = lesson, all = histMsgs(), upTo = Math.max(0, all.length + 1 - HIST_WINDOW);   // +1: the next question
  const n = L.notes || { text: '', upTo: 0 };
  if (upTo <= n.upTo) return;
  const fresh = all.slice(n.upTo, upTo).map(m => m.role === 'user' ? `LEARNER: ${clip(m.text, 400)}` : `TEACHER: ${clip(m.text || '(drew only)', 1800)}`).join('\n\n');
  const model = settings.model || (models[0] && models[0].id);
  notesBusy = quickText(model, L.session + '-notes', [
    { role: 'system', content: 'You keep the notes a teacher reads to remember an ongoing whiteboard lesson. Merge the new part of the lesson into the notes. Plain text, at most 1200 characters, three short sections: COVERED (what was explained, in order, one line each), TERMS AND EXAMPLES (the terms defined, the numbers, examples and analogies used, so they are reused, not contradicted), THE LEARNER (what they asked about, what they found hard or got wrong). Facts from the lesson only. Reply with the notes only.' },
    { role: 'user', content: `THE NOTES SO FAR:\n${n.text || '(none yet)'}\n\nTHE NEW PART OF THE LESSON:\n${fresh}` }])
    .then(out => {
      const text = String(out || '').trim();
      if (!text) throw new Error('the model wrote no notes');
      if (lesson !== L) return;
      L.notes = { text: text.slice(0, 1600), upTo }; saveSoon(); dlog('notes: updated, now covering', upTo, 'messages');
    })
    .catch(e => dlog('notes: update failed (tried again after the next answer):', String(e && e.message || e)))
    .finally(() => { notesBusy = null; });
}
function notesPrompt() {
  const n = lesson && lesson.notes;
  return n && n.text ? `\nEARLIER IN THIS LESSON (your notes on what came before the conversation below; build on them, reuse their terms and examples, do not re-teach what is covered unless asked):\n${n.text}\n` : '';
}
