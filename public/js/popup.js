/* Boardy — right-click → Ask whiteboard popups (quick Q&A, hand-off to the teacher) */
'use strict';
// ======================================================================
// right-click a drawing → "Ask whiteboard": a small popup for quick Q&A about it (one drawing or the selection).
// It only talks: nothing is drawn, said aloud (unless its 🔊 is clicked), added to the chat or saved, and the lesson carries on untouched.
// Each popup stays until its ✕: clicking elsewhere (or Esc) folds it into a small pill that stays by its drawings,
// moving with the board; click the pill to open it again. A new session closes them all.
// ======================================================================
const ctxMenu = document.createElement('div'); ctxMenu.id = 'ctxMenu'; ctxMenu.hidden = true; ctxMenu.setAttribute('role', 'menu');
$('#boardWrap').append(ctxMenu);

svg.addEventListener('contextmenu', e => {
  if (penMode) { hideCtxMenu(); return; }
  e.preventDefault();
  const id = hitTest(e.clientX, e.clientY), onDrawing = !!id && objs.has(id);
  // right-clicking one of several selected drawings asks about them all; otherwise just this one;
  // right-clicking empty board asks about the whole board (everything on it, not one drawing)
  const ids = !onDrawing ? [] : selection.has(id) && selection.size > 1 ? [...selection].filter(x => objs.has(x)) : [id];
  if (ids.length === 1 && !selection.has(id)) setSelection([id]);
  const names = ids.map(nameOf);
  const at = boardPoint(e.clientX, e.clientY);
  ctxMenu.innerHTML = '';
  const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem');
  b.innerHTML = `<span>💬 Ask whiteboard</span><small></small>`;
  b.querySelector('small').textContent = !ids.length ? 'about the whole board' : ids.length > 1 ? `about ${ids.length} drawings` : `about “${names[0]}”`;
  b.onclick = () => { hideCtxMenu(); openAskPop(ids, ids.length ? null : at); };
  ctxMenu.appendChild(b);
  const r = $('#boardWrap').getBoundingClientRect();
  ctxMenu.hidden = false;
  const w = ctxMenu.offsetWidth, h = ctxMenu.offsetHeight;
  ctxMenu.style.left = clamp(e.clientX - r.left, 6, r.width - w - 6) + 'px';
  ctxMenu.style.top = clamp(e.clientY - r.top, 6, r.height - h - 6) + 'px';
  b.focus({ preventScroll: true });
  dlog('user: right-click', ids.length ? ids.map(x => JSON.stringify(nameOf(x))).join(', ') : 'empty board');
});
// a screen point as a board position
function boardPoint(cx, cy) {
  const sv = svg.getBoundingClientRect();
  return [camera.x + (cx - sv.left) / camera.scale, camera.y + (cy - sv.top) / camera.scale];
}
function hideCtxMenu() { ctxMenu.hidden = true; }
// a click anywhere outside a popup folds it (it never closes by itself)
document.addEventListener('pointerdown', e => {
  if (!ctxMenu.hidden && !ctxMenu.contains(e.target)) hideCtxMenu();
  for (const p of pops) if (!p.min && !p.el.contains(e.target)) minimisePop(p);
}, true);

// ids: the drawings it is about; none = the whole board (one such popup per tab, opened at `at`, a board position)
function openAskPop(ids, at) {
  const board = !ids.length;
  const key = board ? '*board*' : activeTab + ':' + [...ids].sort().join(',');   // ids are per tab; the Super Teacher is one for the lesson
  const had = pops.find(p => p.key === key);
  if (had && had.tab !== activeTab) { had.tab = activeTab; had.at = at || boardPoint(...popSpot($('#boardWrap'))); showTabPops(); }   // the Super Teacher comes to this tab
  if (had) { expandPop(had); return; }
  const names = ids.map(nameOf);
  const el = document.createElement('div'); el.className = 'askPop'; el.setAttribute('role', 'dialog');
  el.innerHTML = `<div class="apHead"><button type="button" class="apTitle"></button><button type="button" class="apMin" title="Minimise (Esc)" aria-label="Minimise">–</button><button type="button" class="apX" title="Close" aria-label="Close">✕</button></div>
<div class="apLog" aria-live="polite" hidden></div>
<form class="apForm"><textarea rows="1" placeholder="Ask a quick question…" aria-label="Your question"></textarea><button type="submit" class="apSend" title="Ask (↵)" aria-label="Ask">➤</button></form>`;
  const p = { el, key, ids, names, board, thread: board ? stState().thread : [], waiting: [], abort: null, at: [0, 0], min: false, unread: false, tab: activeTab };   // the whole board's popup is the Super Teacher's, with its own saved thread (supert.js)
  const title = el.querySelector('.apTitle');
  title.textContent = board ? '🎓 Super Teacher' : ids.length > 1 ? `💬 ${ids.length} drawings: ${names.map(n => `“${n}”`).join(', ')}` : `💬 “${names[0]}”`;
  title.title = board ? 'The Super Teacher: knows the whole lesson and board, answers aloud without drawing (hold Z to ask by voice)' : 'Ask about ' + names.join(', ');
  if (board) { el.classList.add('board'); el.querySelector('textarea').placeholder = 'Ask the Super Teacher… (or hold Z and talk)'; }
  title.onclick = () => p.min ? expandPop(p) : minimisePop(p);
  el.querySelector('.apMin').onclick = () => minimisePop(p, true);
  el.querySelector('.apX').onclick = () => closePop(p);
  const input = el.querySelector('textarea');
  // border-box: the height has to include the border, or the text is cut and scrolls
  const fit = () => { input.style.height = ''; const h = Math.min(input.scrollHeight + 2, 120); input.style.height = Math.max(36, h) + 'px'; input.style.overflowY = input.scrollHeight + 2 > 120 ? 'auto' : 'hidden'; };
  input.addEventListener('input', fit);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); el.querySelector('.apForm').requestSubmit(); } });
  el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); minimisePop(p, true); } });
  el.addEventListener('pointerdown', () => { el.style.zIndex = ++popZ; });
  el.querySelector('.apForm').addEventListener('submit', e => {
    e.preventDefault();
    const q = input.value.trim(); if (!q || (p.abort && !p.board)) return;
    Voice.primeReading();   // the click or Enter is the gesture Safari needs to let the answer be read aloud later
    input.value = ''; fit(); askQuick(p, q);
  });
  $('#boardWrap').appendChild(el); pops.push(p);
  el.style.zIndex = ++popZ;
  if (board) { p.at = at || boardPoint(...popSpot($('#boardWrap'))); placePop(p); } else anchorPop(p);
  if (board) for (const x of p.thread.slice(-20)) popItem(p, x);   // the Super Teacher's conversation so far
  input.focus({ preventScroll: true });
  dlog('ask popup: open about', board ? 'the whole board' : names.map(n => JSON.stringify(n)).join(', '), '·', pops.length, 'popup(s)');
}
// where it opens: next to the drawings (right if there is room, else left, else below); kept as a board position
function anchorPop(p) {
  const wrap = $('#boardWrap').getBoundingClientRect(), sv = svg.getBoundingClientRect();
  const bs = p.ids.filter(id => objs.has(id)).map(id => bbOf(objs.get(id)));
  const x0 = Math.min(...bs.map(b => b.x)), y0 = Math.min(...bs.map(b => b.y)), x1 = Math.max(...bs.map(b => b.x + b.width)), y1 = Math.max(...bs.map(b => b.y + b.height));
  const toX = bx => sv.left - wrap.left + (bx - camera.x) * camera.scale, toY = by => sv.top - wrap.top + (by - camera.y) * camera.scale;
  const L = toX(x0), R = toX(x1), T = toY(y0), B = toY(y1), w = p.el.offsetWidth, h = Math.max(p.el.offsetHeight, 180), gap = 14;
  const below = !(R + gap <= wrap.width - w - 8) && !(L - gap - w >= 8);
  const left = clamp(below ? (L + R) / 2 - w / 2 : R + gap <= wrap.width - w - 8 ? R + gap : L - gap - w, 8, Math.max(8, wrap.width - w - 8));
  const top = clamp(below ? B + gap : T, 8, Math.max(8, wrap.height - h - 8));
  p.at = [camera.x + (left - (sv.left - wrap.left)) / camera.scale, camera.y + (top - (sv.top - wrap.top)) / camera.scale];
  placePop(p);
}
// on screen at its board position (it moves with the board), but never lost off the edge
function placePop(p) {
  const wrap = $('#boardWrap').getBoundingClientRect(), sv = svg.getBoundingClientRect();
  const x = sv.left - wrap.left + (p.at[0] - camera.x) * camera.scale, y = sv.top - wrap.top + (p.at[1] - camera.y) * camera.scale;
  const w = p.el.offsetWidth, h = p.el.offsetHeight;
  if (p.board && p.min) {   // the Super Teacher, minimised: docked in the bottom-right corner of the board, not on the drawings
    p.el.style.left = Math.max(6, wrap.width - w - 14) + 'px'; p.el.style.top = Math.max(6, wrap.height - h - 14) + 'px';
    return;
  }
  p.el.style.left = clamp(x, 6, Math.max(6, wrap.width - w - 6)) + 'px';
  p.el.style.top = clamp(y, 6, Math.max(6, wrap.height - h - 6)) + 'px';
}
const popSpot = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 3, r.top + r.height / 4]; };
function placePops() { for (const p of pops) placePop(p); }
function minimisePop(p, focusBoard) {
  if (p.min) return;
  p.min = true; p.el.classList.add('min'); placePop(p);
  if (focusBoard) $('#boardWrap').focus({ preventScroll: true });
  dlog('ask popup: minimised', p.board ? 'whole board' : JSON.stringify(p.names.join(', ')));
}
function expandPop(p) {
  p.min = false; p.unread = false; p.el.classList.remove('min', 'unread'); p.el.style.zIndex = ++popZ;
  placePop(p);
  const log = p.el.querySelector('.apLog'); log.scrollTop = log.scrollHeight;
  p.el.querySelector('textarea').focus({ preventScroll: true });
}
function closePop(p) {
  if (p.abort) p.abort.abort();
  if (speakingBtn && p.el.contains(speakingBtn)) Voice.stopReading();
  if (p.board) stClosed(p);   // ✕ ends the Super Teacher's answer: its streaming, its reading and the questions waiting
  p.el.remove(); pops.splice(pops.indexOf(p), 1);
  dlog('ask popup: closed after', p.thread.length, 'question(s)');
  $('#boardWrap').focus({ preventScroll: true });
}
// an earlier question and its answer, shown again (a reload, the Super Teacher's popup opened again)
function popItem(p, item) {
  const log = p.el.querySelector('.apLog');
  const qd = document.createElement('div'); qd.className = 'apQ'; qd.textContent = item.q;
  const ad = document.createElement('div'); ad.className = 'apA';
  if (!item.a) { ad.classList.add('err'); ad.textContent = 'Interrupted. Ask again.'; }
  else if (/^\(Handed to the teacher/.test(item.a) || /^\(Asked to draw it/.test(item.a)) { ad.classList.add('handoff'); ad.textContent = item.a.replace(/^\(|\)$/g, ''); }
  else ad.innerHTML = mdToHtml(item.a);
  log.append(qd, ad); log.hidden = false;
  if (item.a && !ad.classList.contains('handoff')) addSpeakBtn(p, ad, item.a);
}
function closeAllPops() { Voice.stopReading(); stReset(); while (pops.length) { const p = pops.pop(); if (p.abort) p.abort.abort(); p.el.remove(); } }

// what the model gets: the drawings themselves, what touches or sits around them, what the teacher said while
// drawing them, the lesson and the last few chat messages, then this popup's own thread
function askContext(ids) {
  const set = new Set(ids), lines = [];
  lines.push(`Lesson: ${lesson ? lesson.topic : ''}`);
  lines.push(`\nTHE DRAWING${ids.length > 1 ? 'S' : ''} THE LEARNER IS ASKING ABOUT:`);
  ids.forEach(id => lines.push('- ' + objLine(objs.get(id), true)));
  // connected: arrows to or from them, frames, braces and highlights on them, and what those arrows point at
  const linked = new Set();
  for (const [id, o] of objs) {
    if (set.has(id)) continue; const c = o.cmd;
    const touches = (c.cmd === 'arrow' && (set.has(endId(c.from)) || set.has(endId(c.to)))) || ((c.cmd === 'frame' || c.cmd === 'brace') && c.around.some(x => set.has(x))) || (c.cmd === 'highlight' && set.has(c.target)) || (c.cmd === 'flow' && set.has(c.on));
    if (touches) { linked.add(id); if (c.cmd === 'arrow') [endId(c.from), endId(c.to)].forEach(x => x && objs.has(x) && !set.has(x) && linked.add(x)); }
  }
  ids.forEach(id => { const c = objs.get(id).cmd; if (c.cmd === 'arrow') [endId(c.from), endId(c.to)].forEach(x => x && objs.has(x) && !set.has(x) && linked.add(x)); if (c.around) c.around.forEach(x => objs.has(x) && !set.has(x) && linked.add(x)); if (c.target && objs.has(c.target) && !set.has(c.target)) linked.add(c.target); });
  if (linked.size) { lines.push('\nCONNECTED TO THEM:'); [...linked].slice(0, 20).forEach(id => lines.push('- ' + objLine(objs.get(id)))); }
  // nearby: the closest other drawings around them
  const bs = ids.map(id => bbOf(objs.get(id))), cx = b => b.x + b.width / 2, cy = b => b.y + b.height / 2;
  const dist = b => Math.min(...bs.map(a => Math.max(0, Math.abs(cx(a) - cx(b)) - (a.width + b.width) / 2) + Math.max(0, Math.abs(cy(a) - cy(b)) - (a.height + b.height) / 2)));
  const near = [...objs.entries()].filter(([id]) => !set.has(id) && !linked.has(id)).map(([id, o]) => [id, dist(bbOf(o))]).filter(([, d]) => d < 260).sort((a, b) => a[1] - b[1]).slice(0, 12);
  if (near.length) { lines.push('\nNEARBY ON THE BOARD:'); near.forEach(([id]) => lines.push('- ' + objLine(objs.get(id)))); }
  // what the teacher was saying when they were drawn (the step that drew each one, and the one before it)
  const said = [];
  steps.forEach((st, i) => {
    if (st.by !== 'teacher' || !st.cmds.some(c => set.has(c.id) || (c.ids && c.ids.some(x => set.has(x))))) return;
    for (let j = Math.max(0, i - 1); j <= i; j++) { const s = steps[j]; if (s.by === 'teacher' && s.say && !said.includes(s.say)) said.push(s.say); }
  });
  if (said.length) { lines.push('\nWHAT THE TEACHER SAID WHILE DRAWING THEM:'); said.slice(-8).forEach(s => lines.push('- ' + clip(s, 300))); }
  const recent = chat.filter(m => (m.role === 'user' || m.role === 'assistant') && m.text).slice(-4);
  if (recent.length) { lines.push('\nTHE LESSON CHAT, LATEST MESSAGES:'); recent.forEach(m => lines.push(`${m.role === 'user' ? 'Learner' : 'Teacher'}: ${clip(m.text, 500)}`)); }
  lines.push('\nTHE WHOLE BOARD, FOR REFERENCE:\n' + boardSummary());
  return lines.join('\n');
}
// the whole board: every drawing (in full), what the teacher said through the lesson, and the chat
const ASK_SYSTEM = `You answer a learner's quick question about one or more drawings on a teaching whiteboard, in a small popup next to them. The drawings, what they connect to, what is near them and what the teacher said while drawing them are given below; use them to know exactly what the learner is pointing at, and use the drawing's own names, numbers and labels.
Answer short and direct: usually 2 to 5 sentences, a short list only when it truly helps. Lead with the answer itself, no preamble, no restating the question. Use Markdown where it helps (**bold** for the key term, short - lists); no tables or images. For maths use inline LaTeX between single dollar signs, like $W_1 x + b$.
You cannot draw here, but the teacher can. When the learner asks for a drawing, diagram, picture, visual or worked explanation on the board (for example "draw it", "show me with a diagram", "explain it on the board", "visualise this"), do not answer it yourself: hand it to the teacher by replying with exactly one JSON line and nothing else:
{"handoff":"<the question for the teacher, as the learner asking it in the first person (\"Draw …\", \"Show me …\"), written to stand on its own: name the drawings and what the learner wants explained or drawn, including anything from this popup's thread it depends on>","note":"<one short sentence to the learner saying what the teacher will draw>"}
Write both in the language of the learner's question. Hand off only when the learner asks for something to be drawn or shown on the board. Otherwise answer in text, never write drawing commands or board code, and if the question really needs a full drawn explanation, give the short answer and add one line saying they can ask "draw it" here to have the teacher draw it.
Follow-up questions in this popup continue the same thread about the same drawings. Answer in the language of the learner's question.
When a WEB SEARCH CONTEXT block is given with the question, use it for anything current or recent, prefer it over memory, and cite the sources you used as Markdown links like [site](https://…) at the end of the sentence.`;

// the popup model's hand-off: {"handoff": "...", "note": "..."} (optionally in a code fence); null when it answered
function parseHandoff(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!t.startsWith('{')) return null;
  try { const j = JSON.parse(t); return j && typeof j.handoff === 'string' && j.handoff.trim() ? { q: clip(j.handoff, 600), note: clip(j.note || '', 200) } : null; } catch { return null; }
}
// a hand-off looks like JSON from its first characters: hold painting until it is clear which it is
const maybeHandoff = text => /^\s*(```(json)?\s*)?\{/i.test(text) || /^\s*`{1,3}$/.test(text);
// the popup hands the question to the teacher: the same path as Enter in the chat, so while the teacher teaches it
// is answered on the side (asked now, comes in at the next sentence, "You asked…", then back to the lesson), when
// paused it plays as soon as it is ready, and when idle it is a normal answer. The popup's drawings go with it as the selection.
function handToTeacher(p, item, h, ad, ids) {
  // in opencode mode opencode's model draws on this board; the app's own teacher is not running
  const viaOpencode = MCP_MODE;
  const r = viaOpencode ? null : askRoute('fork');
  item.handoff = true;   // not an answer to read or to steer past (supert.js)
  item.a = viaOpencode ? `(Asked to draw it; in opencode mode the learner has to ask opencode: ${h.q})` : `(Handed to the teacher to draw on the board: ${h.q})`;
  ad.classList.remove('thinking'); ad.classList.add('handoff'); ad.textContent = '';
  const head = document.createElement('div'); head.className = 'apHandHead';
  head.textContent = viaOpencode ? '✎ This board is drawn by opencode: ask it there to draw this.'
    : r.how === 'side' && r.waitsForPlay ? `✎ Sent to the teacher as a side question${r.back ? ' (back to the live board)' : ''}: the lesson stays paused and the answer plays as soon as it is ready (▶ carries on meanwhile).`
    : r.how === 'side' ? `✎ Sent to the teacher as a side question${r.back ? ' (back to the live board)' : ''}: it comes in after the current sentence.`
    : '✎ Sent to the teacher: drawing it on the board now.';
  ad.appendChild(head);
  if (h.note) { const n = document.createElement('div'); n.className = 'apHandNote'; n.textContent = h.note; ad.appendChild(n); }
  const qd = document.createElement('div'); qd.className = 'apHandQ'; qd.textContent = '“' + h.q + '”'; ad.appendChild(qd);
  if (viaOpencode) { dlog('ask popup: hand-off not sent (opencode mode)', JSON.stringify(clip(h.q, 120))); return; }
  dlog('ask popup: handed to the teacher', JSON.stringify(clip(h.q, 120)), '· route', r.how, r.waitsForPlay ? '(paused until it is ready)' : '', '· about', p.board ? 'the whole board' : ids.join(','));
  // about the whole board: drawn on this board (no drawing to open a tab from); about drawings: in their own tab
  if (p.board) ask(h.q, 'fork', { ids: [], via: 'popup' });
  else ask(h.q, 'fork', { ids, via: 'popup', newTab: { tab: p.tab, obj: ids[0] } });
}

// opts.z: asked by holding Z (the lesson stays paused until it has been read: supert.js). A question to the Super
// Teacher while its last answer still streams or is read steers it: that one ends (reading at its sentence's end)
async function askQuick(p, q, opts = {}) {
  const log = p.el.querySelector('.apLog'), send = p.el.querySelector('.apSend');
  const note = text => { log.hidden = false; const d = document.createElement('div'); d.className = 'apA err'; d.textContent = text; log.appendChild(d); };
  const ids = p.ids.filter(id => objs.has(id));
  if (!p.board && !ids.length) { note('Those drawings are no longer on the board.'); return; }
  let steer = '';
  if (p.board) {
    const prev = p.thread[p.thread.length - 1];
    const cut = stCutReading();
    if (p.abort && prev && !prev.done) { prev.steered = true; p.abort.abort(); p.abort = null; steer = stSteerNote(prev); dlog('super teacher: steered while its answer was streaming'); }
    else if (cut) steer = stSteerNote(cut);
    else if (prev && prev.done && prev.a && !prev.readStarted && !prev.ended && !prev.handoff) { prev.ended = true; steer = stSteerNote(prev); dlog('super teacher: steered before its last answer was read: that one is not read'); }
    // every answer still waiting to be read is not read either: the new question steers past them all
    const skipped = [];   // answers with words, waiting to be read: not read either (named by their questions, so no note is mistaken for another)
    for (const x of p.thread) if (x.done && !x.readStarted && !x.ended && !x.handoff && String(x.a || '').trim()) { x.ended = true; skipped.push(x); }
    if (skipped.length) { steer += `[I also did not listen to your answer${skipped.length > 1 ? 's' : ''} to ${skipped.map(x => `“${clip(x.q, 80)}”`).join(', ')}: ${skipped.length > 1 ? 'they were' : 'it was'} not read aloud.] `; dlog('super teacher:', skipped.length, 'answer(s) waiting to be read are not read (steered)'); }
  }
  const item = { q, a: '', z: !!opts.z, toJSON() { return { q: this.q, a: this.a, folded: this.folded || undefined }; } }; p.thread.push(item);
  if (p.board && !item.z && stv.hold) { item.z = true; stHoldTake(null); }
  if (p.board) saveSoon();   // the question is in the session at once (a reload while it streams keeps it)
  log.hidden = false;
  const qd = document.createElement('div'); qd.className = 'apQ'; qd.textContent = q; log.appendChild(qd);
  const ad = document.createElement('div'); ad.className = 'apA thinking'; ad.innerHTML = '<span class="apDots">thinking<i>.</i><i>.</i><i>.</i></span>'; log.appendChild(ad);
  log.scrollTop = log.scrollHeight; placePop(p);
  const ac = p.abort = new AbortController(); send.disabled = true; p.el.classList.add('busy');
  const model = settings.model || (models[0] && models[0].id), eff = currentEffort();
  let messages;
  if (p.board) messages = stMessages(q, steer);
  else {
    messages = [{ role: 'system', content: ASK_SYSTEM + '\n\n' + askContext(ids) }];
    p.thread.slice(0, -1).forEach(t => { messages.push({ role: 'user', content: t.q }); messages.push({ role: 'assistant', content: t.a || '(no answer)' }); });
    messages.push({ role: 'user', content: q });
  }
  dlog(p.board ? 'super teacher: asking' : 'ask popup: asking', JSON.stringify(clip(q, 120)), p.board ? (opts.z ? '· by Z' : '') + (steer ? ' · steers' : '') : '· about ' + ids.join(','), '· model', model, eff, '· follow-up', p.thread.length - 1, '· about', tokensOf(messages), 'tokens');
  const t0 = performance.now();
  let painted = 0;
  const dots = text => { ad.innerHTML = '<span class="apDots"></span>'; ad.firstChild.textContent = text; ad.firstChild.insertAdjacentHTML('beforeend', '<i>.</i><i>.</i><i>.</i>'); };
  const paint = () => { if (maybeHandoff(item.a)) return; painted = item.a.length; ad.classList.remove('thinking'); ad.innerHTML = mdToHtml(item.a); const nearEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40; if (nearEnd) log.scrollTop = log.scrollHeight; };
  try {
    const session = (lesson ? lesson.session : 'wbt') + (p.board ? '-st' : '-ask');
    const searched = await popupSearch(messages, model, session, ac.signal, dots, qd);
    if (searched) dots('thinking');
    await streamText(model, eff === 'auto' ? null : eff, session, messages, ac.signal, searched, delta => {
      item.a += delta; if (item.a.length - painted > 6 || /[\s$.*]$/.test(delta)) paint();
    });
    const h = parseHandoff(item.a);
    if (h) handToTeacher(p, item, h, ad, ids);
    else if (!item.a.trim()) { item.a = ''; ad.classList.remove('thinking'); ad.classList.add('err'); ad.textContent = 'No answer came back. Try asking again.'; }
    else { if (maybeHandoff(item.a)) { painted = item.a.length; ad.classList.remove('thinking'); ad.innerHTML = mdToHtml(item.a); } else paint(); }
    item.done = true;
    if (!h && item.a.trim()) addSpeakBtn(p, ad, item.a);
    dlog(p.board ? 'super teacher: answered in' : 'ask popup: answered in', Math.round(performance.now() - t0), 'ms,', item.a.length, 'chars');
    if (p.board) {
      if (h) { if (item.z) stHoldDone('handed to the teacher, whose answer plays when it is ready', false); }
      else if (item.a.trim()) { stNote(q, item.a); saveSoon(); stSpeak(p, item, ad).then(ok => { if (item.z) stHoldDone(ok ? 'read aloud' : item.ended ? 'not read' : 'could not read it aloud: the lesson stays paused', ok || item.ended); }); }
      else if (item.z) stHoldDone('no answer', false);
    }
  } catch (e) {
    item.done = true;
    if (ac.signal.aborted) {
      if (item.steered && item.a.trim()) { paint(); ad.classList.add('steered'); }
      else if (item.steered) { ad.classList.remove('thinking'); ad.classList.add('err'); ad.textContent = 'Replaced by your next question.'; }
      if (item.z) stHoldDone('steered', false);
      return;
    }
    if (unloading) await afterUnload();   // the page is going away (base.js)
    ad.classList.remove('thinking'); ad.classList.add('err'); ad.textContent = 'Could not answer: ' + (e.message || e);
    dlog(p.board ? 'super teacher: failed' : 'ask popup: failed', String(e.message || e));
    if (item.z) stHoldDone('failed: the lesson stays paused', false);
  } finally {
    if (p.abort === ac) { p.abort = null; send.disabled = false; p.el.classList.remove('busy'); }
    if (pops.includes(p)) { if (p.min) { p.unread = true; p.el.classList.add('unread'); } else if (!opts.z) p.el.querySelector('textarea').focus({ preventScroll: true }); }   // asked with Z: the board keeps the keys
  }
}
// 🔊 under a finished answer: reads it aloud in the voice chosen in Settings (click again to stop). A talking
// lesson is paused first (▶ carries it on), so the two voices never overlap. A voice that cannot speak says why here.
let speakingBtn = null;
function addSpeakBtn(p, ad, text) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'apSpeak';
  let host = b;   // what stands under the answer: the button, with the Super Teacher's voice choice next to it
  // the Super Teacher reading this answer by itself (supert.js stSpeak): the button shows it plays, and pauses / resumes it
  let auto = null;   // that reading (voice.js readAloud): it pauses on its own, apart from Z's hold
  const autoShow = () => { const t = auto.paused() ? 'Resume reading' : 'Pause reading'; b.textContent = auto.paused() ? '▶' : '⏸'; b.title = t; b.setAttribute('aria-label', t); };
  b.autoRead = r => { auto = r; speakingBtn = b; p.el.classList.add('reading'); b.classList.add('on'); autoShow(); };
  b.autoDone = () => { auto = null; idle(); };
  const idle = () => { b.textContent = '🔊'; b.title = 'Read aloud'; b.setAttribute('aria-label', 'Read aloud'); b.classList.remove('on'); if (speakingBtn === b) speakingBtn = null; if (!p.el.querySelector('.apSpeak.on')) p.el.classList.remove('reading'); };
  idle();
  b.onclick = async () => {
    if (auto) { if (auto.paused()) auto.resume(); else auto.pause(); autoShow(); dlog('super teacher: reading', auto.paused() ? 'paused' : 'resumed', 'from its button'); return; }
    if (b.classList.contains('on')) { dlog('ask popup: read aloud stopped'); Voice.stopReading(); return; }
    if (speakingBtn) Voice.stopReading();
    if (Voice.speaking() || streamingLive() || queueRunning) setPaused(true);
    host.parentElement.querySelectorAll(':scope > .apSpeakErr').forEach(x => x.remove());
    speakingBtn = b; p.el.classList.add('reading'); b.classList.add('on'); b.textContent = '⏹'; b.title = 'Stop reading'; b.setAttribute('aria-label', 'Stop reading');
    dlog('ask popup: read aloud', text.length, 'chars');
    try { if (p.board) await stRead(readable(text), {}, () => {}); else await Voice.readAloud(readable(text)).done; }
    catch (e) {
      dlog('ask popup: read aloud failed', String(e.message || e));
      const n = document.createElement('div'); n.className = 'apA err apSpeakErr'; n.textContent = 'Could not read it aloud: ' + (e.message || e); host.after(n);
    }
    finally { idle(); }   // also when another answer's 🔊 took over: this one must not stay on ⏹
  };
  if (p.board) { host = document.createElement('div'); host.className = 'apRead'; host.append(b, stVoiceBar()); }
  ad.after(host);
}
// the answer's Markdown as plain words: code blocks, link targets and maths markup are not read out
function readable(md) {
  let t = md.replace(/```[\s\S]*?(```|$)/g, ' (code) ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '').replace(/\$+/g, '')
    .replace(/\\sqrt\{([^{}]*)\}/g, ' square root of $1 ').replace(/\\sqrt\b/g, ' square root of ')
    .replace(/\\(alpha|beta|gamma|delta|epsilon|theta|eta|lambda|mu|pi|sigma|phi|omega|nabla|sum|infty)\b/gi, ' $1 ')
    .replace(/\\(leftarrow|gets)\b/g, ' becomes ').replace(/\\(rightarrow|to)\b/g, ' to ').replace(/\\(cdot|times)\b/g, ' times ')
    .replace(/\^\{?2\}?(?![\w}])/g, ' squared ').replace(/\^\{?3\}?(?![\w}])/g, ' cubed ').replace(/\^\{([^{}]*)\}|\^(\w)/g, ' to the power $1$2 ');
  // fractions last, innermost first, so the parts are plain words by then
  for (let i = 0; i < 4; i++) t = t.replace(/\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g, ' $1 over $2 ');
  return t.replace(/\\[a-zA-Z]+/g, ' ').replace(/[{}^]/g, ' ');
}
// a small, safe Markdown renderer for the popup: **bold**, *italic*, `code`, ``` blocks, # headings, - / 1. lists,
// [links](https://…) and $…$ / $$…$$ maths (KaTeX). Everything is escaped first, so no HTML from the model gets in.
function mdToHtml(src) {
  const esc = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const keep = [];   // code and maths, kept out of the Markdown rules and put back at the end
  const hold = html => '\u0000' + (keep.push(html) - 1) + '\u0000';
  const tex = (t, display) => { if (!window.katex) return esc(display ? `$$${t}$$` : `$${t}$`); try { return window.katex.renderToString(t, { throwOnError: false, displayMode: display }); } catch { return esc(t); } };
  let s = String(src || '').replace(/\r/g, '');
  s = s.replace(/```[^\n]*\n([\s\S]*?)(```|$)/g, (m, code) => '\n' + hold(`<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`) + '\n');
  s = s.replace(/`([^`\n]+)`/g, (m, c) => hold(`<code>${esc(c)}</code>`));
  s = s.replace(/\$\$([^$]+)\$\$/g, (m, t) => hold(tex(t, true))).replace(/\$([^$\n]+)\$/g, (m, t) => hold(tex(t, false)));
  const inline = t => esc(t)
    .replace(/\*\*(?=\S)([^*]*?\S)\*\*|__(?=\S)([^_]*?\S)__/g, (m, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_(?=\S)([^_\n]*?\S)_(?![_\w])/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([^~]*?\S)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const out = []; let para = [], list = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; } };
  for (const line of s.split('\n')) {
    let m;
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if (/^\u0000\d+\u0000$/.test(line.trim()) && /^<pre/.test(keep[+line.trim().slice(1, -1)])) { flushPara(); flushList(); out.push(line.trim()); continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flushPara(); flushList(); out.push(`<h4>${inline(m[2])}</h4>`); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); flushList(); out.push('<hr>'); continue; }
    if ((m = /^\s*(?:[-*+•])\s+(.*)$/.exec(line)) || (m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      const tag = /^\s*\d/.test(line) ? 'ol' : 'ul';
      flushPara(); if (list && list.tag !== tag) flushList(); if (!list) list = { tag, items: [] };
      list.items.push(m[1]); continue;
    }
    if ((m = /^>\s?(.*)$/.exec(line))) { flushPara(); flushList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += ' ' + line.trim(); continue; }
    flushList(); para.push(line);
  }
  flushPara(); flushList();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (m, i) => keep[+i]);
}
// web search for a popup question: the server's planner decides whether it needs current information (/api/search
// "plan"), then searches ("run"); the answer then gets the results from /api/chat (search: true). A note under the
// question says what was searched. Fails fast: a failed plan or search throws and the popup shows the error.
async function popupSearch(messages, model, session, signal, status, qd) {
  const slim = messages.filter(m => m.role !== 'system');
  const post = async step => {
    const r = await fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify({ model, session, messages: slim, step }) });
    if (!r.ok) throw new Error(`web search ${step}: HTTP ${r.status}`);
    const j = await r.json(); if (j.error) throw new Error(`web search ${step}: ${j.error}`);
    return j;
  };
  const t0 = performance.now(), plan = await post('plan');
  dlog('ask popup: web search plan', plan.enabled ? `${plan.search ? 'search' : 'no search'} via ${plan.via || '-'} ${JSON.stringify(plan.queries || [])}` : 'off');
  if (!plan.enabled || !plan.search || !(plan.queries || []).length) return false;
  status(`🔎 searching the web: “${clip(plan.queries[0], 60)}”`);
  const r = await post('run');
  const failed = (r.results || []).filter(x => x.error);
  if (failed.length && failed.length === (r.results || []).length) throw new Error('web search failed: ' + failed.map(x => x.error).join('; '));
  const hits = (r.results || []).flatMap(x => x.hits || []);
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  dlog('ask popup: web search', (r.results || []).map(x => `“${x.q}” ${x.engine || ''} ${x.error ? 'failed: ' + x.error : (x.hits || []).length + ' results'}`).join(' | '), Math.round(performance.now() - t0) + 'ms');
  const note = document.createElement('div'); note.className = 'apSearchNote';
  note.textContent = hits.length ? `🔎 searched the web: ${[...new Set(hits.map(h => host(h.url)).filter(Boolean))].slice(0, 3).join(', ')}${hits.length > 3 ? ` (${hits.length} results)` : ''}` : '🔎 searched the web: nothing useful found';
  note.title = (r.results || []).map(x => `“${x.q}” (${x.engine || 'search'})\n${(x.hits || []).map(h => `• ${h.title}\n  ${h.url}`).join('\n')}`).join('\n\n');
  qd.after(note);
  return hits.length > 0;
}
// a streamed answer from /api/chat, handing each piece of text to onDelta (thinking is not shown); search: the
// server adds the web results it found for this question
async function streamText(model, effort, session, messages, signal, search, onDelta) {
  const st = stallSignal(signal);   // nothing for 2 minutes fails it (chat.js)
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: st.signal, body: JSON.stringify({ model, effort, session, messages, search: search || undefined }) });
    if (!res.ok || !res.body) { let msg = 'HTTP ' + res.status; try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch {} throw new Error(msg); }
    const reader = res.body.getReader(), dec = new TextDecoder(); let sse = '';
    for (;;) {
      const { done, value } = await reader.read(); if (done) break; st.poke();
      sse += dec.decode(value, { stream: true }); let nl;
      while ((nl = sse.indexOf('\n')) >= 0) {
        const ln = sse.slice(0, nl).trim(); sse = sse.slice(nl + 1);
        if (!ln.startsWith('data:')) continue; const d = ln.slice(5).trim(); if (!d || d === '[DONE]') continue;
        let j; try { j = JSON.parse(d); } catch { continue; }
        if (j.error) throw new Error(j.error.message || 'stream error');
        const c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
        if (typeof c === 'string' && c) onDelta(c);
      }
    }
  } finally { st.done(); }
}

// the shortcuts card (⌨ in the top bar, or ?): one list, so the card and the keys below stay in step
const KEYS = [
  ['Lesson', [['Play / pause', ['Space'], ['S']], ['Previous step', ['←'], ['A']], ['Next step', ['→'], ['D']], ['Teach slower', ['J']], ['Normal speed', ['K']], ['Teach faster', ['L']]]],
  ['Board', [['Draw on the board yourself (on / off)', ['W']], ['Zoom to fit everything', ['T']], ['Full screen', ['F']], ['Hide / show the chat', ['C']], ['Erase the selected drawing', ['Delete']], ['Clear the selection', ['Esc']]]],
  ['Session', [['New session', ['N']], ['Open sessions', ['O']], ['Rename this session', ['R']], ['Speak a question (hold: pauses; let go to send)', ['E']], ['Speak to steer the answer (hold: pauses; let go to steer)', ['Q']], ['Ask the Super Teacher by voice (hold: pauses until it has answered aloud)', ['Z']], ['Jump to the chat box', ['Tab']], ['Back to the board from chat', ['Esc']]]],
  ['Mouse', [['Pan', ['Scroll']], ['Zoom', [/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl', 'Scroll']], ['Explain what is inside a drawing', ['Double-click']], ['Ask about a drawing, or the whole board', ['Right-click']]]],
  ['Help', [['Show these shortcuts', ['?']]]],
];
function openKeys() {
  const kbd = ks => ks.map(k => /^(Scroll|Double-click|Right-click)$/.test(k) ? `<span class="kMouse">${k}</span>` : `<kbd>${k}</kbd>`).join('<span>+</span>');
  $('#keysList').innerHTML = KEYS.map(([g, rows]) => `<section class="kGroup"><h3>${g}</h3>${rows.map(([what, a, b]) =>
    `<div class="kRow"><span>${what}</span><span class="kKeys">${kbd(a)}${b ? `<span>or</span>${kbd(b)}` : ''}</span></div>`).join('')}</section>`).join('');
  if (!$('#keysDlg').open) { $('#keysDlg').showModal(); $('#keysDlg .keysWrap').focus({ preventScroll: true }); }
  dlog('user: shortcuts card');
}
$('#keysBtn').onclick = openKeys;
$('#keysClose').onclick = () => $('#keysDlg').close();
$('#keysDlg').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });   // a click on the backdrop closes it
$('#keysDlg').addEventListener('close', () => focusBoard());

document.addEventListener('keydown', e => {
  // the shortcuts work everywhere except where text is typed (the chat box, the popup, the model search, dialogs' fields);
  // a focused button, checkbox or slider does not count, so clicking ⛶ or ✏️ Draw leaves Space, A/S/D, F, J/K/L, N, O, R, T, W and the arrows working
  const ae = document.activeElement, tag = ae && ae.tagName;
  const typing = !!ae && (tag === 'TEXTAREA' || tag === 'SELECT' || ae.isContentEditable || (tag === 'INPUT' && !/^(button|checkbox|radio|range|color|file|submit|reset)$/.test(ae.type)) || !!ae.closest('dialog[open]')) || !!(e.target.closest && e.target.closest('dialog[open]'));   // (the key's own target counts too: a dialog that closes on the key has moved the focus by now)
  // a key a dialog or field already handled (Space opening the picked lesson in Sessions, say) is not a shortcut as well
  if (e.defaultPrevented) return;
  if (e.key === 'Escape' && !ctxMenu.hidden) { e.preventDefault(); hideCtxMenu(); focusBoard(); return; }   // focus was on the menu: back to the board
  if (document.activeElement && document.activeElement.closest('.askPop')) return;   // keys typed in the popup stay in the popup
  if (e.key === 'Escape' && document.activeElement === input) { e.preventDefault(); focusBoard(); return; }
  if (e.key === 'Escape') {
    if (selection.size) { setSelection([]); return; }
    if ($('#app').classList.contains('fs')) exitFullscreen();
    $('#modelPop').hidden = true;
    return;
  }
  // Delete erases the selected drawing; with the chat box focused and empty only Delete does, so Backspace keeps editing text
  // Shift+letter / Shift+arrow / Shift+Delete is not the shortcut (Caps Lock gives an uppercase e.key but no shiftKey, so it still works); only ? takes Shift, as it needs it on most layouts
  const mods = !e.metaKey && !e.ctrlKey && !e.altKey, plain = mods && !e.shiftKey, inChat = document.activeElement === input;
  if (plain && (!typing || (inChat && e.key === 'Delete' && !input.value)) && (e.key === 'Delete' || e.key === 'Backspace') && selection.size && !scrub) { e.preventDefault(); learnerErase([...selection]); }
  // Space (anywhere but a text field) is the timeline's ▶/⏸, and so is S; a focused button gives up the focus so it is not pressed too
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // (before the first step exists the timeline is hidden, e.g. while the teacher is still thinking: then it is the chat's ⏸/▶, when that shows)
  const keyBtn = !$('#timeline').hidden ? $('#tlPlay') : !$('#pauseBtn').hidden ? $('#pauseBtn') : null;
  if ((k === ' ' || k === 's') && !typing && plain && !e.repeat && keyBtn) {
    e.preventDefault(); if (ae && ae !== document.body && !ae.closest('#boardWrap')) focusBoard(); dlog(`user: ${k === ' ' ? 'space' : 'S'} on the board → ${keyBtn.id === 'tlPlay' ? 'timeline' : 'chat pause'}`, keyBtn.id === 'tlPlay' ? keyBtn.textContent : isPaused() ? '▶' : '⏸'); keyBtn.click(); return;
  }
  // Tab (outside the text fields) jumps to the chat box; Escape in the (empty or not) chat box hands the keys back to the board
  if (e.key === 'Tab' && !typing && plain) { e.preventDefault(); if (chatHidden()) setChatHidden(false); input.focus({ preventScroll: true }); return; }
  // F toggles full screen (not while typing in the chat box or a field)
  if (!typing && plain && !e.repeat && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault(); dlog('user: F → full screen', !$('#app').classList.contains('fs')); $('#fsBtn').click(); return;
  }
  // C hides / shows the chat column, so the board can fill the window
  if (k === 'c' && !typing && plain && !e.repeat && !document.body.classList.contains('embed')) { e.preventDefault(); setChatHidden(!chatHidden()); return; }
  // N starts a new session like ＋ New, but leaves focus on the board (newSession focuses it) so shortcuts keep working
  if (k === 'n' && !typing && plain && !e.repeat) { e.preventDefault(); dlog('user: N → new session'); newSession(); return; }
  // O opens the sessions list, the same as the Sessions button
  if (k === 'o' && !typing && plain && !e.repeat) { e.preventDefault(); dlog('user: O → open sessions'); $('#sessionsBtn').click(); return; }
  // R renames this session (the same as clicking its title)
  if (k === 'r' && !typing && plain && !e.repeat && lesson) { e.preventDefault(); dlog('user: R → rename session'); $('#topicBtn').click(); return; }
  // E (held): speak a question with Hex; letting go sends it (dictate.js)
  if (k === 'e' && !typing && plain) { e.preventDefault(); if (!e.repeat) dictateDown('E'); return; }
  // Q (held): the same, but letting go steers, as ⌘/Ctrl+Enter or ↪ Steer does
  if (k === 'q' && !typing && plain) { e.preventDefault(); if (!e.repeat) dictateDown('Q', 'steer'); return; }
  if (k === 'z' && !typing && plain) { e.preventDefault(); if (!e.repeat) dictateDown('Z', 'super'); return; }
  // T zooms to fit everything on the board, the same as ⤢ Fit
  // W: the learner's pen on / off (the ✏️ Draw button)
  if (k === 'w' && !typing && plain && !e.repeat) { e.preventDefault(); dlog('user: W → draw', penMode ? 'off' : 'on'); $('#penBtn').click(); return; }
  if (k === 't' && !typing && plain && !e.repeat) { e.preventDefault(); dlog('user: T → fit'); $('#fitBtn').click(); return; }
  // J / K / L: the lesson slower (held: keeps slowing), back to 1×, faster
  if ((k === 'j' || k === 'l') && !typing && plain) { e.preventDefault(); speedBy(k === 'j' ? -1 : 1); return; }
  if (k === 'k' && !typing && plain && !e.repeat) { e.preventDefault(); setLessonSpeed(1, 'K'); return; }
  // ? shows the shortcuts card
  if (e.key === '?' && !typing && mods && !e.repeat) { e.preventDefault(); openKeys(); return; }
  // ← / A go back a step, → / D go forward one
  const back = k === 'ArrowLeft' || k === 'a', fwd = k === 'ArrowRight' || k === 'd';
  if (!typing && plain && (back || fwd) && navSteps().length) { e.preventDefault(); stepBy(back ? -1 : 1); }
});
