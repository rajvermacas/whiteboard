/* Boardy — chat UI, suggestions, question tree, side questions and going back */
'use strict';
// ======================================================================
// chat UI
// ======================================================================
const msgBox = $('#messages'), input = $('#input'), sendBtn = $('#sendBtn');
// The chat follows the newest text only while the learner is at the bottom. Scrolling up (wheel, scrollbar, keys, touch)
// stops the follow so the typing can't yank the view back every frame; scrolling back to the bottom, or sending a
// message, turns it on again.
let chatFollow = true, chatSetTop = -1;
function scrollChat(force) {
  if (force) chatFollow = true;
  if (!chatFollow) return;
  msgBox.scrollTop = msgBox.scrollHeight; chatSetTop = msgBox.scrollTop;
}
msgBox.addEventListener('scroll', () => {
  if (msgBox.scrollTop === chatSetTop) return;   // our own scroll
  chatFollow = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 8;
}, { passive: true });
msgBox.addEventListener('wheel', e => { if (e.deltaY < 0) chatFollow = false; }, { passive: true });
// the "↗ tab" tag of a message: its tab's name, and whether the tab is still open
function paintTabTag(a, m) {
  a.textContent = '↗ ' + (tabTitle(m.tab) || m.tabTitle || 'tab'); a.title = tabs.has(m.tab) ? 'Show this tab' : 'This tab was closed';
  a.disabled = !tabs.has(m.tab);
}
// the bubble's tab tag, brought in line with its message now: added, renamed, or removed when the message is back on the
// main board (a closed tab moves its messages there). renderChat reuses a live bubble, so the tag cannot be made once only
function syncTabTag(d, m) {
  const has = m.tab && m.tab !== TAB_MAIN && (m.role === 'user' || m.role === 'assistant');
  let a = d.querySelector('.tabTag');
  if (!has) { if (a) a.remove(); return; }
  if (!a) { a = document.createElement('button'); a.type = 'button'; a.className = 'tabTag'; d.insertBefore(a, d.querySelector('.topics, .meta')); }
  a.onclick = () => switchTab(m.tab);   // the message may have moved to another tab (a closed one): the click must follow it now, not the tab it was made for
  paintTabTag(a, m);
}
function bubble(m) {
  const d = document.createElement('div');
  d.className = 'msg ' + m.role;
  const body = document.createElement('span'); body.className = 'body'; body.textContent = m.text || ''; d.appendChild(body);
  if (m.role === 'user' && ((m.about && m.about.length) || m.sketch)) { const a = document.createElement('span'); a.className = 'about'; a.textContent = [m.about && m.about.length ? 'about ' + m.about.join(', ') : '', m.sketch ? 'with your sketch' : ''].filter(Boolean).join(' · '); d.appendChild(a); }
  if (m.role === 'user' && m.images && m.images.length) {   // pasted images: small thumbnails; a click opens the full picture
    const t = document.createElement('div'); t.className = 'thumbs';
    for (const th of m.images) { const im = document.createElement('img'); im.src = th; im.alt = 'your image'; im.onclick = () => showImage(fullImages.get(th) || th); t.appendChild(im); }
    d.appendChild(t);
  }
  if (m.role === 'user' && m.via === 'popup') { const a = document.createElement('span'); a.className = 'steer'; a.textContent = '💬 sent from an Ask whiteboard popup'; d.appendChild(a); }
  if (m.role === 'user' && m.steer) { const a = document.createElement('span'); a.className = 'steer'; a.textContent = '↪ sent while the teacher was answering'; d.appendChild(a); }
  syncTabTag(d, m);
  if (m.role === 'assistant' && m.topics) renderTopics(d, m);
  if (m.role === 'assistant') { const meta = document.createElement('span'); meta.className = 'meta'; meta.textContent = m.meta || ''; d.appendChild(meta); }
  d.msgRef = m; msgBox.appendChild(d); scrollChat(m.role === 'user');
  return d;
}
// "What should I learn next?": the teacher answers with topic cards (depth "suggest"); picking one starts teaching it.
// On an empty board it is taught right here (the session takes the topic's name); a board already in use keeps its
// lesson and the topic starts in a new session of its own.
function renderTopics(d, m) {
  const old = d.querySelector('.topics'); if (old) old.remove();
  const box = document.createElement('div'); box.className = 'topics';
  for (const t of m.topics) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'topic';
    const h = document.createElement('b'); h.textContent = t.title; b.appendChild(h);
    if (t.why) { const w = document.createElement('span'); w.textContent = t.why; b.appendChild(w); }
    b.title = 'Start learning this'; b.onclick = () => startTopic(t); box.appendChild(b);
  }
  d.insertBefore(box, d.querySelector('.meta'));
}
async function startTopic(t) {
  dlog('user: picked the suggested topic', JSON.stringify(t.title));
  if (objs.size || tabs.size > 1) await newSession();
  else stopAll(true, 'picked a suggested topic');   // the suggestion may still be typing: the chosen topic is a fresh lesson, not a side question
  lesson.topic = t.title; lesson.autoName = false; renderTitle(); saveSoon();
  ask(`Teach me ${t.title}.${t.why ? ` You suggested it because: ${t.why}` : ''}`);
}
// the bubble of an answer: t.el, or (renderChat made new bubbles since, e.g. a tab closed after a reload) the one that
// shows its message. Relies on one bubble per message: every bubble remembers its message (msgRef)
const bubbleOf = t => t.el && t.el.isConnected ? t.el : t.msg && [...msgBox.children].find(e => e.msgRef === t.msg) || null;
function renderChat(fresh = false) {
  // a message already shown keeps its bubble: an answer still coming in writes into that node (turn.el), so a
  // rename or a closed tab must not swap it for a copy. Only its tab tag is brought up to date.
  // fresh: every bubble is built again from its message (a restore that changed what the messages say)
  const had = new Map(fresh ? [] : [...msgBox.children].filter(d => d.msgRef).map(d => [d.msgRef, d]));
  // a waiting side question's bubble is not in `chat` yet (it joins when its answer takes over): keep it on screen,
  // right after as many of the chat's messages as it followed (its ✕ Cancel lives in it)
  const inChat = new Set(chat), pendingMsgs = new Set([...pendingHeld].map(t => t.heldUser && t.heldUser.msg).filter(Boolean));
  const keep = new Map(); let seen = 0;
  for (const d of msgBox.children) {
    if (!d.msgRef) continue;
    if (inChat.has(d.msgRef)) { seen++; continue; }
    if (!pendingMsgs.has(d.msgRef)) continue;   // anything else not in the chat (a note, a cleared lesson) is not kept
    keep.set(seen, [...(keep.get(seen) || []), d]);
  }
  msgBox.textContent = '';
  if (!chat.length) {
    bubble({ role: 'system', text: MCP_MODE ? 'Connected to opencode. Ask your question there: its answer is drawn on this board, and the captions appear here.\nSelect things or sketch with ✏️ Draw; opencode can see both.' : lesson ? `Ask about anything; the teacher answers by drawing on the board.\nAnswers are generated live and can be wrong.` : 'Start a session to begin.' });
  }
  let n = 0;
  const placeKept = () => { for (const d of keep.get(n) || []) { syncTabTag(d, d.msgRef); msgBox.appendChild(d); } };
  placeKept();
  for (const m of chat) {
    const d = had.get(m);
    if (!d) bubble(m); else { syncTabTag(d, m); msgBox.appendChild(d); }
    n++; placeKept();
  }
  scrollChat(false);
  renderChips(); renderCtx();
}
// Suggested prompts are all written by the model for what is on the board right now; none are fixed. After an
// answer they are the "next" questions it gave; otherwise (a drawing selected, several selected, a sketch of yours,
// an empty board, an answer without them) a quick low-reasoning call writes them, cached per situation.
const suggestCache = new Map(); let suggestTimer = null, suggestAbort = null;
// the suggestion row scrolls sideways: a mouse wheel scrolls it too, and the edges fade where chips are hidden
const chipsBox = $('#chips');
function chipEdges() { const b = chipsBox, x = b.scrollLeft, max = b.scrollWidth - b.clientWidth; b.classList.toggle('moreL', x > 2); b.classList.toggle('moreR', x < max - 2); }
chipsBox.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && chipsBox.scrollWidth > chipsBox.clientWidth) { chipsBox.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
chipsBox.addEventListener('scroll', chipEdges, { passive: true });
new ResizeObserver(chipEdges).observe(chipsBox);
new MutationObserver(() => { chipsBox.scrollLeft = 0; chipEdges(); }).observe(chipsBox, { childList: true });
function renderChips() {
  renderTodo();   // the plan panel follows the lesson (a new or opened session too)
  const box = $('#chips'); box.textContent = '';
  const add = (label, q, primary, act) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = label; if (primary) b.className = 'primary'; b.onclick = act || (() => ask(q || label)); box.appendChild(b); };
  if (!lesson) { add('Choose a topic', null, true); box.lastChild.onclick = openTopic; return; }
  const ids = [...selection].filter(id => objs.has(id));
  const dynamic = (kind, names) => {
    const key = `${lesson.session}|${kind}|${names.join('|')}|${chat.length}`;
    const got = suggestCache.get(key);
    if (Array.isArray(got)) { got.forEach(q => add(q)); return; }
    const w = document.createElement('span'); w.className = 'chipWait'; w.textContent = '✨ suggesting questions…'; box.appendChild(w);
    if (got === 'pending') return;
    clearTimeout(suggestTimer);
    suggestTimer = setTimeout(() => { suggestCache.set(key, 'pending'); writeSuggestions(kind, names, key); }, 350);   // not on every click
  };
  if ([...inkSinceAsk].some(id => objs.has(id))) {
    // no "Check my drawing" chip here: the board's own button attaches the sketch and waits for the learner's words
    dynamic('sketch', [...objs.keys()].filter(id => !inkSinceAsk.has(id)).slice(-12).map(nameOf));
    return;
  }
  if (ids.length === 1) {
    const n = nameOf(ids[0]);
    add(`Open up “${n}”`, drillQuestion(n), true);       // the same as double-clicking it
    dynamic('one', [n]);
  } else if (ids.length > 1) {
    dynamic('many', ids.slice(0, 8).map(nameOf));
  } else if (!chat.some(m => m.role === 'user')) {
    if (!lesson.autoName) dynamic('start', [lesson.topic]);
  } else {
    const last = [...chat].reverse().find(m => m.role === 'assistant');
    if (last && last.topics) { last.topics.forEach((t, i) => add('📚 ' + t.title, null, i === 0, () => startTopic(t))); return; }
    // the lesson's to-do list (a course's chapters) still has tasks to teach (not while the next answer is on its way)
    const nt = !sendsPending && !streamingLive() && !queueRunning && !parked && !isPaused() && !pendingHeld.size && todoNext();
    if (nt) add(lesson.todo.course ? `Continue: chapter ${nt.n}. ${nt.task}` : `Continue: ${nt.task}`, planNextQ(nt), true);
    const waits = !nt && lesson.todo && lesson.todo.awaitGo && !sendsPending && !streamingLive() && !queueRunning && !pendingHeld.size;
    if (waits) add('✅ Go ahead with this plan', GO_AHEAD_Q, true);   // the plan shown first (teacher.js planOutline)
    if (last && last.next && last.next.length) last.next.forEach((q, i) => add(q, null, i === 0 && !nt && !waits));
    else if (last && last.text && !streamingLive()) dynamic('after', []);
  }
}
async function writeSuggestions(kind, names, key) {
  if (!lesson) return;   // e.g. a timer from a lesson that was deleted meanwhile
  if (suggestAbort) suggestAbort.abort();
  const ac = suggestAbort = new AbortController();
  const L = lesson, model = settings.model || (models[0] && models[0].id);
  const lastUser = [...chat].reverse().find(m => m.role === 'user'), lastA = [...chat].reverse().find(m => m.role === 'assistant' && m.text);
  const labels = [...new Set([...objs.keys()].map(nameOf).filter(Boolean))].slice(-30);
  const ask = {
    one: `The learner selected the drawing “${names[0]}” on the board. Write questions about it: what it is, why it is there or works that way, what it connects to, an example or a "what if".`,
    many: `The learner selected these drawings together: ${names.map(n => `“${n}”`).join(', ')}. Write questions about how they relate, compare or flow into each other.`,
    sketch: `The learner just drew their own sketch on the board (near: ${names.map(n => `“${n}”`).join(', ') || 'an empty board'}). Write questions they could ask about their sketch: to check it, improve it, or find what is missing. Their sketch is attached when they ask.`,
    start: `The lesson is called “${names[0]}” and nothing has been asked yet. Write good first questions to start it: the big picture, how it works inside, a concrete example.`,
    after: 'Write the follow-up questions the learner would naturally ask next about what was just explained and drawn.',
  }[kind];
  const ctx = [`Lesson: ${L.topic || ''}`, lastUser ? `Learner last asked: ${String(lastUser.text).slice(0, 300)}` : '', lastA ? `Teacher last said: ${String(lastA.text).slice(-600)}` : '', labels.length ? `On the board: ${labels.join(', ')}` : ''].filter(Boolean).join('\n');
  try {
    const out = await quickText(model, L.session + '-suggest', [
      { role: 'system', content: 'You write the suggested questions shown as buttons under a whiteboard lesson for a technical learner. Reply with only a JSON array of 3 questions, each at most 8 words, specific to this board (name its actual things), not generic ("tell me more"), and different from each other. Write them in the language of the learner\'s last message (English if there is none).' },
      { role: 'user', content: `${ctx}\n\n${ask}` }], ac.signal);
    const m = out.match(/\[[\s\S]*\]/); const list = m ? JSON.parse(m[0]) : [];
    const asText = x => typeof x === 'string' ? x : x && typeof x === 'object' ? (x.question || x.text || x.q || x.label || Object.values(x).find(v => typeof v === 'string') || '') : '';
    const qs = (Array.isArray(list) ? list : []).map(x => clip(asText(x).trim(), 70)).filter(Boolean).slice(0, 4);
    suggestCache.set(key, qs);
    dlog('suggested', kind, JSON.stringify(qs));
  } catch (e) { if (ac.signal.aborted) { suggestCache.delete(key); return; } suggestCache.set(key, []); dlog('suggestions failed', String(e)); }
  if (suggestCache.size > 60) suggestCache.delete(suggestCache.keys().next().value);
  if (lesson === L) renderChips();
}
// one short non-streamed answer from the model (titles, suggestions), read from the SSE stream
// A side request to /api/chat (quickText, the ask popup) fails when nothing arrives for 2 minutes, before the answer
// starts or while it streams, like the lesson's own stream (teacher.js). poke() after each chunk; done() when it ends.
function stallSignal(signal, ms = window.__wbtStallMs || 120000) {
  const ac = new AbortController(); let timer;
  const poke = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(new Error('The model stopped sending anything for 2 minutes.')), ms); };
  poke();
  return { signal: signal ? AbortSignal.any([signal, ac.signal]) : ac.signal, poke, done: () => clearTimeout(timer) };
}
async function quickText(model, session, messages, signal) {
  const eff = defaultEffort(model), st = stallSignal(signal);
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: st.signal, body: JSON.stringify({ model, effort: eff === 'auto' ? null : eff, session, messages }) });
    if (!res.ok || !res.body) throw new Error('http ' + res.status);
    const reader = res.body.getReader(), dec = new TextDecoder(); let sse = '', out = '';
    for (;;) {
      const { done, value } = await reader.read(); if (done) break; st.poke();
      sse += dec.decode(value, { stream: true }); let nl;
      while ((nl = sse.indexOf('\n')) >= 0) {
        const ln = sse.slice(0, nl).trim(); sse = sse.slice(nl + 1);
        if (!ln.startsWith('data:')) continue; const d = ln.slice(5).trim(); if (!d || d === '[DONE]') continue;
        try { const j = JSON.parse(d), c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content; if (typeof c === 'string') out += c; } catch {}
      }
    }
    return out;
  } finally { st.done(); }
}
// The working line in a teacher bubble before its answer starts: a spinner, what it is doing (bold), the model as a
// small tag, the time so far on the right and, under it, the step it is on. s is { title, tag, detail }. Built once per
// bubble and updated in place, so the spinner keeps turning.
function paintStatus(body, s, secs) {
  let el = body.querySelector(':scope > .stLine');
  if (!el) {
    body.textContent = ''; el = document.createElement('span'); el.className = 'stLine';
    el.innerHTML = '<span class="stSpin" aria-hidden="true"></span><span class="stMain"><span class="stHead"><span class="stTitle"></span><span class="stTag"></span><span class="stTime"></span></span><span class="stDetail"></span></span>';
    body.appendChild(el);
  }
  const set = (c, t) => { const x = el.querySelector(c); if (x.textContent !== (t || '')) x.textContent = t || ''; x.hidden = !t; };
  set('.stTitle', s.title); set('.stTag', s.tag); set('.stTime', secs + 's'); set('.stDetail', s.detail);
}
// the same as one line of text (the waiting note of a question asked in the background)
const statusText = s => `${s.title}${s.tag ? ` (${s.tag})` : ''}${s.detail ? `: ${s.detail}` : ''}`;
// "Teaching…" at the end of the live answer, with animated dots, for as long as the teacher is working (while Stop
// shows). Not while it is still thinking (that line has its own timer) and it says "Paused" while paused.
const teachEl = document.createElement('span'); teachEl.className = 'teaching'; teachEl.setAttribute('aria-hidden', 'true');
let voicePending = false;   // the queue waits for a sentence's speech to be made (teacher.js)
function renderTeaching(working = liveWorking(), paused = isPaused()) {
  const t = liveTurn, host = t && !t.held && t.el && t.el.isConnected ? t.el : null;
  if (!working || scrub || !host || t.thinking) { teachEl.remove(); return; }
  const label = paused ? 'paused' : voicePending ? 'voice' : 'teaching';
  const dots = '<i>.</i><i>.</i><i>.</i>';
  if (teachEl.dataset.label !== label) { teachEl.dataset.label = label; teachEl.innerHTML = paused ? 'Paused' : voicePending ? 'Preparing the voice' + dots : 'Teaching' + dots; }
  teachEl.classList.toggle('paused', paused);
  const meta = host.querySelector('.meta');
  if (teachEl.parentNode !== host || teachEl.nextSibling !== meta) { host.insertBefore(teachEl, meta); scrollChat(); }
}
// the composer's buttons share one icon set: drawn at the same size and line weight, so no emoji or font glyph sticks out
const COMPOSER_ICONS = {
  clip: '<path d="M20.5 11.2l-8.3 8.3a5 5 0 0 1-7.1-7.1l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6"/>',
  pause: '<rect x="6.5" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.9" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
  play: '<path d="M8 5.5v13a.8.8 0 0 0 1.2.7l10.4-6.5a.8.8 0 0 0 0-1.4L9.2 4.8A.8.8 0 0 0 8 5.5z" fill="currentColor" stroke="none"/>',
  stop: '<rect x="5.5" y="5.5" width="13" height="13" rx="2.4" fill="currentColor" stroke="none"/>',
  steer: '<path d="M5 5v5.5a4 4 0 0 0 4 4h10"/><path d="M15 10.5l4 4-4 4"/>',
  send: '<path d="M4.5 11.3L19.4 4.6a.6.6 0 0 1 .8.8l-6.7 14.9a.6.6 0 0 1-1.1-.1l-1.8-5.8-5.8-1.8a.6.6 0 0 1-.1-1.1z" fill="currentColor"/>',
};
function setIcon(btn, name) {
  if (btn.dataset.icon === name) return;
  btn.dataset.icon = name;
  btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${COMPOSER_ICONS[name]}</svg>`;
}
[['imgBtn', 'clip'], ['pauseBtn', 'pause'], ['stopBtn', 'stop'], ['steerBtn', 'steer'], ['sendBtn', 'send']].forEach(([id, n]) => setIcon($('#' + id), n));
function updateSendBtn() {
  renderTreeSoon();
  const working = liveWorking(), p = isPaused();
  renderTeaching(working, p);
  const pb = $('#pauseBtn');
  if (scrub) {
    // a scrubbed lesson: this button pauses / resumes its playback, the same as the timeline's ⏸/▶
    const held = isPaused(); pb.hidden = !scrub.playing; setIcon(pb, held ? 'play' : 'pause'); pb.classList.toggle('on', held); tip(pb, held ? 'Resume the playback' : 'Pause the playback');
  } else {
    pb.hidden = !working && !p; setIcon(pb, p ? 'play' : 'pause'); pb.classList.toggle('on', p);
    tip(pb, (p ? 'Play' : 'Pause') + ' (Space or S)');
  }
  scheduleAutoBack();
  renderResumeBar();
  syncPlayButton();
  // while the teacher works you can still send: the message steers the answer (Stop is its own button)
  $('#stopBtn').hidden = !working;
  const teaching = working && !p && !scrub;
  $('#steerBtn').hidden = !(teaching || (p && !scrub));
  renderPendingPill();
  tip($('#steerBtn'), `Steer (${STEER_KEY}, or hold Q to say it)`);
  tip(sendBtn, teaching || (p && !scrub) ? 'Send as a side question (↵)' : 'Send (↵)');
  if (!(inkSinceAsk.size && !penMode)) input.placeholder = askPlaceholder();
}
$('#stopBtn').onclick = () => { dlog('user: ■ stop'); if (lesson) lesson.planHalted = true; planCancel(); stopAll(true, 'stop button'); };
// icon buttons: the label shows on hover (and is what screen readers read)
function tip(el, text) { if (el.dataset.tip !== text) { el.dataset.tip = text; el.setAttribute('aria-label', text); el.removeAttribute('title'); } }
tip($('#stopBtn'), 'Stop');
$('#pauseBtn').onclick = () => { dlog('user:', scrub ? (isPaused() ? 'resume playback' : 'pause playback') : isPaused() ? '▶ play' : '⏸ pause'); if (scrub) { if (scrub.playing) setPaused(!isPaused()); return; } if (isPaused()) releasePauseHold('play'); setPaused(!isPaused()); };
$('#resumeGo').onclick = () => {
  dlog('user: ▶ continue set-aside answer'); releasePauseHold('continue');
  const fromApp = appPaused; continueParked();
  if (fromApp && isPaused()) setPaused(false);   // the app paused it, not the learner: Continue plays, as the reload note says
};
$('#resumeX').onclick = () => { dlog('user: ✕ drop set-aside answer', lab(parked && parked.turn)); dropParked(); };

let appPaused = false;   // the app paused it (a reload restore, or back from a side answer asked while paused), not the learner: Continue plays
function setPaused(on) {
  if (!on && stv.gate && stInterrupt()) { /* the learner chose the lesson: the reading stopped (supert.js), the lesson plays now */ }
  else if (!on && stv.gate) { dlog('▶ while the Super Teacher reads: the lesson plays on when it has finished'); stGateWait().then(() => setPaused(false)); return; }   // one voice at a time (supert.js)
  if (!on) appPaused = false;
  if (on && pausedAt == null) { pausedAt = performance.now(); Voice.pause(); stBackNoteOff(true); dlog('paused'); }   // a pause: no "back to the lesson" later
  else if (!on && pausedAt != null) {
    pausedTotal += performance.now() - pausedAt; pausedAt = null; Voice.resume(); pauseWaiters.splice(0).forEach(f => f()); dlog('resumed');
  }
  document.body.classList.toggle('paused', isPaused());
  updateSendBtn();
}
// set-aside answers may still be streaming in the background: they do not count as "the teacher is answering"
function streamingLive() { return activeStreams - forks.filter(f => !f.turn.streamDone).length > 0; }
// A question asked while paused forks the lesson: the paused answer is set aside (what is left of it, plus the
// sentence that was cut short) on a stack, the question is answered, and then the teacher goes back to where it
// forked. A question during a side answer forks again, so nested questions unwind in order, like a teacher would.
// Looking back with ‹ / the slider sets the answer aside the same way; reaching the end of the recap picks it up.
let liveTurn = null;
function parkLive(why = 'look') {   // why: 'question' (a side question) or 'look' (looking back)
  const t = liveTurn, wasPaused = isPaused();   // wasPaused: only looking back keeps it (a side answer always goes back playing)
  const busy = t && !forks.some(f => f.turn === t) && (!t.streamDone || queue.length || queueBusy || Voice.speaking());
  if (!busy) {
    if (streamingLive() || queueRunning) stopAll(false, 'set aside: nothing left', true);
    setPaused(false); return;   // keeps the answers waiting to come in
  }
  t.parkedQ = queue.splice(0);
  const cut = lastSay && lastSay.turn === t && (queueBusy || Voice.speaking() || (t.parkedQ.length && !!t.parkedQ[0].cmd));   // a drawing of the sentence just said still to come
  // the sentence that was cut short is said again. Set aside by a question, from its start (after "back to …");
  // set aside by looking back, from where the voice stopped, and not at all if it had already been said in full
  if (cut) {
    const pos = Voice.position(), mine = pos && lastSay.voice && pos.h === lastSay.voice;
    if (why === 'look' && lastSay.voice && !mine && !Voice.speaking() && queueBusy) dlog('set aside after its sentence was said: it is not said again');
    else t.parkedQ.unshift({ ...lastSay, repeat: true, voice: Voice.enabled() ? (why === 'look' && mine ? lastSay.voice : Voice.prepare(lastSay.say)) : null, from: why === 'look' && mine ? Math.max(0, pos.at - 0.3) : 0 });
  }
  if (currentItem && currentItem.cmd && currentItem.turn === t) currentItem.keep = true;
  forks.push({ turn: t, why, wasPaused, abort: t.abort, say: lastSay && lastSay.turn === t ? lastSay.say : '' }); parked = forks[forks.length - 1];
  if (abortCtl === t.abort) abortCtl = null;          // Stop during the side answer must not cut the set-aside stream
  dlog('set aside', lab(t), '(' + why + '):', t.parkedQ.length, 'lines', t.streamDone ? '' : '(still streaming)', '· stack:', forkStack());
  gen++; Voice.stop(); narrationDone = Promise.resolve(); finishTyping(); hideIcon(pen); hideIcon(eraser);
  setPaused(false);
  renderResumeBar();
}
const forkStack = () => forks.length ? forks.map(f => lab(f.turn)).join(' > ') : 'empty';
const forkLeft = f => (f.turn.parkedQ && f.turn.parkedQ.length) || !f.turn.streamDone;
// questions asked while the lesson was paused hold it: it stays paused until their answers play (they do as soon as
// they are ready), and only goes back to the paused answer once they are answered. Pressing ▶ lets it go on meanwhile.
const pauseHeldFirst = () => [...pendingHeld].filter(t => t.pausedAsk && !t.dropped).sort((a, b) => (a.seq || 0) - (b.seq || 0))[0] || null;
const pauseHold = () => !!pauseHeldFirst();
function releasePauseHold(why) {
  const n = [...pendingHeld].filter(t => t.pausedAsk).length; if (!n) return;
  for (const t of pendingHeld) t.pausedAsk = false;
  dlog('▶ pressed:', n, 'question(s) asked while paused no longer hold the lesson (' + why + ')');
  if (waitingFor) { waitingFor = null; renderPendingPill(); }
}
function popFork() { const f = forks.pop(); parked = forks[forks.length - 1] || null; return f; }
function continueParked() {
  if (!parked || streamingLive() || queueRunning) return;
  tabAway = false; waitingFor = null;
  // a set-aside answer with nothing left (it finished in the background): close it and go one level further back
  const left = [];   // the finished answers this goes back up out of
  while (parked && !forkLeft(parked)) { const f = popFork(); f.turn.parkedQ = null; left.push(f.turn); }
  const p = parked; if (!p) { updateSendBtn(); return; }
  popFork();
  const t = p.turn, items = t.parkedQ || []; t.parkedQ = null;
  if (t.tab && t.tab !== activeTab && tabs.has(t.tab)) switchTabNow(t.tab, 'follow');   // back to the board that answer was drawing on
  t.run.gen = gen;                                   // its remaining lines animate again
  const side = liveTurn && liveTurn !== t ? liveTurn : null;   // the side answer that just finished
  // a question still waiting inside an answer it leaves (▶ pressed while it was being written) is not lost: it now
  // waits in this answer, so it comes in next (order.js only looks at the answer the teacher is in and the ones above)
  for (let x = side; x && x !== t && left.length < 20 && !forks.some(f => f.turn === x); x = x.from) left.push(x);
  for (const x of left) reparentQuestions(x, t);
  liveTurn = t;                                      // pausing it again and asking forks it again
  if (!t.streamDone) abortCtl = t.abort;
  // nothing came in between (it was only set aside to look back, or to switch tabs): carry on in the same bubble.
  // Only when a side answer sits in between does it need a new bubble saying where it picks up again (a system note,
  // like the one after a reload, or a question nobody answered yet is not an answer: it does not count)
  const here = bubbleOf(t); if (here) t.el = here;
  let between = false; for (let e = here && here.nextElementSibling; e; e = e.nextElementSibling) between = between || e.classList.contains('assistant');
  if (here && !between) dlog('back to', lab(t), ': same bubble (nothing in between)');
  else {
  t.el = bubble({ role: 'assistant', text: '', meta: '', tab: t.tab, tabTitle: tabTitle(t.tab) });
  const contEl = document.createElement('span'); contEl.className = 'cont'; contEl.textContent = `↩ back to where we left off${p.say ? `: “${p.say.slice(0, 60)}${p.say.length > 60 ? '…' : ''}”` : ''}`; t.el.insertBefore(contEl, t.el.firstChild);
  }
  dlog('back to', lab(t), 'from', lab(side), ':', items.length, 'lines · stack:', forkStack());
  Voice.unlock();
  // back from a side question: say so out loud, show it on the board, and look at where that answer was drawing
  // (any side answer counts: a question asked while paused, a double-click, or a question asked while looking back)
  if (p.why === 'question' || side) {
    // the way back is said in the teacher's own words: the side answer ends with a "back" line naming what the lesson
    // was explaining (teacher.js). The learner's question is never quoted back at them
    const isDrill = x => /^what is inside /.test(x.q || '');
    const about = x => isDrill(x) ? x.q : `“${clip(x.q, 40)}”`;   // the banner lists what was closed (shown, not said)
    // side answers in between that already finished (a question asked inside them): count them too, innermost first
    const via = []; for (let x = side && side.from; x && x !== t && via.length < 5; x = x.from) via.push(x);
    const done = side && isDrill(side) ? `That is ${side.q}.` : 'That answers your question.';
    const also = via.length ? ` That also finishes ${via.length > 1 ? 'the questions' : 'the question'} you asked before it.` : '';
    const back = side && side.back;
    const line = `${done}${also} ${back ? back.say : 'Now, back to where we were.'}`;
    items.unshift({ say: line, turn: t, run: t.run, voice: Voice.enabled() ? Voice.prepare(line) : null });
    showBackBanner(back && back.topic || 'where we were', p.say, [side, ...via].filter(Boolean).map(about));
    const ids = [...t.drew].filter(id => objs.has(id)).slice(-6);
    if (ids.length) {
      const b = ids.map(id => bbOf(objs.get(id))).reduce((r, b) => ({ x: Math.min(r.x, b.x), y: Math.min(r.y, b.y), width: Math.max(r.x + r.width, b.x + b.width) - Math.min(r.x, b.x), height: Math.max(r.y + r.height, b.y + b.height) - Math.min(r.y, b.y) }));
      lastUserCamera = 0; animateCamera(cameraFor(b, 120, camera.scale), 700);
    }
  }
  items.forEach(enqueue);
  updateSendBtn(); kickHeads();   // back on this tab: its next question, if ready, comes in at a sentence
}
// ---- answers asked in the background (double-click while the teacher is teaching) ----
// The lesson keeps going until the answer really starts arriving. Then, at the end of the current sentence, the
// lesson is set aside like a question asked while paused, the answer is shown and explained, and the teacher goes back.
function takeSwitch() { const f = switchReq; switchReq = null; if (f) f(); }
function requestRelease(t) {
  if (t.releasing || t.retryTimer || !t.held || unloading) return;   // retryTimer: it waits for the learner (below), and asks again when they are done   // the page is going away: a waiting answer stays waiting in the checkpoint (base.js)
  if (!t.ready) { t.ready = true; t.readyAt = Date.now(); renderPendingPill(); }   // its answer is arriving
  // only the question at the front of the queue of the tab the teacher is in takes over (order.js); the others wait
  // their turn and are picked up when they reach it (kickHeads / scheduleAutoBack)
  if (!mayTakeOver(t)) { if (!t.loggedWait) { t.loggedWait = true; dlog('ready, waits its turn:', lab(t), '· asked in', lab(t.parentTurn), '· teacher in', lab(currentNode()), '· next there', lab(headOf(t.parentTurn || null))); } return; }
  // the lesson is playing: voice this answer's first lines behind the lines playing now and keep teaching meanwhile;
  // it takes over only once they have audio, so neither the lesson nor the learner waits for its voice. Checked every
  // 300 ms on the question's one wait timer (a cancelled question has no held lines and stops it)
  if (Voice.enabled() && queueRunning && !isPaused()) {
    if (t.intro && !t.introVoice) t.introVoice = Voice.prepare(t.intro);
    const says = t.held.filter(i => i.say != null && i.voice).slice(0, 2).map(i => i.voice);
    t.voiceWait = t.voiceWait || Date.now();   // at most 12 s: synthesis has no timeout of its own, play() times out a line without audio
    if ((!Voice.ready([t.introVoice, ...says]) || (!says.length && !t.streamDone)) && Date.now() - t.voiceWait < 12000) {   // no spoken line yet: wait for one
      if (!t.loggedVoice) { t.loggedVoice = true; dlog('ready, voicing its first lines while the lesson goes on:', lab(t)); }
      t.retryTimer = setTimeout(() => { t.retryTimer = null; if (t.held) requestRelease(t); }, 300);
      return;
    }
  }
  dlog('ready, takes over at the next sentence:', lab(t));
  t.releasing = true;
  // voice its first lines now (paused or idle: nothing else is playing), so they are ready when it starts
  if (Voice.enabled()) {
    if (t.intro && !t.introVoice) t.introVoice = Voice.prepare(t.intro);
    Voice.prefetch([t.introVoice, ...t.held.filter(i => i.say != null && i.voice).slice(0, 1).map(i => i.voice)]);
  }
  const go = () => releaseHeld(t);
  // nothing is being said or drawn right now: take over at once; otherwise at the next sentence boundary
  // paused: nothing plays until it would end a sentence, so the paused answer is set aside now and this one plays
  if (!queueRunning || isPaused()) { go(); return; }
  // one handover per sentence boundary: after an earlier one takes over, this one is looked at again (it may now
  // have to wait for that sibling)
  const prev = switchReq; switchReq = prev ? () => { prev(); t.releasing = false; requestRelease(t); } : go;
  setTimeout(() => { if (t.held && switchReq) { dlog('no sentence boundary in time: switching anyway'); takeSwitch(); } }, 12000);
}
function releaseHeld(t, idle = false) {
  if (!t.held) return;
  if (unloading) { t.releasing = false; return; }
  if (!idle && !mayTakeOver(t)) { t.releasing = false; return; }   // no longer its turn (the teacher moved on): wait
  // looking back / at another tab: wait until live again; the learner is speaking (hold E/Q): wait until sent; the
  // learner is drawing (pen on): wait until the pen is put down. One wait per question, checked every 500 ms; it asks
  // to take over again only once the learner is done
  const blocked = () => scrub || (tabAway && parked) || micBusy() || penMode;
  // looking back (even playing the replay): a ready answer does not wait for the look-back to end. The board goes
  // back to live (the answer that was playing stays set aside, as for any look-back) and this one plays now
  // Not inside the call that got here: un-pausing while stepping back (showStep) wakes waiters synchronously and still
  // needs its look-back afterwards. An answer restored after a reload never pulls the learner out (it waits for ▶ / live)
  if (scrub && !t.wasRestored && !(tabAway && parked) && !micBusy() && !penMode && !t.yankTimer) t.yankTimer = setTimeout(() => {
    t.yankTimer = null;
    if (!t.held || !scrub || (tabAway && parked) || micBusy() || penMode) return;
    dlog('ready while looking back: back to the live board to play', lab(t)); exitScrub(false, true); clearTimeout(t.retryTimer); t.retryTimer = null; t.releasing = false; requestRelease(t);
  }, 0);
  if (blocked()) {
    t.releasing = false;
    const check = () => { if (!t.held) { t.retryTimer = null; return; } if (blocked()) { t.retryTimer = setTimeout(check, 500); return; } t.retryTimer = null; requestRelease(t); };
    if (!t.retryTimer) t.retryTimer = setTimeout(check, 500);
    return;
  }
  // a side answer plays as soon as it is ready (in the order asked), whether the lesson is playing or paused, nested
  // ones too. Only answers brought back by a page reload wait for ▶: nothing may start talking on its own after a reload.
  if (isPaused() && t.restored) {
    t.releasing = false;
    if (!t.waitResume) { dlog('restored after a reload, waits for ▶:', lab(t)); t.waitResume = true; t.ready = true; renderPendingPill(); pauseWaiters.push(() => { t.waitResume = false; t.restored = false; t.wasRestored = true; if (t.held) requestRelease(t); }); }
    return;
  }
  if (isPaused()) dlog('ready while paused: plays now', lab(t));
  if (t.steerOf) cutForSteer(t);          // a steer: the answer it steers stops here for good
  else parkLive('question');              // the running answer is set aside (if it is still going) and continues afterwards
  if (!t.held) return;                    // setting it aside woke a waiter that already took this answer over (or dropped it)
  pendingHeld.delete(t); if (waitingFor === t) waitingFor = null; renderPendingPill();
  t.heldUser.msg.at = learnStamp(); chat.push(t.heldUser.msg, t.msg);   // stamped as it joins the chat, so the chat stays in time order (learner.js)
  const ub = t.heldUser.el; ub.classList.remove('pending'); t.heldUser.wait.remove(); if (t.heldUser.cancel) t.heldUser.cancel.remove(); if (t.pulse) { t.pulse.remove(); t.pulse = null; }
  if (!ub.isConnected) msgBox.appendChild(ub);
  ub.after(t.el); scrollChat();
  // from: the answer it was asked inside (for the way back); after a sibling, that is still the answer it was asked in
  t.from = t.steerOf ? t.steerOf.from || null : t.askedIn && forks.some(f => f.turn === t.askedIn) ? t.askedIn : liveTurn; liveTurn = t; t.run.gen = gen;
  if (!t.streamDone) { abortCtl = t.abort; activeStreams++; t.counted = true; streaming = true; }
  const items = t.held; t.held = null;
  if (t.intro) items.unshift({ say: t.intro, turn: t, run: t.run, voice: Voice.enabled() ? t.introVoice || Voice.prepare(t.intro) : null });
  dlog('takes over:', lab(t), items.length, 'lines', '· asked in', lab(t.askedIn), '· stack:', forkStack());
  Voice.unlock();
  items.forEach(enqueue);
  saveSoon(); updateSendBtn(); kickHeads();
}
// A steer takes over (at the end of a sentence): the answer it steers ends here. What it had still to say and draw is
// dropped and its stream stopped; it keeps what it said (marked interrupted, for the model); the steer takes its place
// in the order, along with the questions asked inside it, and a later steer of it now steers this one.
function cutForSteer(t) {
  const s = t.steerOf;
  // the plan marks right after the sentence just said (before its next line) belong to what was taught: they count
  for (const it of queue.filter(x => x.turn === s)) { if (it.say != null) break; if (it.todo) todoProgress(it.todo); }
  const left = queue.filter(it => it.turn === s && !it.todo).length, cut = left > 0 || !s.streamDone;
  if (currentItem && currentItem.cmd && currentItem.turn === s) currentItem.keep = true;   // the drawing being made stays in the steps
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].turn === s) queue.splice(i, 1);
  if (s.abort && !s.streamDone) s.abort.abort();
  if (abortCtl === s.abort) abortCtl = null;
  const fi = forks.findIndex(f => f.turn === s);   // it was set aside (a reload, a side question): it is not gone back to
  if (fi >= 0) { forks.splice(fi, 1); parked = forks[forks.length - 1] || null; s.parkedQ = null; renderResumeBar(); }
  // an answer that had already said everything is not marked cut short: the steer just comes after it
  if (cut || fi >= 0) { s.steered = true; s.msg.interrupted = true; s.msg.text = s.text.trim(); }
  t.parentTurn = s.parentTurn || null; reparentQuestions(s, t);
  for (const x of pendingHeld) if (x !== t && x.steerOf === s) x.steerOf = t;
  dlog('steer takes over:', lab(t), '· steered', lab(s), cut ? `· dropped ${left} lines${s.streamDone ? '' : ' (stream stopped)'}` : '(it had finished)');
  gen++; Voice.stop(); narrationDone = Promise.resolve(); finishTyping(); hideIcon(pen); hideIcon(eraser);
  setPaused(false); renderTreeSoon();
}
// the learner cancels a question still waiting to come in (a side question, a double-click, a popup's "draw it"):
// its request is stopped and the answer never plays; a tab opened just for it, still empty, goes too
const askPlaceholder = () => 'Ask about…';
// ✕ Cancel under a question still waiting to come in (sendQ, and restoreInflight after a reload)
function cancelButton(t, ub) {
  const cx = document.createElement('button'); cx.type = 'button'; cx.className = 'cancelAsk'; cx.textContent = '✕ Cancel';
  cx.title = 'Cancel this question: its answer is stopped and never plays'; cx.onclick = e => { e.stopPropagation(); cancelHeld(t); };
  ub.appendChild(cx); return cx;
}
// a tab removed while the turn still names it: the turn and its messages go back to the board it was opened from
function forgetTab(t, back) {
  t.tab = back;
  for (const [el, m] of [[t.userEl, t.userMsg], [t.el, t.msg], [t.heldUser && t.heldUser.el, t.heldUser && t.heldUser.msg]]) {
    if (!el || !m) continue;
    if (back === TAB_MAIN) { delete m.tab; delete m.tabTitle; } else { m.tab = back; m.tabTitle = tabTitle(back); }
    syncTabTag(el, m);   // its bubble may stay on screen (renderChat reuses it): the tag follows, or goes on the main board
  }
}
function cancelHeld(t) {
  if (!pendingHeld.has(t)) return;
  dlog('user: cancelled', lab(t), t.streamDone ? '(its answer was ready)' : t.ready ? '(its answer was arriving)' : '(before its answer started)');
  t.cancelled = true; dropHeld(t, 'cancelled');
  if (t.abort && !t.streamDone) t.abort.abort();
  saveSoon();
}
function dropHeld(t, why = 'stopped') {
  if (!pendingHeld.has(t)) return;
  dlog('background answer dropped:', lab(t), '·', why); t.dropped = true; if (waitingFor === t) waitingFor = null;
  pendingHeld.delete(t); t.held = null; renderPendingPill(); updateSendBtn(); kickHeads();   // the next in its queue may go now
  if (t.pulse) { t.pulse.remove(); t.pulse = null; }
  dropOwnTab(t);
  if (t.heldUser) { t.heldUser.el.classList.remove('pending'); t.heldUser.wait.textContent = why === 'cancelled' ? '✕ cancelled' : `✕ not opened (${why})`; if (t.heldUser.cancel) t.heldUser.cancel.remove(); }
}
function renderPendingPill() {
  renderTreeSoon();
  const el = $('#pendingPill'); if (!el) return;
  const n = pendingHeld.size, first = (waitingFor && pendingHeld.has(waitingFor)) ? waitingFor : headOf(currentNode()) || [...pendingHeld][0];
  el.hidden = !n;
  if (n && waitingFor === first && !isPaused()) { el.textContent = `⏳ Waiting for the answer to “${clip(first.q.replace(/^what is inside /, ''), 50)}” (it is next)${n > 1 ? ` · then ${n - 1} more` : ''}`; return; }
  if (n && isPaused() && pauseHold()) { const h = pauseHeldFirst(); el.textContent = `⏸ Paused until the answer to “${clip(h.q.replace(/^what is inside /, ''), 50)}” is ready · ▶ carries on with the lesson meanwhile`; return; }
  if (n && isPaused()) { const q = clip(first.q.replace(/^what is inside /, ''), 50); el.textContent = first.waitResume ? `✓ The answer to “${q}” is ready: press ▶ to hear it` : first.ready ? `✓ The answer to “${q}” is ready: it plays next` : `⏳ Answering “${q}”… it plays as soon as it is ready`; return; }
  if (n) el.textContent = `⏳ ${/^what is inside /.test(first.q) ? 'Opening up ' + first.q.replace(/^what is inside /, '') : `Answering “${clip(first.q, 50)}”`}${n > 1 ? ` (+${n - 1})` : ''} … the lesson goes on meanwhile`;
}
// ---- the question tree (top of the chat): main question → side question → side question …, indented ----
// Each question is a node under the answer it was asked inside: a side question (Enter while teaching or paused),
// a double-click, or a question asked while an answer is set aside. A steer replaces the answer it steers, so it sits
// at that answer's level. A plain new question starts a new tree. The rows show where the lesson is right now and
// update as the inner answers finish and the teacher goes back out.
const qtree = [];                 // every node (a turn), in the order asked
let treeOpen = true; try { treeOpen = localStorage.getItem('wbt.treeOpen') !== '0'; } catch {}
function addToTree(t, q, opts, askedIn) {
  const drill = /^what is inside /.test(t.q);
  t.asked = q; t.kind = opts.steer ? 'steer' : drill ? 'drill' : (opts.parallel || opts.side || opts.aside) ? 'side' : 'main';
  const open = x => x && qtree.includes(x) && !x.dropped;
  if (t.kind === 'steer') { t.parent = askedIn ? askedIn.parent || null : null; if (askedIn && !opts.steerOf) askedIn.steered = true; }   // a parallel steer marks it when it takes over
  else if (t.kind === 'side') t.parent = open(askedIn) ? askedIn : parked ? parked.turn : null;
  else if (t.kind === 'drill') t.parent = open(askedIn) ? askedIn : null;   // opening up a drawing of the answer on the board
  else t.parent = parked && open(parked.turn) ? parked.turn : null;          // a set-aside answer is still waiting: under it
  if (t.kind === 'side' && !t.parent) t.kind = 'main';
  if (t.kind === 'main' && t.parent) t.kind = 'side';     // asked while an answer waits to be gone back to
  t.level = t.parent ? (t.parent.level || 0) + 1 : 0;
  t.askedAt = Date.now();
  qtree.push(t);
  dlog('tree:', t.kind, lab(t), 'under', lab(t.parent), '· level', t.level);
  renderTreeSoon();
}
function resetTree() { qtree.length = 0; renderTreeSoon(); }
// what is happening to a question right now
function nodeState(t) {
  if (t.failed) return { k: 'stopped', icon: '✕', text: 'failed' };   // set only by an error, never by a stop or cancel
  if (t.dropped) return { k: 'stopped', icon: '✕', text: t.cancelled ? 'cancelled' : 'not opened' };
  if (pendingHeld.has(t)) return t.ready ? { k: 'ready', icon: '●', text: t.waitResume ? 'ready · press ▶' : 'ready · comes in next' } : { k: 'bg', icon: '⏳', text: 'answering on the side' };
  if (forks.some(f => f.turn === t)) return { k: 'waiting', icon: '⏸', text: t === (parked && parked.turn) ? 'waits · goes back here next' : 'waits' };
  if (t === liveTurn) {
    if (t.steered) return { k: 'steered', icon: '↪', text: 'steered' };
    if (isPaused()) return { k: 'live', icon: '⏸', text: 'paused here' };
    if (liveWorking() || streamingLive()) return { k: 'live', icon: '▶', text: t.thinking ? 'thinking' : 'answering now' };
  }
  if (t.steered) return { k: 'steered', icon: '↪', text: 'steered' };
  if (t.msg && t.msg.interrupted || (t.abort && t.abort.signal.aborted && !t.streamDone)) return { k: 'stopped', icon: '■', text: 'stopped' };
  if (!t.streamDone) return { k: 'bg', icon: '⏳', text: 'answering' };
  return { k: 'done', icon: '✓', text: 'answered' };
}
const rootOf = t => { while (t && t.parent) t = t.parent; return t; };
let treeRaf = 0, treeHtml = '', treeTick = null;
function renderTreeSoon() { if (!treeRaf) treeRaf = requestAnimationFrame(() => { treeRaf = 0; renderTree(); }); }
function renderTree() {
  const el = $('#qtree'); if (!el) return;
  // the tree of where the lesson is now (the live answer, else the newest question)
  const here = liveTurn && qtree.includes(liveTurn) ? liveTurn : qtree[qtree.length - 1];
  const root = rootOf(here);
  if (!root) { el.hidden = true; treeHtml = ''; clearInterval(treeTick); treeTick = null; return; }
  const rows = [], walk = (t, d) => { rows.push([t, d]); qtree.filter(c => c.parent === t).forEach(c => walk(c, d + 1)); };
  walk(root, 0);
  const path = new Set(); for (let x = here; x; x = x.parent) path.add(x);
  const older = qtree.filter(t => !t.parent && t !== root).length;
  const esc = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const label = t => t.kind === 'drill' ? 'Open up ' + t.q.replace(/^what is inside /, '') : t.asked || t.q;
  const states = rows.map(([t]) => nodeState(t));
  const active = states.filter(s => s.k !== 'done' && s.k !== 'stopped' && s.k !== 'steered').length;
  const html = `<button class="qtHead" type="button" aria-expanded="${treeOpen}" title="${treeOpen ? 'Hide' : 'Show'} the questions">` +
    `<span>Questions${rows.length > 1 ? ` · depth ${Math.max(...rows.map(r => r[1]))}` : ''}</span><span class="qtCaret">${treeOpen ? '▾' : '▸'}</span></button>` +
    (treeOpen ? `<ol class="qtList">${rows.map(([t, d], i) => {
      const s = states[i], tag = d === 0 ? 'main' : t.kind === 'drill' ? 'double-click' : t.kind === 'steer' ? 'steer' : 'side ' + d;
      return `<li class="qt ${s.k}${t === here ? ' here' : ''}${path.has(t) ? ' path' : ''}" style="--d:${d}" data-k="${esc(t.key)}" title="${esc(label(t))}\n${esc(s.text)}">` +
        `<span class="qtIcon">${s.icon}</span><span class="qtText"><span class="qtTag">${tag}</span>${esc(clip(label(t), 70))}</span>` +
        `<span class="qtState">${t === here && s.k === 'live' ? 'you are here · ' : ''}${esc(s.text)}</span></li>`;
    }).join('')}</ol>${older ? `<div class="qtOlder">${older} earlier question${older > 1 ? 's' : ''} in this chat</div>` : ''}` : '');
  el.hidden = false;
  el.classList.toggle('busy', active > 0);
  if (html !== treeHtml) {   // the rebuild replaces the header button: a keyboard user keeps focus on it
    const kept = document.activeElement && document.activeElement.closest('.qtHead') && el.contains(document.activeElement);
    el.innerHTML = html; treeHtml = html;
    if (kept) el.querySelector('.qtHead').focus({ preventScroll: true });
  }
  // states also change without an event (thinking → answering, a stream ending): look again while something is open
  if (active && !treeTick) treeTick = setInterval(renderTreeSoon, 600);
  if (!active && treeTick) { clearInterval(treeTick); treeTick = null; }
}
// a held Enter on the header does not open and close the list on every repeat (focus stays on it across rebuilds)
$('#qtree').addEventListener('keydown', e => { if (e.repeat && e.key === 'Enter' && e.target.closest('.qtHead')) e.preventDefault(); });
$('#qtree').addEventListener('click', e => {
  if (e.target.closest('.qtHead')) { treeOpen = !treeOpen; try { localStorage.setItem('wbt.treeOpen', treeOpen ? '1' : '0'); } catch {} renderTree(); return; }
  const li = e.target.closest('.qt'); if (!li) return;
  const t = qtree.find(x => x.key === li.dataset.k);
  const b = t && (t.el && t.el.isConnected ? t.el : t.heldUser && t.heldUser.el.isConnected ? t.heldUser.el : null);
  if (b) { b.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); }
});

let bannerTimer = null;
function showBackBanner(topic, at, closed = []) {
  const el = $('#backBanner'); if (!el || scrub) return;
  el.innerHTML = ''; const a = document.createElement('b'); a.textContent = `↩ Back to ${topic.replace(/^“(.*)”$/, '$1')}`; el.appendChild(a);
  if (closed.length) { const c = document.createElement('span'); c.textContent = `done: ${closed.join(' ← ')}`; el.appendChild(c); }
  if (at) { const s = document.createElement('span'); s.textContent = `continuing from “${at.length > 70 ? at.slice(0, 70) + '…' : at}”`; el.appendChild(s); }
  el.hidden = false; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { el.hidden = true; }, 5000);
}
// ✕ on the bar drops the answer it names (the one we would go back to next); Stop / a new lesson drop them all
function dropParked(all = false) {
  while (parked) {
    const p = popFork();
    reparentQuestions(p.turn, p.turn.parentTurn);   // questions asked inside it now wait in the answer it was asked in
    for (const x of pendingHeld) if (x.steerOf === p.turn) { x.steerOf = null; x.steersMain = false; }   // a steer of it has nothing left to cut
    if (p.abort && !p.turn.streamDone) p.abort.abort();
    p.turn.parkedQ = null; p.turn.msg.interrupted = true;
    if (!all) break;
  }
  if (!parked) tabAway = false;
  updateSendBtn();
}
function renderResumeBar() {
  const bar = $('#resumeBar'); if (!bar) return;
  const show = !!parked && !streamingLive() && !queueRunning && forkLeft(parked);
  bar.hidden = !show;
  if (show && waitingFor && pendingHeld.has(waitingFor)) { $('#resumeText').textContent = `⏳ Waiting for “${clip(waitingFor.q.replace(/^what is inside /, ''), 40)}” first · ▶ Continue goes back now to “${parked.say || 'the previous answer'}”`; return; }
  // not paused (a side answer plays, or looks like it is about to): the set-aside answer waits, it is not "paused"
  if (show) {
    const how = autoBack ? '↩ Going back to' : isPaused() || scrub || tabAway ? '⏸ Paused at' : '⏳ Set aside at';
    $('#resumeText').textContent = `${how}: “${parked.say || 'the previous answer'}”${forks.length > 1 ? ` (+${forks.length - 1} more)` : ''}`;
  }
}
// Once the side answer is done (and nothing is paused or being looked back at), go back to where it forked.
let autoBack = null, sendsPending = 0, waitingFor = null;   // waitingFor: the question the teacher waits on this tab for
function scheduleAutoBack() {
  // nothing playing and an answer set aside: a background answer that is ready goes first (one at a time, in the
  // order they became ready); otherwise go back. Answers still being written do not hold the lesson up: it goes back
  // and they come in at a sentence boundary once they are ready.
  // (order.js decides: the front question of this tab if ready, else this tab's current topic, else wait here; up a
  // level only when the tab has nothing left)
  const idle = () => !scrub && !(tabAway && parked) && !isPaused() && !sendsPending && !liveWorking();
  let step = idle() ? nextStep() : null;
  if (step && step.resume && pauseHold()) step = { wait: pauseHeldFirst() };   // asked while paused: answered before going back
  if (!step || step.wait) { if (autoBack) { clearTimeout(autoBack); autoBack = null; } if (step && step.wait && waitingFor !== step.wait) { waitingFor = step.wait; dlog('waits on', tabTitle(tabOfTurnSafe(currentNode())) || 'Main', 'for', lab(step.wait)); renderPendingPill(); renderResumeBar(); } return; }
  if (waitingFor) { waitingFor = null; renderPendingPill(); }
  if (autoBack) return;
  autoBack = setTimeout(() => {
    autoBack = null;
    if (!idle()) { renderResumeBar(); return; }
    const s = nextStep(); if (!s) return;
    if (s.resume && pauseHold()) { scheduleAutoBack(); return; }
    if (s.release) { s.release.releasing = false; releaseHeld(s.release, true); }
    // a side question or a new tab is answered: back to the topic it branched from, playing, whether that was
    // paused by the learner or playing when the question came in
    else if (s.resume) { dlog('side answer done: back to', lab(parked.turn), parked.wasPaused ? '(was paused: plays on now)' : ''); continueParked(); }
    else scheduleAutoBack();
  }, 900);
}
// The board is the default focus: the keys (Space or S ▶/⏸, ←/→ or A/D steps, F full screen, N new session, R rename, T fit, Delete) go to it. The chat box gets the
// focus only when the learner clicks into it. Clicking the board (a drawing or empty space) keeps the focus on the board;
// buttons, sliders and fields keep their own focus.
$('#boardWrap').tabIndex = -1;
const focusBoard = () => $('#boardWrap').focus({ preventScroll: true });
$('#boardWrap').addEventListener('click', e => {
  if (e.target.closest('button,input,select,textarea,a,label,.askPop,#ctxMenu')) return;
  focusBoard();
});
// While the teacher is teaching: Enter (or Send) asks on the side (a fork: answered in parallel, the lesson goes on and
// comes back after it); ⌘/Ctrl+Enter (or ↪ Steer) steers the lesson (it stops after its sentence and takes the message in).
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const STEER_KEY = IS_MAC ? '⌘↵' : 'Ctrl+↵';
let submitMode = 'fork';
input.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault(); submitMode = (e.metaKey || e.ctrlKey) ? 'steer' : 'fork'; $('#composer').requestSubmit();
});
$('#steerBtn').onclick = () => { submitMode = 'steer'; $('#composer').requestSubmit(); };
function fitInput() {
  input.style.height = '40px';
  // an empty box is one line high, the same as the buttons beside it: the browser measures a wrapped placeholder as content
  if (!input.value) { input.style.overflowY = 'hidden'; return; }
  const need = input.scrollHeight + (input.offsetHeight - input.clientHeight);   // content + borders
  const h = need > 41 ? Math.min(need, 140) : 40;
  input.style.height = h + 'px'; input.style.overflowY = need > 140 ? 'auto' : 'hidden';
}
input.addEventListener('input', fitInput);
$('#composer').addEventListener('submit', e => {
  e.preventDefault();
  let q = input.value.trim();
  if (!q && pastedImages.length) q = pastedImages.length > 1 ? 'Teach me what these images show.' : 'Teach me what this image shows.';
  if (!q && [...inkSinceAsk].some(id => objs.has(id))) q = 'Check my drawing.';
  if (!q) return;
  input.value = ''; fitInput();
  const mode = submitMode; submitMode = 'fork';
  const images = takeImages();
  const extra = images.length ? { images } : {};
  ask(q, mode, extra);
  // once a message is sent the keys go to the board, so Space right after plays/pauses instead of typing a space
  input.blur(); focusBoard();
});
// one place that decides how a question goes in: while paused it is a side question (answered now, then back);
// while teaching it forks in the background (default) or steers (⌘/Ctrl+Enter); otherwise it is a new question
// Paused works the same as teaching: Enter forks in the background (the lesson stays paused; ▶ carries on with
// the current topic and the answer takes over once it is ready), ⌘/Ctrl+Enter resumes and steers.
// Where a message goes, given what the teacher is doing (used by ask() and by the popup hand-off to say what happens):
//   how 'side'  answered in its own request while the lesson goes on; comes in at the next sentence (at once when paused)
//   how 'steer' the teacher stops after its sentence and answers with the message taken in
//   how 'park'  paused with nothing live to go back to: asked as a normal answer
//   how 'new'   a normal answer (it replaces whatever is running)
// back: looking back at an earlier step while an answer is set aside: first back to the live board and that answer
function askRoute(mode = 'fork') {
  const paused = isPaused() && !scrub;
  const teaching = !scrub && (streamingLive() || queueRunning);
  const state = paused ? 'paused' : teaching ? 'teaching' : scrub ? 'looking back' : 'idle';
  if (scrub && parked && forkLeft(parked) && !streamingLive())
    return { how: mode === 'steer' ? 'steer' : 'side', back: true, waitsForPlay: mode !== 'steer' && (!!parked.wasPaused || isPaused()), state };
  if ((teaching || paused) && mode === 'steer') return { how: 'steer', state };
  if ((teaching || paused) && liveTurn) return { how: 'side', waitsForPlay: paused, state };
  if (paused) return { how: 'park', state };
  return { how: 'new', state };
}
function ask(q, mode = 'fork', extra = {}) {
  planSkip = false; stBackNoteOff();   // a new lesson question: its answer is not a "back to the lesson"
  if (lesson) { lesson.planHalted = false; lesson.planAuto = null; }   // asking anything lifts a ■ stop; the plan's own question (if any) was answered over
  // asking means done drawing (the sketch goes with the question, as with ✓): the pen is put down, so the answer is not
  // left waiting for it (a waiting answer holds off while the pen is on)
  if (penMode) { dlog('user: asks with the pen on → pen down'); setPen(false); }
  // where the lesson was, and the questions asked before this one: taken now (before a look-back is left below), as
  // the lesson and the chat go on while it waits for its answer
  const at = momentOf(scrub ? scrub.i : undefined), earlier = chat.filter(m => m.role === 'user' && m.text).map(m => m.text);
  extra = { ...extra, moment: momentNote(at), at, earlier };
  if (UNCLEAR.test(q)) noteSignal('unclear', at ? at.said[at.said.length - 1] : '', q);
  const r = askRoute(mode);
  dlog('user: asks', JSON.stringify(clip(q, 60)), '· key:', mode, '· state:', r.state, '· route:', r.how + (r.back ? ' (back to live)' : ''), '· live:', lab(liveTurn));
  // looking back: go back to the live board and pick the set-aside answer up where it was (still paused if it was
  // paused before looking back, or the look-back itself was paused), then treat the message as if it was typed there
  if (r.back) {
    const stayPaused = !!parked.wasPaused || (mode !== 'steer' && isPaused());
    dlog('user: asked while looking back: back to the live board,', stayPaused ? 'paused in' : 'carrying on with', lab(parked.turn));
    exitScrub(true); if (stayPaused) setPaused(true); continueParked();   // paused first: nothing of it plays meanwhile
  }
  const side = { parallel: true, aside: true, topic: q };   // the answer opens by saying in its own words what was asked (teacher.js)
  if (r.how === 'steer') { if (isPaused()) setPaused(false); return send(q, { ...extra, steer: true }); }
  if (r.how === 'side') return send(q, { ...extra, ...side });
  if (r.how === 'park') return send(q, { ...extra, side: true });
  return send(q, extra);
}
$('#clearChatBtn').onclick = () => { if (!chat.length) return; planCancel(); stopAll(true, 'clear chat'); chat = []; if (lesson) delete lesson.compact; renderChat(); resetTree(); saveSoon(); };
$('#selAsk').onclick = () => input.focus();
$('#selErase').onclick = () => { if (!scrub) learnerErase([...selection]); };
function learnerErase(ids) { ids = ids.filter(id => objs.has(id) && !objs.get(id).erasing); if (!ids.length) return; recordEdit({ cmd: 'erase', ids: ids.slice() }); eraseIds(ids, { gen }, true, () => performance.now()); }
$('#selClear').onclick = () => setSelection([]);

// typewriter (~60 chars/s) — never blocks the pen
function typeInto(turn, text, cps) {
  const add = (turn.text ? '\n' : '') + text;
  turn.text += add;
  turn.pendingType = (turn.pendingType || '') + add;
  // with narration the sentence is typed while it is said, ending when the voice does: the time left (not paused) is
  // what the text still to type must fit in, so a late timer (a busy board) or text left from the sentence before
  // speeds the typing up instead of leaving the chat behind the voice
  turn.typeLeft = text.length / (cps ? clamp(cps, 8, 120) : 60);
  if (turn.typing || !turn.el) return;         // no bubble (an answer carried over a reload that was never continued)
  turn.typing = true; typers.add(turn); updateSendBtn();
  const body = turn.el.querySelector('.body');
  if (turn.thinking) { body.textContent = ''; body.classList.remove('thinking'); turn.thinking = false; renderTeaching(); }
  let acc = 0, last = clock();   // lesson time: the typing keeps up with the lesson speed
  const tick = () => {
    if (!turn.pendingType) { turn.typing = false; typers.delete(turn); updateSendBtn(); return; }
    const now = clock(), dt = (now - last) / 1000; last = now;
    if (isPaused()) { turn.timer = setTimeout(tick, 100); return; }
    turn.typeLeft -= dt;
    acc += turn.typeLeft > 0 ? turn.pendingType.length * Math.min(1, dt / (turn.typeLeft + dt)) : turn.pendingType.length;
    const n = Math.floor(acc); acc -= n;
    body.textContent += turn.pendingType.slice(0, n); turn.pendingType = turn.pendingType.slice(n);
    scrollChat(); turn.timer = setTimeout(tick, 33);
  };
  tick();
}
function finishTyping() {
  for (const t of typers) { clearTimeout(t.timer); const body = t.el.querySelector('.body'); body.textContent += t.pendingType || ''; t.pendingType = ''; t.typing = false; }
  typers.clear(); updateSendBtn();
}

function stopAll(dropPark = true, why = '', keepHeld = false) {
  stBackNoteOff();
  if (queue.length || streaming || forks.length || pendingHeld.size) dlog('stopAll' + (why ? ` (${why})` : ''), queue.length, 'queued, streaming=' + streaming, dropPark && forks.length ? `· drops stack: ${forkStack()}` : '', pendingHeld.size ? `· drops ${pendingHeld.size} background` : '', why ? '' : (new Error().stack || '').split('\n').slice(1, 4).map(l => l.trim().replace(/^at /, '')).join(' < '));
  gen++;
  queue.length = 0;
  if (stv.reading && stv.reading.paused()) stInterrupt(false);   // ■ or a new question while the Super Teacher's reading is paused: it ends, or its gate would hold the next lesson
  Voice.stop(); narrationDone = Promise.resolve();
  if (scrub) scrub.playing = false;
  if (abortCtl) { abortCtl.abort(); abortCtl = null; }
  if (dropPark) dropParked(true);
  if (!keepHeld) { switchReq = null; [...pendingHeld].reverse().forEach(t => { if (t.abort) t.abort.abort(); dropHeld(t); }); waitingFor = null; }   // newest first: a nested side tab goes before its parent
  // unpaused only after the side answers are dropped: un-pausing wakes the ones waiting for ▶, and one would take over
  // (and play, even in a new session after a reload) before it could be dropped
  if (isPaused()) setPaused(false);
  finishTyping();
  hideIcon(pen); hideIcon(eraser);
  updateSendBtn();
}
