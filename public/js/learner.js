// The learner profile: the teacher's own notes on how this learner learns, kept across every lesson (server
// learner/profile.json), so each lesson is taught the way they learn best and the notes grow with them.
// Once an answer has played to its end and the lesson holds enough new evidence since the notes last took it in (new
// questions, steers, hard spots from memory.js noteSignal, questions to the Super Teacher), the model rewrites the notes
// with it, in the background. Every question carries the notes (prompt.js historyPrompt). A failed or clashing update
// changes nothing and is tried again after the next answer.
// What the notes have taken in: each chat message and Super Teacher note gets .learnt; lesson.learntAt is the time of the last signal taken in.
let learnBusy = null;
const LEARN_MIN_QS = 2;   // new questions before the notes are updated (one is enough with a hard spot)
const LEARN_SYSTEM = `You keep a whiteboard teacher's notes on one learner, built up across all of their lessons, so that every next lesson is taught the way this learner learns best. You get the notes so far and what happened in a lesson since they were last updated: the learner's questions and steers, what the teacher said, and what the learner did (looked back at a line, slowed the lesson down at it, said it was unclear, asked again for a second opinion, asked the Super Teacher, a second tutor). Rewrite the notes with this lesson taken in. Plain text under these headings, in this order:
1. HOW THEY LEARN BEST: the explanations, examples, analogies, drawings, pace, depth and language that work for them, each with its evidence.
2. WHAT THEY FIND HARD, AND WHY: each topic or kind of idea they struggled with, the lesson it came from, and your best reading of the cause (a missing prerequisite, too abstract without a concrete example, too fast, unexplained jargon, a skipped step, too many new terms at once).
3. WHAT CLEARED IT UP: what finally made a hard idea click for them, when something did.
4. WHAT THEY KNOW: topics they have learned well, to build on rather than teach again.
5. HABITS: how they study (deep dives or quick questions, steering mid-answer, looking back, the language they write in, where they tend to lose track).
6. HOW TO TEACH THEM: 3-7 short, concrete instructions for the teacher that follow from the above.
Keep what still holds, change what this lesson contradicts, merge repeats. A pattern seen in several lessons counts more than one seen once: say how often. Only what the lessons show about how they learn, nothing else about the person. At most about 600 words. Reply with the notes only.`;

// what this lesson holds that the notes have not taken in yet
function learnEvidence(L) {
  // the plan's own "teach the next task" questions are the app's, not the learner's (teacher.js userMsg.auto)
  const msgs = histMsgs().filter(m => !m.learnt && !m.auto), sigs = (L.signals || []).filter(x => x.at > (L.learntAt || 0)), notes = ((L.st && L.st.notes) || []).filter(x => !x.learnt);
  return { msgs, sigs, notes, qs: msgs.filter(m => m.role === 'user').length + notes.length };
}
function learnSoon() {
  if (!lesson || learnBusy) return;
  const L = lesson, ev = learnEvidence(L);
  if (ev.qs < LEARN_MIN_QS && !(ev.qs && ev.sigs.length)) return;
  const said = m => m.role === 'user' ? transcriptLine(m) : clip(transcriptLine(m), 1200);
  // the newest messages that fit; older ones stay not taken in, for the next update
  // (the newest always goes, cut to the budget if it alone is longer)
  let room = 40000, from = ev.msgs.length;
  while (from > 0) { const n = said(ev.msgs[from - 1]).length + 2; if (n > room && from < ev.msgs.length) break; room -= n; from--; }
  const msgs = ev.msgs.slice(from);
  const text = `LESSON: "${L.topic || 'Untitled'}"${msgs.length < ev.msgs.length ? ` (its newest part; the rest comes in the next update)` : ''}\n\n${msgs.map(m => clip(said(m), 40000)).join('\n\n')}`
    + (ev.sigs.length ? `\n\nWHAT THE LEARNER DID:\n${ev.sigs.map(x => `- ${x.k === 'lookback' ? 'looked back at' : x.k === 'slower' ? 'slowed the lesson down at' : x.k === 'again' ? `asked again (“${x.q}”) at` : `said it was unclear (“${x.q}”) at`} “${x.line}”`).join('\n')}` : '')
    + (ev.notes.length ? `\n\nTHE LEARNER ASKED THE SUPER TEACHER:\n${ev.notes.map(x => `- “${x.q}” · it answered: “${clip(x.a, 400)}”`).join('\n')}` : '');
  const model = settings.model, t0 = Date.now();
  dlog('learner profile: taking in', msgs.length + (msgs.length < ev.msgs.length ? ' of ' + ev.msgs.length : ''), 'messages,', ev.sigs.length, 'hard spots,', ev.notes.length, 'Super Teacher questions of', JSON.stringify(L.topic));
  learnBusy = (async () => {
    const cur = await fetch('/api/learner').then(r => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); });
    const ask = () => quickText(model, L.session + '-learn', [
      { role: 'system', content: LEARN_SYSTEM },
      { role: 'user', content: `THE NOTES SO FAR:\n${cur.profile || '(none yet: this is the first lesson they take in)'}\n\nWHAT HAPPENED SINCE:\n${text}` }], AbortSignal.timeout(300000));
    const profile = String(await ask() || '').trim() || String(await ask() || '').trim();   // tried once more if it came back empty
    if (!profile) throw new Error('the model wrote no notes');
    if (profile.length > 20000) throw new Error(`the model wrote ${profile.length} characters of notes, more than the 20000 kept`);
    // another lesson opened meanwhile: its save already went without these marks, so nothing is written (asked again there)
    if (lesson !== L) throw new Error('another lesson was opened meanwhile');
    const r = await fetch('/api/learner', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile, base: cur.updatedAt }) });
    if (!r.ok) throw new Error(r.status === 409 ? 'the notes were updated meanwhile (another window)' : r.status === 404 ? 'the server is older than this page: restart it (npm start)' : 'http ' + r.status);
    for (const m of [...msgs, ...ev.notes]) m.learnt = true;
    if (ev.sigs.length) L.learntAt = ev.sigs[ev.sigs.length - 1].at;
    saveSoon();
    const doc = await r.json();
    if (learnHist && learnHist.session === L.session) { learnHist.profile = doc.profile; learnHist.profileAt = doc.updatedAt; }
    dlog('learner profile: updated in', Math.round((Date.now() - t0) / 1000) + 's,', doc.profile.length, 'chars');
  })().catch(e => {
    const why = String(e && e.message || e); dlog('learner profile: update failed (tried again after the next answer):', why);
    if (lesson === L) bubble({ role: 'system', text: `Could not update what the teacher knows about how you learn (${why}). It is tried again after the next answer.` });
  })
    .finally(() => { learnBusy = null; });
}
