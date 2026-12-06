// The learner profile: the teacher's own notes on how this learner learns, kept across every lesson (server
// learner/profile.json), so each lesson is taught the way they learn best and the notes grow with them.
// After an answer has played to its end, when the open lesson holds enough new evidence since the notes last took it in
// (new questions, steers, hard spots from memory.js noteSignal, questions to the Super Teacher), the model rewrites the
// notes with it, in the background; a second, separate model call reviews that rewrite (passes or corrects it) before
// it is saved. Then any other session with evidence not taken in yet (left before its update ran) is taken in, one at a
// time. Every question carries the notes (prompt.js historyPrompt). A failed or clashing update changes nothing and is
// tried again after the next answer. How far each session has been taken in lives on the server with the notes
// (profile.json taken), so switching sessions never cancels an update and nothing is taken in twice. Only questions with
// a time (asked since the profile began, teacher.js userMsg.at) count: older sessions never feed it.
let learnBusy = null, learnAgain = false, learnStampLast = 0;
const learnFailed = new Map();   // session id → when its update last failed: skipped for LEARN_RETRY_MS, so one bad session does not fail every answer
const LEARN_RETRY_MS = 10 * 60 * 1000;
// the time stamped on a question, hard spot or Super Teacher question: never the same twice, so "after" is never ambiguous
function learnStamp() { learnStampLast = Math.max(Date.now(), learnStampLast + 1); return learnStampLast; }
const LEARN_MIN_QS = 2;   // new questions in the open lesson before its notes are updated (one is enough with a hard spot)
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

// what a session (d: { session, topic, chat, signals, notes }) holds that the notes have not taken in since `taken`,
// counting only from its first timed question; the oldest first, up to the budget (the rest goes in the next update).
// upTo: how far this update takes it in
function learnEvidence(d, taken) {
  // timed: a question with a time (the plan's own "teach the next task" questions too, so their answers are bounded like
  // any other; they show as the plan going on, not as the learner's words, and do not count as questions)
  const timed = m => m.role === 'user' && Number.isFinite(m.at);
  const fresh = [...d.chat.filter(m => timed(m) && !m.auto).map(m => m.at), ...d.notes.filter(x => Number.isFinite(x.at)).map(x => x.at)];
  if (!fresh.length) return null;
  const since = Math.max(Number(taken) || 0, Math.min(...fresh) - 1);
  const said = m => m.auto ? '(THE LESSON PLAN WENT ON TO ITS NEXT PART)' : m.role === 'user' ? transcriptLine(m) : clip(transcriptLine(m), 1200);
  const first = d.chat.findIndex(m => timed(m) && m.at > since);
  let all = first < 0 ? [] : d.chat.slice(first).filter(m => m.role === 'user' || m.role === 'assistant');
  // only finished exchanges: the window ends before the first question whose answer (the first teacher message after
  // it) is still being answered or played in this page (d.live); an answer that failed, was dropped or outlived a
  // reload is as finished as it will get
  const open = all.findIndex((m, i) => { if (!timed(m)) return false; const a = all.slice(i + 1).find(x => x.role === 'assistant'); return !!a && d.live.has(a); });
  if (open >= 0) all = all.slice(0, open);
  let room = 40000, n = 0;
  while (n < all.length) { const k = said(all[n]).length + 2; if (k > room && n) break; room -= k; n++; }
  // a cut falls just before a question, so an answer is never split from the next part (back to the last question that
  // fits; if even the first question and its answer do not fit, that whole exchange goes)
  if (n < all.length) { let k = n; while (k > 0 && !timed(all[k])) k--; if (!k) { k = n; while (k < all.length && !timed(all[k])) k++; } n = k; }
  const msgs = all.slice(0, n), rest = d.chat.slice(first < 0 ? d.chat.length : first).filter(m => timed(m) && !msgs.includes(m));
  const cut = rest[0], till = cut ? cut.at : Infinity;   // hard spots and Super Teacher questions after it wait for it
  const sigs = d.signals.filter(x => x.at > since && x.at < till), notes = d.notes.filter(x => Number.isFinite(x.at) && x.at > since && x.at < till);
  const upTo = Math.max(0, ...msgs.filter(timed).map(m => m.at), ...sigs.map(x => x.at), ...notes.map(x => x.at));
  const qs = msgs.filter(m => m.role === 'user' && !m.auto).length + notes.length;
  if (!msgs.length && !notes.length) return null;   // nothing finished to take in (hard spots alone wait for the next exchange)
  const text = `LESSON: "${d.topic || 'Untitled'}"${cut ? ' (its earlier part; the rest comes in the next update)' : ''}\n\n${msgs.map(m => clip(said(m), 40000)).join('\n\n')}`
    + (sigs.length ? `\n\nWHAT THE LEARNER DID:\n${sigs.map(x => `- ${x.k === 'lookback' ? 'looked back at' : x.k === 'slower' ? 'slowed the lesson down at' : x.k === 'again' ? `asked again (“${x.q}”) at` : `said it was unclear (“${x.q}”) at`} “${x.line}”`).join('\n')}` : '')
    + (notes.length ? `\n\nTHE LEARNER ASKED THE SUPER TEACHER:\n${notes.map(x => `- “${x.q}” · it answered: “${clip(x.a, 400)}”`).join('\n')}` : '');
  return { msgs, sigs, notes, qs, upTo, text };
}
const learnOf = (id, topic, chatList, L, live = new Set()) => ({ session: id, topic, chat: chatList, signals: (L && L.signals) || [], notes: (L && L.st && L.st.notes) || [], live });
// the open lesson's answers still being answered or played: the live one, the set-aside ones, those with lines queued
const learnLive = () => new Set([liveTurn, parked && parked.turn, ...forks.map(f => f.turn), ...queue.map(x => x.turn)].filter(t => t && t.msg && !t.msg.done).map(t => t.msg));

// after an answer (teacher.js) and when a session opens (timeline.js applySession): the open lesson, if it has enough
// new evidence, then every other session with evidence left over. One run at a time; a call meanwhile runs it again after
function learnSoon() {
  if (!lesson) return;
  if (learnBusy) { learnAgain = true; return; }
  const open = learnOf(lesson.session, lesson.topic, chat.slice(), lesson, learnLive());
  // each session on its own: one that fails is reported, left for LEARN_RETRY_MS, and the others still go
  const one = async (id, topic, run) => {
    if (Date.now() - (learnFailed.get(id) || 0) < LEARN_RETRY_MS) return;
    try { await run(); learnFailed.delete(id); }
    catch (e) {
      learnFailed.set(id, Date.now()); learnStatus(null);
      const why = String(e && e.message || e); dlog('learner profile: update from', JSON.stringify(topic), 'failed (tried again in 10 minutes):', why);
      if (!lesson || id !== lesson.session) { learnStatus('failed', topic, why); return; }   // not the lesson on screen (left behind, or left meanwhile): the header label says so, no chat note   // a session left behind: the header label says so, no chat note
      bubble({ role: 'system', text: `Could not update what the teacher knows about how you learn from “${topic || 'Untitled'}” (${why}). It is tried again in 10 minutes.` });
    }
  };
  learnBusy = (async () => {
    await one(open.session, open.topic, () => learnRun(open, ev => ev.qs >= LEARN_MIN_QS || (ev.qs && ev.sigs.length)));
    let list = [];
    await one('pending', 'the sessions left behind', async () => {
      const r = await fetch('/api/learner/pending?exclude=' + encodeURIComponent(open.session));
      if (!r.ok) throw new Error(r.status === 404 ? 'the server is older than this page: restart it (npm start)' : 'http ' + r.status);
      list = (await r.json()).sessions;
    });
    for (const p of list) await one(p.id, p.topic, async () => {
      const f = await fetch('/api/sessions/' + encodeURIComponent(p.id));
      if (!f.ok) throw new Error('http ' + f.status + ' reading the session');
      const d = await f.json();
      await learnRun(learnOf(p.id, d.lesson && d.lesson.topic, Array.isArray(d.chat) ? d.chat : [], d.lesson), ev => true);   // a session left behind: whatever it has (even only the plan going on, so it is never left pending)
    });
  })().finally(() => { learnBusy = null; if (learnAgain) { learnAgain = false; learnSoon(); } });
}

// one session's update: its evidence since the notes last took it in, if `enough`, rewritten into the notes, reviewed,
// checked and saved with how far it was taken in
async function learnRun(d, enough) {
  const cur = await fetch('/api/learner').then(r => { if (!r.ok) throw new Error(r.status === 404 ? 'the server is older than this page: restart it (npm start)' : 'http ' + r.status); return r.json(); });
  if (!cur.taken || typeof cur.taken !== 'object') throw new Error('the server is older than this page: restart it (npm start)');
  const ev = learnEvidence(d, cur.taken[d.session]);
  if (!ev || !ev.upTo || !enough(ev)) return;
  const model = settings.model, t0 = Date.now();
  dlog('learner profile: taking in', ev.msgs.length, 'messages,', ev.sigs.length, 'hard spots,', ev.notes.length, 'Super Teacher questions of', JSON.stringify(d.topic));
  learnStatus('busy', d.topic);
  const messages = [
    { role: 'system', content: LEARN_SYSTEM },
    { role: 'user', content: `THE NOTES SO FAR:\n${cur.profile || '(none yet: this is the first lesson they take in)'}\n\nWHAT HAPPENED SINCE:\n${ev.text}` }];
  const ask = () => quickText(model, d.session + '-learn', messages, AbortSignal.timeout(300000));
  const reply = String(await ask() || '').trim() || String(await ask() || '').trim();   // tried once more if it came back empty
  // the notes start at their first heading (a preamble or an opening fence is not part of them; nor a closing fence at the end)
  const unfenced = learnUnwrap(reply.split('\n')).join('\n'), start = unfenced.search(learnHead(0));
  const draft = (start < 0 ? unfenced : unfenced.slice(start)).replace(/\n\s*```\s*$/, '').trim();
  if (!draft) throw new Error('the model wrote no notes');
  learnCheck(draft, cur.profile, 'the notes the model wrote');   // before paying for the review
  const verdict = await learnReview(model, d.session, messages, draft);
  // a correction may not gut the draft either: measured against the longer of the draft and the old notes
  const profile = verdict === 'OK' ? draft : learnCheck(verdict, draft.length > (cur.profile || '').length ? draft : cur.profile, "the review's corrected notes");
  const r = await fetch('/api/learner', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile, base: cur.updatedAt, session: d.session, upTo: ev.upTo }) });
  if (!r.ok) throw new Error(r.status === 409 ? 'the notes were updated meanwhile (another window)' : r.status === 404 ? 'the server is older than this page: restart it (npm start)' : 'http ' + r.status);
  const doc = await r.json();
  if (learnHist) { learnHist.profile = doc.profile; learnHist.profileAt = doc.updatedAt; }   // one profile for every session
  dlog('learner profile: updated from', JSON.stringify(d.topic), 'in', Math.round((Date.now() - t0) / 1000) + 's,', doc.profile.length, 'chars');
  learnStatus('done', d.topic);
}

// the small label in the chat header: "🧠 Learning…" while an update runs, "🧠 Profile updated" for a few seconds after
let learnStatusTimer = null;
function learnStatus(state, topic, why) {
  const n = $('#learnNote'); clearTimeout(learnStatusTimer);
  if (!state) { n.hidden = true; return; }
  n.hidden = false; n.classList.toggle('busy', state === 'busy'); n.classList.toggle('failed', state === 'failed');
  n.textContent = state === 'busy' ? '🧠 Learning…' : state === 'failed' ? '🧠 Update failed' : '🧠 Profile updated';
  n.title = state === 'busy' ? `Updating what the teacher knows about how you learn, from “${topic || 'Untitled'}”` : state === 'failed' ? `Could not take in “${topic || 'Untitled'}” (${why}). Tried again in 10 minutes.` : `What the teacher knows about how you learn was updated from “${topic || 'Untitled'}”`;
  if (state !== 'busy') learnStatusTimer = setTimeout(() => { n.hidden = true; }, state === 'failed' ? 10000 : 4000);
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
async function learnReview(model, session, messages, draft) {
  const ask = () => quickText(model, session + '-learn', [...messages, { role: 'assistant', content: draft }, { role: 'user', content: LEARN_REVIEW }], AbortSignal.timeout(300000));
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
