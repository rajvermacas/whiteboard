/* Boardy — the lesson in progress survives a reload. Saved on the server next to the session
 * (sessions/<id>.inflight.json, via /api/sessions/<id>/inflight), like a checkpoint: what the teacher was about to say
 * and draw (lines that already arrived but had not played), side answers waiting, answers set aside, the paused state
 * and the open Ask whiteboard popups. Which tab was open and each tab's camera are already in the session itself.
 * After a reload the lesson comes back paused (browsers only play sound after a click): ▶ / Continue carries on, the
 * saved lines play exactly as they would have, and only answers that were still arriving ask the model for the rest. */
'use strict';
const INFLIGHT_LINES = 400;      // lines of an answer kept so a cut-off answer can be continued
let inflightLast = '', inflightReady = false, inflightSent = 0;
const inflightUrl = id => '/api/sessions/' + encodeURIComponent(id) + '/inflight';

// ---- what is saved ----
const itemOut = it => it.say != null ? { say: it.say, repeat: it.repeat || undefined } : it.cmd ? { cmd: it.cmd } : it.todo ? { todo: it.todo } : null;
// the answer's latest lines, whole lines only, at most `max` characters
function lastLines(lines, max) {
  const out = []; let n = 0;
  for (let i = (lines || []).length - 1; i >= 0; i--) { const l = String(lines[i]); if (l.length > 4000) continue; if (n + l.length > max) break; out.unshift(l); n += l.length + 1; }
  return out;
}
// the beat still being collected (a say line and the commands that came with it) is not in any queue yet, but its lines
// are already in `got`, so a continuation would not ask for them again: it is saved here and replayed ahead of the rest.
// Only when every line of it is also in the saved `got` tail (that is trimmed): otherwise the continuation would repeat them
const beatOut = (t, got) => {
  const b = t.beat, at = b && t.got ? t.got.lastIndexOf(b.sayLine) : -1;
  return at >= 0 && t.got.length - at <= got.length && got.slice(got.length - (t.got.length - at)).join('\n') === t.got.slice(at).join('\n') ? [b.say, ...b.cmds].map(itemOut).filter(Boolean) : [];
};
function turnOut(t) {
  const done = t.streamDone || t.answered, got = done ? [] : lastLines(t.got, 12000);
  return { beat: done ? [] : beatOut(t, got), key: t.key, q: t.q, ask: clip(t.ask || t.q, 2000), moment: t.moment || '', tab: t.tab || TAB_MAIN, intro: t.intro || null, aside: !!t.aside, goAhead: !!t.goAhead || undefined, goAheadList: t.goAheadList || undefined, askedCh: t.askedCh || undefined, planStarter: !!t.planStarter || undefined, light: !!t.light, steersMain: !!t.steersMain, goalAsk: t.goalAsk || null, goalSteers: t.goalSteers || null, todoList: t.todoList === undefined ? undefined : t.todoList, planParts: !!t.planParts, planNow: t.planNow || null, saidLines: t.saidLines || 0, stats: t.stats || null, returns: !!t.returns, back: t.back || null, streamDone: !!(t.streamDone || t.answered), stream: done || !t.stream ? null : { id: t.stream.id, put: t.stream.put, taken: t.stream.taken || '' },
    // what this answer had already said and marked, and the drawings it could not draw: carried so that a replay skips
    // its lines, its plan is marked the same after the reload, and the H-3 repair still runs for it
    todoMarks: t.todoMarks || null, rejected: t.rejected && t.rejected.length ? t.rejected : null, saidKeys: t.saidKeys && t.saidKeys.size ? [...t.saidKeys] : null, lastSay: t.lastSay || '', followUp: !!t.followUp, saidByAnswer: t.saidByAnswer != null ? t.saidByAnswer : null, failed: t.failed || undefined,
    // the answer's own text and counts, the go-on and how it was asked: a reload then judges and repairs it as the live
    // page would have (its limits, its short/complete test, the repair's "your answer"). The text is a shorter tail than
    // the repair's 12k on purpose: with got and text it must keep the closing checkpoint under the browser's beacon quota
    answer: String(t.answer || '').slice(-6000), cmds: t.cmds || 0, writes: t.writes || 0, extraCmds: t.extraCmds || 0, extraWrites: t.extraWrites || 0, goOn: !!t.goOn, steerAsk: !!t.steerAsk,
    parent: t.parentTurn ? t.parentTurn.key : null, steer: t.steerOf ? t.steerOf.key : null, kind: t.kind || null, tparent: t.parent ? t.parent.key : null, seq: t.seq || 0, askedTab: !!t.askedTab, ownTab: !!t.ownTab, played: !!(t.played || (t.drew && t.drew.size)), got, text: String(t.text || '').slice(-6000), drew: [...(t.drew || [])].slice(-200), depth: t.depth || null };
}
function inflightSnapshot() {
  if (!lesson || MCP_MODE) return null;
  const out = { session: lesson.session, live: null, forks: [], held: [], pops: [], tree: [] };
  const lt = liveTurn;
  if (lt && lt.key && !forks.some(f => f.turn === lt)) {
    const items = [];
    // the sentence being said (or the drawing being drawn) when the page went away is said / drawn again
    if (lastSay && lastSay.turn === lt && (queueBusy || Voice.speaking() || typers.size)) items.push({ say: lastSay.say, repeat: true });
    if (currentItem && currentItem.turn === lt && currentItem.cmd && queueBusy) items.push(itemOut(currentItem));
    for (const it of queue) if (it.turn === lt) items.push(itemOut(it));
    if (items.length || !lt.streamDone) out.live = { turn: turnOut(lt), items: items.filter(Boolean), say: lastSay && lastSay.turn === lt ? lastSay.say : '' };
  }
  for (const f of forks) if (forkLeft(f)) out.forks.push({ turn: turnOut(f.turn), items: (f.turn.parkedQ || []).map(itemOut).filter(Boolean), why: f.why, wasPaused: !!f.wasPaused, say: f.say || '' });
  for (const t of pendingHeld) if (t.heldUser) out.held.push({ turn: turnOut(t), items: (t.held || []).map(itemOut).filter(Boolean), user: t.heldUser.msg, am: t.msg });
  // the questions above those saved, even when their answers are done: they only show in the tree (nothing to replay)
  const saved = new Set([out.live, ...out.forks, ...out.held].filter(Boolean).map(x => x.turn.key));
  for (const x of [...out.live ? [out.live] : [], ...out.forks, ...out.held]) {
    for (let a = qtree.find(q => q.key === x.turn.tparent); a && !saved.has(a.key); a = a.parent) { saved.add(a.key); out.tree.push({ key: a.key, q: a.q, ask: clip(a.ask || a.q, 2000), kind: a.kind || null, tparent: a.parent ? a.parent.key : null, seq: a.seq || 0, failed: a.failed || undefined }); }
  }
  for (const p of pops) out.pops.push({ tab: p.tab || TAB_MAIN, ids: p.ids, board: p.board || undefined, thread: p.board ? [] : p.thread.map(x => ({ q: x.q, a: x.a })), min: p.min, at: p.at });
  return out.live || out.forks.length || out.held.length || out.pops.length ? out : null;
}
// saved when it changes (checked a few times a second) and once more as the page closes
function inflightSave(closing = false) {
  if (!inflightReady || !lesson || MCP_MODE || (unloading && !closing)) return;   // unloading: only the closing save, taken before anything was cleaned up
  const snap = inflightSnapshot(), body = snap ? JSON.stringify(snap) : '';
  if (!closing && body === inflightLast) return;
  inflightLast = body;
  const at = Math.max(Date.now(), inflightSent + 1); inflightSent = at;   // never goes back, even if the clock does
  const payload = snap ? `{"at":${at},${body.slice(1)}` : JSON.stringify({ at, empty: true });
  if (closing && navigator.sendBeacon && navigator.sendBeacon(inflightUrl(lesson.session), new Blob([payload], { type: 'application/json' }))) return;
  fetch(inflightUrl(lesson.session), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: payload.length < 60000 })
    .catch(() => { inflightLast = null; });   // try again on the next check
}
setInterval(() => inflightSave(), 400);
window.addEventListener('beforeunload', () => inflightSave(true));   // Safari aborts the streams before pagehide (base.js): save while they are still whole
window.addEventListener('pagehide', () => inflightSave(true));
// another session is opened (or a new one starts) in the middle of an answer: what is in progress is saved like at a
// reload, and the answers still arriving go on, held on the server (turn.keepStream: the abort that follows does not
// end them), so coming back carries on at once with what came in meanwhile (restoreInflight)
function inflightLeave() {
  if (!lesson || MCP_MODE) return;
  for (const t of [liveTurn, ...forks.map(f => f.turn), ...pendingHeld]) if (t && !t.streamDone) t.keepStream = true;
  inflightSave(true); inflightLast = '';
}
// the lesson is deleted: nothing of it is in progress any more
function inflightDrop(session) {
  if (!session || MCP_MODE) return;
  const at = Math.max(Date.now(), inflightSent + 1); inflightSent = at; inflightLast = '';
  fetch(inflightUrl(session), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ at, empty: true }), keepalive: true }).catch(() => {});
}

// ---- after a reload ----
function turnIn(s, msg) {
  if (msg && s.text && s.text.trim().length > String(msg.text || '').length) msg.text = s.text.trim();
  return { msg: msg || { role: 'assistant', text: '', drew: [], meta: '', key: s.key }, q: s.q, ask: s.ask || s.q, moment: String(s.moment || ''), tab: tabs.has(s.tab) ? s.tab : TAB_MAIN,
    intro: s.intro || null, aside: !!s.aside, goAhead: !!s.goAhead, goAheadList: s.goAheadList || null, askedCh: Number(s.askedCh) || null, planStarter: !!s.planStarter, light: !!s.light, steersMain: !!s.steersMain, goalAsk: s.goalAsk || null, goalSteers: Array.isArray(s.goalSteers) ? s.goalSteers : null, todoList: s.todoList === undefined ? undefined : s.todoList, planParts: !!s.planParts, planNow: Array.isArray(s.planNow) ? s.planNow : null, saidLines: Number(s.saidLines) || 0, stats: s.stats && typeof s.stats === 'object' ? s.stats : undefined, returns: !!s.returns, back: s.back || null, text: s.text || '', drew: new Set(s.drew || []), el: null, thinking: false, askedTab: !!s.askedTab, ownTab: !!s.ownTab, played: !!s.played,
    key: s.key || 't' + Date.now().toString(36), run: { gen }, streamDone: true, parentKey: s.parent || null, steerKey: s.steer || null, kind: s.kind || null, tparent: s.tparent !== undefined ? s.tparent : s.parent || null, seq: (askSeq = Math.max(askSeq, s.seq || 0), s.seq || 0), got: Array.isArray(s.got) ? s.got.slice() : [], depth: s.depth || null, restored: true, heldStream: s.stream && typeof s.stream.id === 'string' ? s.stream : null, savedBeat: Array.isArray(s.beat) ? s.beat : [],
    todoMarks: s.todoMarks && typeof s.todoMarks === 'object' ? s.todoMarks : null, rejected: Array.isArray(s.rejected) ? s.rejected : null, saidKeys: Array.isArray(s.saidKeys) ? new Set(s.saidKeys) : null, lastSay: typeof s.lastSay === 'string' ? s.lastSay : '', followUp: !!s.followUp, saidByAnswer: typeof s.saidByAnswer === 'number' ? s.saidByAnswer : null,
    answer: typeof s.answer === 'string' ? s.answer : '', cmds: Number(s.cmds) || 0, writes: Number(s.writes) || 0, extraCmds: Number(s.extraCmds) || 0, extraWrites: Number(s.extraWrites) || 0, goOn: !!s.goOn, steerAsk: !!s.steerAsk, failed: !!s.failed };
}
// the saved beat goes after the saved queue: the lines the continuation brings in come after it
const itemsIn = (t, list) => [...(Array.isArray(list) ? list : []), ...(t.savedBeat || [])].map(x => !x ? null
  : x.say != null ? { say: String(x.say), repeat: !!x.repeat, turn: t, run: t.run, voice: Voice.enabled() ? Voice.prepare(String(x.say)) : null }
  : x.cmd && typeof x.cmd === 'object' && x.cmd.cmd ? { cmd: x.cmd, turn: t, run: t.run }
  : x.todo && typeof x.todo === 'object' ? { todo: x.todo, turn: t, run: t.run } : null).filter(Boolean);
// a restored question's place in the tree, as it was (addToTree works it out from what is happening now)
function restoreNode(t, parent) {
  t.asked = t.ask || t.q; t.parent = parent || null; t.level = parent ? (parent.level || 0) + 1 : 0; t.askedAt = Date.now();
  t.kind = t.kind || (/^what is inside /.test(t.q) ? 'drill' : t.parent ? 'side' : 'main');
  if (!t.parent && t.kind === 'side') t.kind = 'main';   // the answer it was asked in is gone: it stands alone
  qtree.push(t); dlog('tree (reloaded):', t.kind, lab(t), 'under', lab(t.parent), '· level', t.level);
}
async function restoreInflight(why = 'reload') {
  try {
    if (!lesson || MCP_MODE) return;
    const r = await fetch(inflightUrl(lesson.session)); if (!r.ok) return;
    const d = await r.json();
    if (!d || d.empty || d.session !== lesson.session) return;
    inflightSent = Math.max(inflightSent, d.at || 0);
    const findMsg = key => key && chat.find(m => m.role === 'assistant' && m.key === key);
    // a side answer saved as waiting that is already in the chat was let in just before the page went (the chat is saved
    // sooner than this checkpoint): it is not brought back. If its answer had not finished coming (no time and tokens
    // yet), the rest of it is lost, and the learner is told
    d.held = (d.held || []).filter(h => {
      const m = h && h.turn && findMsg(h.turn.key); if (!m) return true;
      dlog('reload: a side answer saved as waiting is already in the chat, not brought back:', h.turn.key, m.meta ? '(finished)' : '(cut off)');
      if (!m.meta) { const n = { role: 'system', text: 'The rest of an answer that was still coming when the page closed is lost. Ask again to hear the rest.' }; chat.push(n); }
      return false;
    });
    // paused first: nothing restored may start playing before the learner presses ▶
    if (d.live || (d.forks || []).length || (d.held || []).length) { setPaused(true); appPaused = true; }
    const resume = [], nodes = [];   // nodes: every restored question, put in the tree below once each knows its parent
    // answers set aside, oldest first, then the answer that was playing on top: it is the one ▶ carries on with
    const parkIt = (s, why, say, wasPaused) => {
      const t = turnIn(s.turn, findMsg(s.turn.key));
      t.parkedQ = itemsIn(t, s.items); t.savedBeat = null;
      t.streamDone = !!s.turn.streamDone;
      forks.push({ turn: t, why, wasPaused, abort: null, say: say || '' });
      nodes.push(t);
      if (!t.streamDone) resume.push(t);
    };
    for (const f of d.forks || []) parkIt(f, f.why || 'look', f.say, !!f.wasPaused);
    if (d.live) parkIt(d.live, 'reload', d.live.say, true);
    // the top fork is what ▶ plays after a reload
    parked = forks[forks.length - 1] || null;
    if (parked) liveTurn = parked.turn;
    renderChat(true);   // with the words the restored answers had said
    // each restored answer owns its bubble again, so ▶ carries on in it
    for (const f of forks) f.turn.el = bubbleOf(f.turn);
    // side answers that were waiting: they come in at a sentence once the lesson plays again
    for (const h of d.held || []) {
      if (!h.user) continue;
      const t = turnIn(h.turn, h.am);
      t.held = itemsIn(t, h.items); t.savedBeat = null; t.streamDone = !!h.turn.streamDone;
      const ub = bubble(h.user); ub.classList.add('pending');
      const w = document.createElement('span'); w.className = 'wait'; w.textContent = '⏳ Answering on the side… (carried over from before the reload)'; ub.appendChild(w);
      t.heldUser = { msg: h.user, el: ub, wait: w, cancel: cancelButton(t, ub) }; t.el = bubble(t.msg); t.el.remove();
      pendingHeld.add(t);
      nodes.push(t);
      if (!t.streamDone) resume.push(t);
    }
    // the questions' places in the order: each under the answer it was asked in (if that came back too)
    const byKey = new Map([...forks.map(f => f.turn), ...pendingHeld].map(t => [t.key, t]));
    for (const t of byKey.values()) { t.parentTurn = (t.parentKey && byKey.get(t.parentKey)) || null; t.steerOf = (t.steerKey && byKey.get(t.steerKey)) || null; }   // a steer whose answer did not come back is a plain side question
    // the question tree: oldest first, so a parent is in it before the questions asked inside it. Questions above the
    // saved answers, whose own answers were finished, come back as rows only (nothing of them is replayed)
    for (const g of Array.isArray(d.tree) ? d.tree : []) if (g && g.key) nodes.push({ key: g.key, q: String(g.q || ''), ask: String(g.ask || g.q || ''), kind: g.kind, tparent: g.tparent, seq: g.seq || 0, streamDone: true, failed: !!g.failed, drew: new Set(), msg: findMsg(g.key) });
    const inTree = new Map();
    for (const t of nodes.sort((a, b) => (a.seq || 0) - (b.seq || 0))) { restoreNode(t, inTree.get(t.tparent)); inTree.set(t.key, t); }
    for (const t of pendingHeld) if (t.held && t.held.length) requestRelease(t);   // now that each knows its place
    renderPendingPill();
    for (const s of d.pops || []) restorePop(s);
    showTabPops();
    if (forks.length + pendingHeld.size) {
      const note = bubble({ role: 'system', text: why === 'back' ? '⟳ You left this lesson in the middle of an answer; it kept coming in meanwhile. Press ▶ (or Continue) to carry on where the teacher was.' : '⟳ The page was reloaded in the middle of the lesson. Press ▶ (or Continue) to carry on where the teacher was.' });
      note.classList.add('reloadNote');
    }
    dlog('reload: restored', forks.length, 'set-aside answer(s),', pendingHeld.size, 'waiting side answer(s),', (d.pops || []).length, 'popup(s); continuing', resume.length, 'cut-off answer(s)');
    renderResumeBar(); updateSendBtn(); renderTreeSoon();
    resume.forEach(t => continueStream(t));
  } catch (e) { dlog('reload: could not restore the lesson in progress', String(e && e.message || e)); }
  finally { inflightReady = true; }
}
// an answer that was still arriving when the page went away: ask the model for the rest of it
async function continueStream(t) {
  t.streamDone = false;
  const ac = new AbortController(); t.abort = ac;
  const f = forks.find(x => x.turn === t); if (f) f.abort = ac;   // ✕ on the bar, or ■, drops it like any set-aside answer
  if (!t.held) { activeStreams++; t.counted = true; streaming = true; }
  const model = settings.model || (models[0] && models[0].id), eff = currentEffort();
  const opts = { model, effort: eff === 'auto' ? null : eff, run: t.run, turn: t, signal: ac.signal };
  // the conversation the answer was asked in, for the one request that fixes a drawing it could not draw (H-3). The
  // question keeps its framing: a steer stays a steer, an answer that goes back says so
  const history = async () => { await loadHistory(); return withTab(t.tab, () => buildMessages((t.moment || '') + t.ask, [], [], null, !!t.steerAsk, t.aside, [], t.returns)); };
  // the rest of the answer is in: judge it exactly as the live page would have (the same go-on, then the same
  // short/complete test for the plan), and repair its drawings with its whole text, not just a fragment of it
  const finish = async (conv, answer) => {
    if (!ac.signal.aborted && !t.goOn && shortOfPlan(t)) {
      // its lines are already in, so a failed go-on is not "the answer is lost": the plan keeps only what it taught
      try {
        const r2 = await goOnOnce(t, typeof conv === 'function' ? await conv() : conv, opts, answer, ac.signal);
        answer += '\n' + r2.content; t.answer = answer;
      } catch (e) {
        if (e.name === 'AbortError' || ac.signal.aborted) return;
        dlog('reload: the go-on failed', e.code || '', e.message || '');
      }
    }
    if (ac.signal.aborted) return;
    // only when the live page did not already decide: a caption added by the forced drawing reply must not make a
    // still-short answer look complete (the live page set it before asking for the drawing)
    if (t.saidByAnswer == null) t.saidByAnswer = t.saidLines || 0;
    await fixDrawings({ turn: t, answer, messages: conv, opts, signal: ac.signal });   // a function is built only when a repair is due
    // ■ during the repair: the queue was wiped, so the answer's lines are not all played and the plan is not finished
    if (!ac.signal.aborted) planDone(t, t.run);
  };
  if (t.heldStream) {   // the server kept the answer going: read it again, taking in only what had not come in yet
    dlog('back: reading the rest of', lab(t), 'from the server ·', t.heldStream.put, 'items came in before');
    try {
      // the same dedupe the held reply had (a follow-up's repeated line is skipped, and counted so this replay skips
      // it), the same item decisions and the repair's extra allowance (a rejected drawing's fix gets its commands)
      const r = await streamAnswer([], { ...opts, model: null, followUp: !!t.followUp, extraCmds: t.extraCmds || 0, extraWrites: t.extraWrites || 0, replay: { id: t.heldStream.id, skip: t.heldStream.put, taken: t.heldStream.taken || '' } });
      // the replay read the stream to its end, so the server has dropped it: the turn must not name it any more (a save
      // in the window before the repair would bring back an id that only 404s), and the rest comes from here on
      t.stream = null; t.heldStream = null;
      const answer = [t.answer, r.content].filter(Boolean).join('\n'); t.answer = answer;
      await finish(history, answer);
    }
    catch (e) { t.heldStream = null; if (!ac.signal.aborted) { t.failed = !unloading; dlog('back: the rest of', lab(t), 'is lost:', e.code || '', e.message || ''); bubble({ role: 'system', text: `The rest of that answer is lost (${e.message || e.code}). Ask again to hear the end.` }); } }
    finally { t.heldStream = null; await streamEnded(t); }
    return;
  }
  const sofar = lastLines(t.got, 12000).join('\n') || '(nothing yet)';
  dlog('reload: asking for the rest of', lab(t), '·', t.got.length, 'lines arrived before');
  try {
    const messages = await history();
    messages.push({ role: 'assistant', content: sofar },
      { role: 'user', content: '[The page was reloaded while you were answering, so your answer above was cut off there. Continue it from exactly where it stopped, in the same JSON Lines format. Do not repeat any line above and do not start over. If it was already complete, reply with just {"ok":true} (or, when your reply must be {"lines":[…]}, {"lines":[{"ok":true}]}).]' });
    // a continuation is a follow-up: a line the answer already said is not said again (turn.saidKeys came back with it)
    const r = await streamAnswer(messages, { ...opts, continuation: true, followUp: true });
    const answer = [sofar, r.content].filter(Boolean).join('\n'); t.answer = answer;
    await finish(messages, answer);
  }
  catch (e) { if (!ac.signal.aborted) { t.failed = !unloading; dlog('reload: could not get the rest of', lab(t), e.code || '', e.message || ''); } }
  finally { await streamEnded(t); }
}
// the answer is no longer arriving (all of it came, or it was stopped)
async function streamEnded(t) {
  if (unloading) await afterUnload();   // the page is going away: the abort is not the end of this answer (base.js)
  if (t.counted) { activeStreams = Math.max(0, activeStreams - 1); t.counted = false; }
  streaming = activeStreams > 0; t.streamDone = true;
  // continued after a reload: the line under the answer gets the tokens of all its requests, before and after
  if (t.msg && t.stats) { t.msg.meta = String(t.msg.meta || '').replace(/ · [\d.]+k? in\b.*$| · ≈?[\d.]+k? out$/, '') + tokMeta(t.stats); const el = t.el && t.el.querySelector('.meta'); if (el) el.textContent = t.msg.meta; saveSoon(); }
  if (t.held) { if (!t.held.length) dropHeld(t); else requestRelease(t); }
  updateSendBtn(); renderResumeBar();
}
function restorePop(s) {
  if (!s || !tabs.has(s.tab) || !Array.isArray(s.ids)) return;
  const ids = s.board ? [] : withTab(s.tab, () => s.ids.filter(id => objs.has(id)));
  if (!s.board && !ids.length) return;
  withTab(s.tab, () => openAskPop(ids, s.board && Array.isArray(s.at) ? s.at : null));   // synchronous: builds it against its own tab's drawings
  if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.askPop')) document.activeElement.blur();
  const p = pops[pops.length - 1]; if (!p || p.tab !== s.tab) return;
  if (!s.board) for (const x of (Array.isArray(s.thread) ? s.thread : []).slice(-20)) { const item = { q: String(x.q || ''), a: String(x.a || '') }; p.thread.push(item); popItem(p, item); }   // the Super Teacher's thread is the session's (openAskPop shows it)
  if (Array.isArray(s.at) && s.at.length === 2) p.at = [num(s.at[0], p.at[0]), num(s.at[1], p.at[1])];
  placePop(p);
  if (s.min) minimisePop(p);
}
