// What Boardy keeps knowing about the lesson beyond the last few messages, given to the teacher with every question:
//  - what the learner found hard, from what they did (looked back, slowed down, asked again, said it was unclear)
//  - the conversation itself, in full, until it grows near the model's limit; then the older part is compacted into one
//    structured summary (the way Claude Code compacts a long session), and the conversation goes on after it

// ---------------------------------------------------------------- the lesson's plan goes on by itself
// Its tasks are the lesson's to-do list (a course's chapters are tasks too: applyPlan). Once an answer of a lesson has
// played to its end (runQueue) and a task is still unfinished (todo or doing), the next one is asked for. While the
// learner is doing something (a question waiting or set aside, paused, looking back, dictating, drawing, a line still
// typing or a popup reading aloud) it waits and looks again every few seconds, so a pause or a look-back only delays it.
// It only goes on with the lesson whose answer ended (planFor): opening another session never starts that one.
// ■ stop halts it for the lesson (lesson.planHalted, saved with it) until the learner asks something; the Continue chip
// works any time. A continuation that did not move the task it asked for (still todo, or still doing after being asked
// while doing) is not asked again: the plan stops with one note in the chat, and that task (autoStalled) is only ever
// asked for by the Continue chip. A list the answer replaced (a new plan) counts as moving on.
// lesson.planAuto: { list, n, s } — the list id, task number and its state when the plan last asked for it by itself.
let planFor = null, planTimer = null;   // planFor: the session whose plan is to go on
let planSkip = false;   // stopAll(dropPark) ran (■ stop, clear chat, another session): the answer that was cut ends without going on; asking anything clears it
const PLAN_Q = /^Continue the (lesson: teach task \d+ of the plan,|course with chapter \d+:)/;   // the plan's own question (planNextQ), also from the Continue chip
// planSkip only when an answer is being cut: with nothing playing, the next queue end (a restored answer) is a real one
function planCancel() { clearTimeout(planTimer); planTimer = null; planFor = null; planSkip = queueRunning; }
const PLAN_WAIT_MS = 1500, PLAN_RETRY_MS = 3000;
// The message that asks for the next task, the same for the Continue chip and for the plan going on by itself. It is
// fixed English; the system prompt (LANGUAGE) has the teacher answer it in the language of the learner's own last question
const planNextQ = nx => lesson.todo && lesson.todo.course ? `Continue the course with chapter ${nx.n}: ${nx.task}.` : `Continue the lesson: teach task ${nx.n} of the plan, ${nx.task}.`;
const planBusy = () => liveWorking() || pendingHeld.size || parked || isPaused() || scrub || micBusy() || penMode || sendsPending;
// an answer of this lesson has played to its end: its plan goes on (if anything is left) once the learner is free
function planSoon(ms = PLAN_WAIT_MS) {
  if (planSkip) { planSkip = false; return; }   // the queue ended because it was stopped or cleared, not because it played
  if (!lesson || lesson.planHalted) return;
  planFor = lesson.session;
  clearTimeout(planTimer); planTimer = setTimeout(planGoesOn, ms);
}
function planGoesOn() {
  planTimer = null;
  if (!lesson || lesson.session !== planFor || lesson.planHalted) { planFor = null; return; }   // another session is open, or ■ stop
  const t = lesson.todo, nx = todoNext(), auto = lesson.planAuto;
  if (!t || !nx) { planFor = null; if (auto) { lesson.planAuto = null; saveSoon(); } return; }   // nothing left: the plan is done
  if (planBusy()) { planTimer = setTimeout(planGoesOn, PLAN_RETRY_MS); return; }   // the learner is busy: look again soon
  planFor = null;
  // the task the plan asked for last time, judged on the same list: did it move? (done, dropped, or todo → doing)
  const asked = auto && auto.list === (t.id || null) ? t.items[auto.n - 1] : null;
  if (asked && asked.s === auto.s) {
    lesson.planAuto = null; lesson.planHalted = true;   // nothing starts by itself until the learner asks (chat.js ask)
    asked.autoStalled = true;   // never asked for by the plan again
    dlog('plan: no progress after the automatic continuation for', auto.n, '· stopping');
    chatNote(`The plan could not go on: the lesson asked itself to teach ${t.course ? 'chapter' : 'part'} ${auto.n} (“${asked.task}”), and the answer that came back left it ${asked.s === 'doing' ? 'still being taught' : 'still to teach'}. It will not ask again; press Continue when you want that task taught.`);
    saveSoon(); return;
  }
  if (t.items[nx.n - 1].autoStalled) return;   // asked for once without progress: only the Continue chip teaches it
  dlog('plan: going on by itself with', t.course ? 'chapter' : 'part', nx.n, 'of', t.items.length);
  ask(planNextQ(nx), 'fork', { plan: true });   // ask() clears the record of a plan question, so it is set right after
  lesson.planAuto = { list: t.id || null, n: nx.n, s: t.items[nx.n - 1].s };
  saveSoon();
}

// ---------------------------------------------------------------- what the learner found hard
// k: lookback (went back to a line), slower (slowed the lesson down at a line), again (asked again: a second opinion),
// unclear (said it was unclear). Kept on the lesson, so a reload or a later visit still knows
const UNCLEAR = /\b(don'?t|do not|didn'?t|did not|still( don'?t)?) (get|understand|follow)|confus|unclear|lost me|makes? no sense|explain (it |that |this )?again|samajh (nahi|nhi|ni)|nahi samjh|kya matlab/i;
function noteSignal(k, line, q) {
  if (!lesson || !line) return;
  const s = lesson.signals || (lesson.signals = []);
  if (q && s.some(x => x.q === clip(q, 140))) return;   // the same question, said unclear and then sent for a second opinion
  s.push({ k, line: clip(line, 160), q: q ? clip(q, 140) : undefined, at: learnStamp() });   // (learner.js: never the same time twice)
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

// ---------------------------------------------------------------- compaction
// The teacher is sent the whole conversation, so the provider's prompt cache keeps it (it only grows at its end). Once
// the next request would pass COMPACT_AT of the lesson's budget, the older messages are folded, in the background, into
// one structured summary (lesson.compact.summary; each folded message gets m.folded). The summary then starts the
// history, the recent messages and every answer still playing (or set aside to go on) stay word for word, and the
// to-do list and board always go with each question anyway. Until the summary is back the full history is
// still sent: the budget is at most half of the model's context, so the rest is room to spare.
const COMPACT_BUDGET = 200000, COMPACT_AT = 0.85, COMPACT_KEEP = 0.25;   // tokens; start at 85% of it; keep word for word about 25% of what it leaves for the conversation
const IMAGE_TOKENS = 1600;   // about what one attached picture costs
let compactBusy = null, ctxSize = null;
const histMsgs = () => chat.filter(m => m.role === 'user' || m.role === 'assistant');
const liveMsgs = () => chat.filter(m => (m.role === 'user' || m.role === 'assistant') && !m.folded);
function compactBudget() {
  const id = settings.model || (models[0] && models[0].id), m = models.find(x => x.id === id);   // the model sendQ uses
  if (!m || !m.context) { dlog('compaction: context size of', id, 'not reported; budget', COMPACT_BUDGET); return COMPACT_BUDGET; }
  return Math.min(COMPACT_BUDGET, Math.floor(m.context / 2));   // at most half its window: the rest is room for the board, the answer and its follow-ups
}
// tokens of a request, roughly: about 3.5 characters a token in Latin script, a token a character in others (Devanagari,
// Chinese, …), so a lesson in Hindi is not undercounted (the provider's real count is logged with each answer)
const textTokens = t => { const s = String(t), wide = (s.match(/[^\u0000-\u024f\u2000-\u206f]/g) || []).length; return (s.length - wide) / 3.5 + wide; };
const tokensOf = msgs => Math.round(msgs.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.reduce((k, p) => k + (p.type === 'text' ? textTokens(p.text) : IMAGE_TOKENS), 0) : textTokens(m.content)), 0));
const histTokens = () => tokensOf([{ role: 'system', content: systemPrompt() }, ...histOut(buildHist(liveMsgs()))]);
// the history as sent: the summary first (with the first kept message, so roles still alternate), then the rest word for word
function histOut(msgs) {
  const c = lesson && lesson.compact;
  if (!c || !c.summary) return msgs;
  const head = `[SUMMARY OF THE LESSON SO FAR: the earlier part of our conversation, compacted. It is what you taught and what I asked before the messages below; build on it, reuse its terms and examples, do not teach again what it covers unless I ask.]\n${c.summary}\n[END OF SUMMARY]\n\n`;
  if (msgs[0] && msgs[0].role === 'user') {
    const m = msgs[0];
    return [{ role: 'user', content: Array.isArray(m.content) ? [{ type: 'text', text: head + m.content[0].text }, ...m.content.slice(1)] : head + m.content }, ...msgs.slice(1)];
  }
  return [{ role: 'user', content: head.trim() }, ...msgs];
}
// one message of the lesson as plain text: its compaction and the Super Teacher's view of the lesson (supert.js)
const transcriptLine = m => m.role === 'user' ? `LEARNER: ${m.text}` : `TEACHER: ${m.text || '(drew only)'}${m.drew && m.drew.length ? `\n(drew or changed: ${m.drew.join(', ')})` : ''}`;
// messages of an answer not done yet (playing, streaming, set aside to go on, waiting to take over): never folded
function threadMsgs() {
  const ts = new Set([liveTurn, ...forks.map(f => f.turn), parked && parked.turn, ...queue.map(it => it.turn)].filter(Boolean));
  const out = new Set(); for (const t of ts) { if (t.msg) out.add(t.msg); if (t.userMsg) out.add(t.userMsg); }
  return out;
}
// called when an answer has streamed and before a question is sent: starts compaction if the next request is near the budget
function compactSoon(msgs) {
  if (!lesson || compactBusy) return;
  const budget = compactBudget(), size = msgs ? tokensOf(msgs) : histTokens() + 3000;   // after an answer: the next question and board, about
  ctxSize = { session: lesson.session, len: histMsgs().length, n: size };   // what the meter shows: the number compared here
  if (size < budget * COMPACT_AT) return;
  const live = liveMsgs(), keepFrom = threadMsgs();
  const room = budget - (size - tokensOf(histOut(buildHist(live))));   // what the conversation may take: the rest is the system prompt, the board and the question
  if (room < budget * 0.2) { dlog('compaction: skipped, the system prompt, board and question alone take most of the budget (', budget, 'tokens)'); return; }   // summarising could never get under it
  // the cut: keep about COMPACT_KEEP of the room the conversation has from the end, and at least the latest question with its answer
  let cut = live.length, kept = 0, asks = 0;
  while (cut > 0 && (kept < room * COMPACT_KEEP || asks < 1)) { cut--; kept += tokensOf(buildHist([live[cut]])); if (live[cut].role === 'user') asks++; }
  const firstLive = live.findIndex(m => keepFrom.has(m)); if (firstLive >= 0 && firstLive < cut) cut = firstLive;
  while (cut > 0 && live[cut] && live[cut].role !== 'user') cut--;   // cut before a question, not between a question and its answer
  const fold = live.slice(0, cut);
  if (!fold.length) { dlog('compaction: needed (about', size, 'tokens of', budget, ') but every message is recent or still playing'); return; }
  const L = lesson, prev = (L.compact && L.compact.summary) || '', folded0 = (L.compact && L.compact.folded) || 0;
  const notes = (L.st && L.st.notes || []).filter(x => !x.folded);   // the Super Teacher notes so far go into the summary too (supert.js)
  const text = fold.map(transcriptLine).join('\n\n') + (notes.length ? `\n\nMEANWHILE THE LEARNER ASKED THE SUPER TEACHER (a second tutor who answers without drawing):\n${notes.map(x => `- Asked: “${x.q}” · It answered: “${x.a}”`).join('\n')}` : '');
  const t0 = Date.now(), model = settings.model;
  dlog('compaction: about', size, 'tokens of a', budget, 'budget: folding', fold.length, 'messages, keeping', live.length - fold.length);
  const call = () => quickText(model, L.session + '-compact', [
    { role: 'system', content: COMPACT_SYSTEM },
    { role: 'user', content: `${prev ? `THE SUMMARY SO FAR (of the part before this one; carry everything in it forward):\n${prev}\n\n` : ''}THE PART OF THE LESSON TO ADD:\n${text}` }], AbortSignal.timeout(300000));   // a hung call never blocks compaction for good
  compactBusy = call().then(out => String(out || '').trim() || call().then(o => String(o || '').trim()))   // tried once more if it came back empty
    .then(summary => {
      if (!summary) throw new Error('the model wrote no summary');
      if (!lesson || lesson.session !== L.session || !fold.every(m => chat.includes(m))) { dlog('compaction: dropped, the chat changed while it ran (cleared or another lesson)'); return; }
      lesson.compact = { summary: summary.slice(0, 16000), folded: folded0 + fold.length, at: Date.now() };
      for (const m of fold) m.folded = true;
      for (const x of notes) x.folded = true;
      ctxSize = null;   // measured again from the shorter history
      chatNote(`⟲ The earlier part of the lesson (${fold.length} messages) is now a summary, so the teacher keeps all of it in view: context about ${fmtTok(size)} → ${fmtTok(histTokens() + 3000)} tokens.`);
      saveSoon(); dlog('compaction: done in', Math.round((Date.now() - t0) / 1000) + 's,', summary.length, 'chars of summary; history now about', histTokens(), 'tokens');
    })
    .catch(e => { const why = String(e && e.message || e); dlog('compaction failed (tried again after the next answer):', why); if (lesson && lesson.session === L.session) bubble({ role: 'system', text: `Could not summarise the earlier part of the lesson (${why}). It is tried again after the next answer; until then the whole history is sent.` }); })
    .finally(() => { compactBusy = null; renderCtx(); });
  renderCtx();
}
// the meter in the chat header: how much history goes with each question, against where it is summarised
function renderCtx() {
  const el = document.getElementById('ctxMeter'); if (!el) return;
  if (!lesson || !histMsgs().length) { el.hidden = true; return; }
  // the size last measured for the compaction check (the request itself, board and question included), or the same estimate
  const c = ctxSize && ctxSize.session === lesson.session && ctxSize.len === histMsgs().length ? ctxSize.n : histTokens() + 3000;
  // used against the whole budget (the bar), amber once it nears the point where the older part is summarised
  const total = compactBudget(), at = Math.round(total * COMPACT_AT), now = c;
  const cache = lesson.cache && lesson.cache.in ? Math.round(100 * lesson.cache.cached / lesson.cache.in) : null;   // the last request's prompt-cache share, as the provider reported it
  el.hidden = false; el.style.setProperty('--p', (Math.min(1, now / total) * 100).toFixed(1) + '%');
  el.classList.toggle('near', now > at * 0.8); el.classList.toggle('busy', !!compactBusy);
  el.textContent = compactBusy ? 'summarising…' : `context ${fmtTok(now)} / ${fmtTok(total)}${cache != null ? ` · cache ${cache}%` : ''}`;
  el.title = `About ${now.toLocaleString()} tokens go to the model with each question: the system prompt, the lesson history, the board and the plan (an estimate).${lesson.compact && lesson.compact.summary ? ` ${lesson.compact.folded} earlier messages are in it as a summary.` : ''} At about ${fmtTok(at)} (${Math.round(COMPACT_AT * 100)}% of ${fmtTok(total)}) the older part is summarised, keeping the latest messages word for word.${cache != null ? ` The last request found ${cache}% of its ${lesson.cache.in.toLocaleString()} prompt tokens in the provider's cache.` : ' The provider has not reported how much of the prompt it had cached.'}`;
}
// a note in the chat (kept with it; never sent to the model, which only gets questions and answers)
const chatNote = text => { const m = { role: 'system', text }; chat.push(m); bubble(m); saveSoon(); };
const COMPACT_SYSTEM = `You compact the earlier part of an ongoing whiteboard lesson into the summary its teacher reads instead of those messages. The teacher keeps the latest messages, the lesson's to-do list and the board itself, so the summary carries what came before. Write plain text under these headings, in this order:
1. WHAT THE LEARNER WANTS: their goal for the lesson and any steer that changed how it is taught (slower, an analogy, skip a part), still in force.
2. TAUGHT SO FAR: each idea explained, in order, one or two lines each, with how far it got (finished, or cut off where).
3. TERMS, NUMBERS AND EXAMPLES: every term defined, the numbers, worked examples and analogies used and what was drawn for them, exactly, so later answers reuse them and never contradict them.
4. THE LEARNER: what they asked about, found hard, got wrong or already knew; how they like to be taught; the language they write in.
5. THE LEARNER'S OWN WORDS: their questions and steers, quoted word for word, oldest first (shorten only very long ones).
6. OPEN: questions not answered yet, things promised for later.
7. WHERE THE LESSON IS: what was being taught at the end of this part and what was coming next.
Facts from the lesson only, no advice. Keep everything that matters to teach on without repeating or contradicting; drop small talk. At most about 1500 words. Reply with the summary only.`;
