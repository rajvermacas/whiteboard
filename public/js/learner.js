// The learner profile: the teacher's own notes on how this learner learns, kept across every lesson (server
// learner/profile.json), so each lesson is taught the way they learn best and the notes grow with them.
// Once an answer has played to its end and the lesson holds enough new evidence since the notes last took it in (new
// questions, steers, hard spots from memory.js noteSignal, questions to the Super Teacher), the model rewrites the notes
// with it, in the background; a second, separate model call reviews that rewrite (passes or corrects it) before it
// is saved. Every question carries the notes (prompt.js historyPrompt). A failed or clashing update
// changes nothing and is tried again after the next answer.
// What the notes have taken in: each chat message and Super Teacher note gets .learnt; lesson.learntAt is the time of the last signal taken in.
let learnBusy = null;
const LEARN_MIN_QS = 2;   // new questions before the notes are updated (one is enough with a hard spot)
// the notes' six headings, the same for the writer, its review and the check of a correction
const LEARN_HEADINGS = ['HOW THEY LEARN BEST', 'WHAT THEY FIND HARD, AND WHY', 'WHAT CLEARED IT UP', 'WHAT THEY KNOW', 'HABITS', 'HOW TO TEACH THEM'];
const LEARN_SYSTEM = `You keep a whiteboard teacher's notes on one learner, built up across all of their lessons, so that every next lesson is taught the way this learner learns best. You get the notes so far and what happened in a lesson since they were last updated: the learner's questions and steers, what the teacher said, and what the learner did (looked back at a line, slowed the lesson down at it, said it was unclear, asked again for a second opinion, asked the Super Teacher, a second tutor). Rewrite the notes with this lesson taken in. Plain text under these headings, in this order:
1. ${LEARN_HEADINGS[0]}: the explanations, examples, analogies, drawings, pace, depth and language that work for them, each with its evidence.
2. ${LEARN_HEADINGS[1]}: each topic or kind of idea they struggled with, the lesson it came from, and your best reading of the cause, hedged ("likely") and saying what it rests on (a missing prerequisite, too abstract without a concrete example, too fast, unexplained jargon, a skipped step, too many new terms at once).
3. ${LEARN_HEADINGS[2]}: what finally made a hard idea click for them, when something did.
4. ${LEARN_HEADINGS[3]}: topics they have learned well, to build on rather than teach again.
5. ${LEARN_HEADINGS[4]}: how they study (deep dives or quick questions, steering mid-answer, looking back, the language they write in, where they tend to lose track).
6. ${LEARN_HEADINGS[5]}: 3-7 short, concrete instructions for the teacher that follow from the above.
Under a heading with no evidence yet, write "nothing yet". Keep what still holds, change what this lesson contradicts or supersedes, merge repeats. A pattern the notes already had that this lesson shows again counts more: say so ("seen again"). Only what the lessons show about how they learn, nothing else about the person. At most about 600 words. Reply with the notes only (when a later message asks you to review them, do what it asks instead).`;
// a second, separate step checks the rewrite before it is saved: it either passes it as it is or corrects it. It goes in
// the same conversation (the writer's evidence is already there and cached), as a new turn after the draft
const LEARN_REVIEW = `Now review the notes you just wrote, as a careful second reader, before they are saved. Check:
1. Nothing is invented, and nothing about the person beyond how they learn. A cause of a difficulty is an inference and that is fine, as long as it names what it rests on and is hedged ("likely", "seems"). An earlier note that this lesson contradicts or supersedes should be changed: that is not an error.
2. This lesson's new evidence is in, and nothing from the earlier notes that still holds was lost just for being old: patterns from earlier lessons are what make these notes worth keeping. Merging repeats and rewording are fine. To stay within about 600 words (that limit holds), cut wordiness and duplicates first, then the most weakly evidenced detail, whichever lesson it came from.
3. It reads this lesson right: what the learner found hard and its likely cause, what cleared it up, what they now know.
4. The six headings, in order (${LEARN_HEADINGS.join('; ')}), each with something under it ("nothing yet" when there is no evidence), and ${LEARN_HEADINGS[5]} follows from the rest.
Reply with the verdict on the first line, nothing before it. If the notes pass, reply with just: OK
Otherwise the line CORRECTED, then the corrected notes in full under the same six headings, then nothing else.`;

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
  const same = () => lesson && lesson.session === L.session;   // (a rename makes a new lesson object of the same session)
  learnBusy = (async () => {
    const cur = await fetch('/api/learner').then(r => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); });
    const messages = [
      { role: 'system', content: LEARN_SYSTEM },
      { role: 'user', content: `THE NOTES SO FAR:\n${cur.profile || '(none yet: this is the first lesson they take in)'}\n\nWHAT HAPPENED SINCE:\n${text}` }];
    const ask = () => quickText(model, L.session + '-learn', messages, AbortSignal.timeout(300000));
    const reply = String(await ask() || '').trim() || String(await ask() || '').trim();   // tried once more if it came back empty
    // the notes start at their first heading (a preamble or an opening fence is not part of them; nor a closing fence at the end)
    const unfenced = learnUnwrap(reply.split('\n')).join('\n'), start = unfenced.search(learnHead(0));
    const draft = (start < 0 ? unfenced : unfenced.slice(start)).replace(/\n\s*```\s*$/, '').trim();
    if (!draft) throw new Error('the model wrote no notes');
    learnCheck(draft, cur.profile, 'the notes the model wrote');   // before paying for the review
    if (!same()) throw new Error('another lesson was opened meanwhile');
    const verdict = await learnReview(model, L, messages, draft);
    // a correction may not gut the draft either: measured against the longer of the draft and the old notes
    const profile = verdict === 'OK' ? draft : learnCheck(verdict, draft.length > (cur.profile || '').length ? draft : cur.profile, "the review's corrected notes");
    // another lesson opened meanwhile: its save already went without these marks, so nothing is written (asked again there)
    if (!same()) throw new Error('another lesson was opened meanwhile');
    const r = await fetch('/api/learner', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile, base: cur.updatedAt }) });
    if (!r.ok) throw new Error(r.status === 409 ? 'the notes were updated meanwhile (another window)' : r.status === 404 ? 'the server is older than this page: restart it (npm start)' : 'http ' + r.status);
    for (const m of [...msgs, ...ev.notes]) m.learnt = true;
    if (ev.sigs.length) for (const x of new Set([L, same() ? lesson : L])) x.learntAt = ev.sigs[ev.sigs.length - 1].at;
    saveSoon();
    const doc = await r.json();
    if (learnHist && learnHist.session === L.session) { learnHist.profile = doc.profile; learnHist.profileAt = doc.updatedAt; }
    dlog('learner profile: updated in', Math.round((Date.now() - t0) / 1000) + 's,', doc.profile.length, 'chars');
  })().catch(e => {
    const why = String(e && e.message || e); dlog('learner profile: update failed (tried again after the next answer):', why);
    if (same()) bubble({ role: 'system', text: `Could not update what the teacher knows about how you learn (${why}). It is tried again after the next answer.` });
  })
    .finally(() => { learnBusy = null; });
}

// a fence may wrap the whole reply (nothing after it), or the corrected notes after the verdict line (commentary
// after it is dropped); fences inside the notes stay. A reply that is something else after a fence has no verdict
const learnFence = l => /^\s*```/.test(l);
function learnUnwrap(ls, strict) {
  const i = ls.findIndex(l => l.trim()); if (i < 0 || !learnFence(ls[i])) return ls;
  let j = ls.length - 1; while (j > i && !learnFence(ls[j])) j--;
  if (strict && j > i && ls.slice(j + 1).some(l => l.trim())) return ls;
  return j > i ? ls.slice(i + 1, j) : ls.slice(i + 1);
}
// the separate review of a rewrite (LEARN_REVIEW), as the next turn of the writer's conversation: 'OK', or the
// corrected notes. The verdict is the reply's first line (markdown and a fence around it are fine); an OK with anything
// after it, or a CORRECTED anywhere besides, is ambiguous and fails the update. Corrected notes start at their first heading
async function learnReview(model, L, messages, draft) {
  const ask = () => quickText(model, L.session + '-learn', [...messages, { role: 'assistant', content: draft }, { role: 'user', content: LEARN_REVIEW }], AbortSignal.timeout(300000));
  const out = String(await ask() || '').trim() || String(await ask() || '').trim();   // tried once more if it came back empty
  const lines = learnUnwrap(out.split('\n'), true), first = lines.findIndex(l => l.trim());
  const verdict = first < 0 ? null : /^[\s*_#>`]*(OK|CORRECTED)\b[\s*_`.:!—-]*(.*)$/i.exec(lines[first]);
  if (!verdict) throw new Error('the review of the notes gave no verdict' + (out ? ': ' + JSON.stringify(clip(out, 80)) : ''));
  const rest = learnUnwrap(lines.slice(first + 1)).join('\n').trim();
  if (verdict[1].toUpperCase() === 'OK') {
    if (verdict[2].trim() || rest) throw new Error('the review said OK but went on: ' + JSON.stringify(clip(out, 80)));
    dlog('learner profile: the review passed the rewrite'); return 'OK';
  }
  const body = [verdict[2], rest].join('\n'), start = body.search(learnHead(0));
  if (start < 0) throw new Error("the review's corrected notes do not start with " + LEARN_HEADINGS[0]);
  dlog('learner profile: the review corrected the rewrite');
  return body.slice(start).trim();
}
// a heading at a line start ("2. HABITS:", "**HABITS**", "## HABITS")
const learnHead = i => new RegExp('^[ \\t*_#>]*(?:\\d+[.)][ \\t]*)?[*_]*' + LEARN_HEADINGS[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[*_]*\\s*:?', 'im');
// notes about to be saved: all six headings at line starts, in order, each with something under it; within 20000
// characters; and not much shorter than the notes they replace (an update adds to them, it does not gut them)
function learnCheck(notes, before, what) {
  // each heading is looked for after the one before it, so a heading's words in an earlier section's text do not count
  const at = []; let from = 0;
  for (let i = 0; i < LEARN_HEADINGS.length; i++) { const k = from < 0 ? -1 : notes.slice(from).search(learnHead(i)); at.push(k < 0 ? -1 : from + k); from = k < 0 ? -1 : from + k + 1; }
  const bad = LEARN_HEADINGS.filter((h, i) => at[i] < 0);
  if (bad.length) throw new Error(`${what} lack the heading${bad.length > 1 ? 's' : ''} ${bad.join(', ')} (or have them out of order)`);
  const empty = LEARN_HEADINGS.filter((h, i) => !notes.slice(at[i], i < 5 ? at[i + 1] : notes.length).replace(learnHead(i), '').trim());
  if (empty.length) throw new Error(`${what} have nothing under ${empty.join(', ')}`);
  if (notes.length > 20000) throw new Error(`${what} came to ${notes.length} characters, more than the 20000 kept`);
  const floor = Math.min((before || '').length * 0.6, 2000);
  if (notes.length < floor) throw new Error(`${what} are much shorter than the notes they would replace (${notes.length} of ${(before || '').length} characters)`);
  return notes;
}
