/* Boardy — the queue, the prompt, sending a question and streaming the answer */
'use strict';
// ======================================================================
// queue: say lines type while the commands after them draw
// ======================================================================
let queueBusy = false;       // a board command is being drawn right now
const BEAT_WAIT_MS = 6000;   // the longest a spoken line waits for its drawing to stream in
const BEAT_GAP_MS = 650;     // a breath after each line, so the learner can look at what was just drawn
// sleep that only counts unpaused time, so a long pause never makes the queue give up and skip ahead
// wait for p, at most ms of playing time (the timer is cleared either way)
function within(p, ms) { const g = psleep(ms); return Promise.race([p, g]).finally(() => g.cancel()); }
function psleep(ms) { let id; const p = new Promise(res => { let left = ms, last = performance.now(); id = setInterval(() => { const now = performance.now(); if (!isPaused()) left -= now - last; last = now; if (left <= 0) { clearInterval(id); res(); } }, 100); }); p.cancel = () => clearInterval(id); return p; }
let currentItem = null, lastSay = null;
// a lesson line past the Super Teacher's gate whose voice is being made ({ gen }): it will sound, so supert.js waits for
// it. Cleared by that line only (not an older one), when its voice settles or the lesson gives up on it; a stop
// (gen bumped) makes it void
let lineStarting = null;
// a spoken line needs a letter or a digit: a stray "}" or "]" (the end of a JSON object the model broke across lines)
// would be shown in the chat and read aloud as a short noise
// the server stops a held answer stream and forgets it (it was read to the end, or is not wanted any more)
const dropStream = id => { fetch('/api/chat/held/' + encodeURIComponent(id), { method: 'DELETE', keepalive: true }).catch(() => {}); };
// streams kept only because the page was leaving (kept(): unloading). If the page stays after all (a bfcache round
// trip, a cancelled navigation), base.js calls this: they are cut, so no held answer outlives the page that wanted it
const unloadKept = new Map();   // stream id → its turn, to take the id out of what the next checkpoint would name
const dropUnloadKept = () => {
  for (const [id, t] of unloadKept) { if (t && t.stream && t.stream.id === id) t.stream = null; dropStream(id); }
  unloadKept.clear();
};
// the newest whole sentence of the model's reasoning, cleaned of markdown, as a short glimpse of what it is weighing
function thoughtGlimpse(text) {
  const done = text.slice(0, Math.max(text.lastIndexOf('. '), text.lastIndexOf('.\n'), text.lastIndexOf('? '), text.lastIndexOf('! ')) + 1);
  const s = done.split(/(?<=[.!?])\s+/).map(x => x.replace(/[*_#`>|]+/g, '').replace(/\s+/g, ' ').trim()).filter(x => x.length > 12 && /[a-z]/i.test(x)).pop();
  return s ? clip(s, 120) : '';
}
const sayable = t => /[\p{L}\p{N}]/u.test(String(t));
function enqueue(item) {
  if (item.say != null && !sayable(item.say)) { dlog('dropped a spoken line with nothing to say', JSON.stringify(item.say)); return; }
  if (item.turn && item.turn.held) { item.turn.held.push(item); requestRelease(item.turn); return; }   // asked in the background: wait to take over
  if (item.turn && item.turn.parkedQ) { item.turn.parkedQ.push(item); return; }   // its answer is set aside: keep for Continue
  queue.push(item);
  if (item.say != null) prefetchAhead();   // a sentence that streams in while another plays is voiced before its turn
  if (!queueRunning) runQueue();
}
// Kokoro makes one line at a time: start voicing the next sentences waiting in the queue so each is ready when the
// one before it ends (only two ahead, so a side question's answer never waits behind a long queue of lines). The line
// about to play stays first (lines already voiced are skipped), so a sentence streaming in never jumps ahead of it.
function prefetchAhead(current = lastSay && (!lastSay.run || lastSay.run.gen === gen) ? lastSay : null, waiting = null) {
  if (!Voice.enabled()) return;
  const next = queue.filter(q => q.say != null && q.voice).slice(0, 2).map(q => q.voice);
  if (waiting && next.length < 2) next.push(waiting);   // a line whose drawing is still streaming in comes after them
  Voice.prefetch(current && current.voice ? [current.voice, ...next] : next);
}
// The learner's ink is theirs: nothing the model sends may erase, move, restyle or redraw it (it may still point at it or sit near it).
// clear wipes only the teacher's drawings (keepInk). Works on the board now loaded in the globals (runQueue switches to the turn's tab
// first; the replay in timeline.js calls it step by step). Returns the command to run, or null to skip it.
const isInk = id => { const o = objs.get(id); return !!o && o.cmd.cmd === 'ink'; };
function guardInk(c) {
  if (c.cmd === 'clear') return { ...c, keepInk: true };   // the camera and the animation stay as for a plain clear
  if (c.cmd === 'erase') {
    const ids = c.ids.filter(id => !isInk(id));
    if (c.area && c.area.length === 4) { const [x, y, w, h] = c.area, a = { x, y, width: w, height: h }; for (const [k, o] of objs) if (!isInk(k) && overlaps(a, bbOf(o), 0)) ids.push(k); }
    return ids.length ? { cmd: 'erase', ids } : null;
  }
  if (['move', 'update'].includes(c.cmd) || (c.id && builders[c.cmd])) return isInk(c.id) ? null : c;   // a drawing reusing an ink id would replace it
  return c;
}
async function runQueue() {
  queueRunning = true; updateSendBtn();
  for (;;) {
  while (queue.length) {
    while (pausedAt != null || stv.gate) { await whilePaused(); await stGateWait(); }   // the Super Teacher reading aloud holds the lesson's next line (supert.js)
    // a background answer is ready: let the current sentence finish, then hand over before the next one starts (a
    // sentence of the answer playing now: one that just took over says a line first, so a second steer never cuts it before it speaks)
    if (switchReq && queue[0] && queue[0].say != null && lastSay && lastSay.turn === liveTurn) { await within(narrationDone, 8000); takeSwitch(); continue; }
    const it = queue.shift(); if (!it) continue;
    if (it.todo) { todoProgress(it.todo); continue; }   // the lesson got here: a task starts or is done
    // the view follows the answer; an answer whose tab was closed is dropped (never drawn on another board), and
    if (it.turn && it.turn.tab && it.turn.tab !== activeTab) {
      if (!tabs.has(it.turn.tab)) { dlog('dropped a line for a tab not on screen (tab closed)'); continue; }
      switchTabNow(it.turn.tab, 'follow');   // between items: nothing is animating
    }
    if (it.say != null) prefetchAhead(it);
    currentItem = it; if (it.turn) it.turn.played = true;
    try {
    if (it.say != null) {
      lastSay = it;
      if (!it.repeat) recordSay(it.turn, it.say);   // a sentence said again after coming back belongs to its step already
      if (EMBED) liveCaption(it.say);
      if (it.voice && Voice.enabled()) {
        // one narrated sentence at a time: wait until the previous one (and the drawing after it) is done
        const w0 = Date.now();
        await within(narrationDone, 45000);
        if (Date.now() - w0 > 44000 && !isPaused()) dlog('narration wait timed out; continuing');
        await stGateWait();   // the Super Teacher started reading while this line waited for the last one (supert.js)
        if (it.run && it.run.gen !== gen) continue;
        const mine = lineStarting = { gen };
        const guard = psleep(100000);
        // the sentence is still being turned into speech (Maya can take seconds): said under the answer after 0.4 s
        const vt = setTimeout(() => { voicePending = true; renderTeaching(); }, 400);
        const vp = Voice.play(it.voice, it.from || 0);
        const settled = () => { if (lineStarting === mine) lineStarting = null; };
        vp.then(settled, settled);
        const r = await Promise.race([vp, guard.then(() => { settled(); dlog('voice.play timed out'); return { duration: 0, done: Promise.resolve() }; })]).finally(() => { clearTimeout(vt); if (voicePending) { voicePending = false; renderTeaching(); } });
        guard.cancel();
        if (it.run && it.run.gen !== gen) continue;
        stBackNote(it);   // the first line after a Super Teacher reading, as it sounds (supert.js)
        dlog('say', r.duration ? r.duration.toFixed(1) + 's' : 'no audio', JSON.stringify(it.say.slice(0, 50)));
        beginPace(r.duration || it.say.length / SPEAK_CPS);
        // the chat text keeps up with the voice: in a slower lesson the voice keeps its natural pace (only the pen slows)
        if (!it.repeat) typeInto(it.turn, it.say, r.duration ? it.say.length / (r.duration * Math.min(1, lessonRate)) : null);
        narrationDone = r.done.then(() => lsleep(BEAT_GAP_MS)); r.done.then(updateSendBtn);
        updateSendBtn();
      } else { stBackNote(it); beginPace(it.say.length / SPEAK_CPS); if (!it.repeat) typeInto(it.turn, it.say, SPEAK_CPS); }
      continue;
    }
    const run = it.run;
    dlog('draw', it.cmd.cmd, it.cmd.id || '', run.gen === gen ? '' : '(stale run)');
    if (it.turn.thinking) { const bd = it.turn.el.querySelector('.body'); bd.classList.remove('thinking'); bd.textContent = ''; it.turn.thinking = false; renderTeaching(); }
    const safe = guardInk(it.cmd);
    if (!safe) { dlog('left the learner\'s ink alone, skipped', it.cmd.cmd, it.cmd.id || (it.cmd.ids || []).join()); continue; }
    it.cmd = safe;
    const before = it.cmd.id;
    queueBusy = true;
    const nextSay = queue.findIndex(x => x.say != null);
    setPaceShare(1 + (nextSay < 0 ? queue.length : nextSay));
    await execCommand(it.cmd, run, true);
    badgesSoon();
    paceShare = null; queueBusy = false;
    if (run.gen === gen || it.keep) recordCmd(it.turn, it.cmd);   // keep: finished instantly when its answer was set aside
    // a refused drawing is named in the history, so the next answer knows it is not on the board and why
    if (it.cmd.failed) it.turn.drew.add('NOT drawn: ' + clip(it.cmd.failed, 160));
    else if (before) it.turn.drew.add(before);
    if (it.cmd.cmd === 'erase') it.cmd.ids.forEach(i => it.turn.drew.add('erased ' + i));
    } catch (err) {
      dlog('skipped a queue item after an error:', String(err && err.stack || err).slice(0, 300), JSON.stringify(it.cmd || { say: it.say }).slice(0, 200));
      hideIcon(pen); hideIcon(eraser); queueBusy = false;
    }
  }
  // let the last sentence finish; more lines may stream in meanwhile, so check again before going idle
  await within(narrationDone, 45000);
  if (switchReq) takeSwitch();
  if (!queue.length) break;
  }
  queueRunning = false; currentItem = null; updateSendBtn(); renderResumeBar(); if (!streamingLive()) stBackNoteOff();
  // every plan goes on by itself once its answer has played to the end (a course's chapter too)
  planSoon();   // the lesson's plan goes on once the learner is free (memory.js); ■ stop halts it
}

// ======================================================================
// depth: the model decides from the meaning of the question how much to teach ({"plan":{"depth":…}}).
// The app never inspects the question's words; it only sizes its limits to the model's own decision.
// ======================================================================
const DEPTH_LIMITS = {
  // minSays: a planned explain/deep answer that stopped with fewer spoken lines is asked once to go on (below)
  quick:   { cmds: 30,  writes: 2, minPics: 0, minSays: 0 },   // a crisp answer is never forced into a big drawing
  explain: { cmds: 90,  writes: 5, minPics: 4, minSays: 10 },
  deep:    { cmds: 240, writes: 12, minPics: 6, minSays: 22 },   // the big picture and every part, in one answer
  course:  { cmds: 300, writes: 14, minPics: 6, minSays: 22 },   // one chapter per answer (the first adds the introduction and the roadmap)
  suggest: { cmds: 0,   writes: 0, minPics: 0, minSays: 0 },   // what to learn next: topic cards in the chat, nothing drawn
  outline: { cmds: 24,  writes: 14, minPics: 0, minSays: 0 },   // the plan first: a numbered list of the topics, nothing taught, waits for the go-ahead
};
const limitsOf = turn => DEPTH_LIMITS[turn.depth] || DEPTH_LIMITS.explain;
// No plan line (the model forgot it, or a short side answer skipped it): judge the "show it" follow-up by what was said
// and drawn, not by a guessed "explain". A side/aside/steer answer (turn.light) or a main answer that already drew
// something, in at most SHORT_SAYS say lines (each is capped at ~26 words, so about two lines of talk), is crisp: never
// forced into a big drawing. A main answer with no picture still gets exactly one drawing request ("teach by drawing").
// The command limits (limitsOf) still fall back to explain on purpose: they are only ceilings, so they are not relaxed.
const SHORT_SAYS = 3;
const shapeOf = turn => turn.depth || ((((turn.light && !turn.steersMain) || turn.pics) && (turn.saidLines || 0) <= SHORT_SAYS) ? 'quick' : 'explain');   // turn.saidLines: counted as lines stream in (turn.text is only typed later)
// A deep or course answer's plan names its parts: they ARE the lesson's to-do list (todo.js), made here, so the panel,
// the Continue chip and the plan going on by itself all follow one plan. Returns the progress op for the part it
// starts with (queued in stream order); the parts it teaches are marked done once all its lines have played (send).
function applyPlan(turn, plan, replay) {
  const asked = ['quick', 'explain', 'deep', 'course', 'suggest', 'outline'].includes(plan.depth) ? plan.depth : 'explain';
  // the ✅ chip's answer to a course teaches its chapter as a course, whatever depth it names (sendQ preset it)
  const chipCourse = !!(turn.goAheadList && lesson.todo && lesson.todo.id === turn.goAheadList && lesson.todo.course && asked !== 'outline');
  // the plan's own question for a course chapter (sendQ: turn.askedCh) teaches that chapter as a course, whatever its plan line says
  const chCourse = !!(turn.askedCh && lesson.todo && lesson.todo.course && asked !== 'outline');
  const depth = chipCourse || chCourse ? 'course' : asked;
  turn.depth = depth;
  dlog('plan:', depth, '·', str(plan.why, 120), '·', str(plan.pictures, 160), plan.go === true ? '· starts the waiting plan' : '');
  if (depth === 'outline') return planOutline(turn, plan, replay);
  const t = lesson.todo, waiting = !!(t && t.awaitGo);
  // "1. Introduction" / "Chapter 2: Tables": the number is the list's own, not part of the name
  const named = (Array.isArray(plan.parts) ? plan.parts : []).map(x => clip(String(x).replace(/^\s*(?:(?:chapter|part)\s*)?\d+\s*[.:)\-–]\s*/i, ''), 60)).filter(Boolean);
  // the go-ahead for a plan shown first (planOutline): the ✅ chip released it when it was asked (sendQ; turn.goAheadList
  // is that list), or this answer's own "go": true. It may come as a steer or a side answer (asked while the outline
  // still played), never from a drill on its own tab. Either way the answer teaches that list, as it is
  const big = depth === 'deep' || depth === 'course';
  const chip = !!(turn.goAheadList && t && t.id === turn.goAheadList);
  const said = waiting && !turn.ownTab && plan.go === true;
  const starts = big && (said || chip);
  if (said && !big && !replay && (t.asCourse || t.course)) { const i = t.items.findIndex(x => x.s === 'todo' || x.s === 'doing'); turn.depth = 'course'; turn.planNow = [i + 1]; }   // a typed go-ahead to a course teaches its first open chapter, as a course
  if (said && !big && !replay) { turn.planParts = true; turn.planStarter = true; planGoAhead(t, ` with a ${depth} answer: the plan goes on by itself from its first task`); return null; }   // planParts: its own "new" list does not replace the plan
  if (!big) return null;
  if (waiting && !starts) { dlog('plan: a', depth, 'answer while the plan shown first waits: taught, the plan keeps waiting'); return null; }
  const course = depth === 'course' || (starts && !!(t.asCourse || t.course));   // a course's outline stays a course
  if (course) turn.depth = 'course';
  const parts = (starts && named.length < 2 ? t.items.filter(x => x.s !== 'dropped').map(x => x.task) : named).slice(0, course ? 12 : 8);
  if (parts.length < 2) return null;
  if (replay && turn.planNow) { if (starts && t.awaitGo) { turn.planStarter = true; planGoAhead(t, '(after a reload)'); } return null; }   // after a reload: the parts it teaches were saved with it (re-deriving could pick the next ones)
  let now = (Array.isArray(plan.now) ? plan.now : [plan.now]).map(n => Math.round(num(n, 0, 0, 12))).filter(n => n >= 1 && !(starts && t.items[n - 1] && t.items[n - 1].s === 'dropped'));   // the go-ahead teaches the approved plan: never a task dropped while it waited (the teacher saw it listed)
  const inCourse = !!(t && t.course && todoNext());
  if (inCourse && !course) return null;   // a course with chapters left keeps them: a deep answer inside it (a side question, a steer, a follow-up) is taught but not planned
  if (!starts && !todoPlans(turn)) return null;   // a side answer or a drill never plans the lesson (todo.js)
  // the same parts as the plan that made the list (compared with those, not with tasks the teacher reworded or added since)
  const same = !!(t && t.parts) && t.parts.length === parts.length && t.parts.every((x, i) => x.toLowerCase() === parts[i].toLowerCase());
  // going on keeps the list, however this answer words its parts: a course's later chapter, or the plan's own
  // continuation (a list the teacher wrote itself has no parts to compare, and finished tasks must stay finished)
  const goOn = same || starts || (inCourse && course && now.length > 0 && Math.min(...now) > 1) || (!!t && turn.planAsk && todoNext() != null);
  if (starts) turn.planStarter = true;
  if (starts && !replay && t.awaitGo) planGoAhead(t, `: teaching the plan shown first${plan.go === true ? '' : ' (the go-ahead message; the answer did not say "go")'}`);
  turn.planParts = true;   // its list comes from here: a {"todo":{"new":…}} line of its own does not replace it (todo.js)
  if (!goOn && !replay) todoPlan(turn, { new: true, parts: true, goal: clip(turn.ask || turn.q || parts[0], 140), add: parts });   // the goal: what the learner asked for
  const list = lesson.todo;
  if (!list || (!goOn && list.by !== turn.key)) return null;   // it could not start its own list (a side answer, or its list was replaced): its parts are not this list's
  if (!goOn && !replay) { list.course = course || undefined; list.parts = parts; }
  else if (course) list.course = true;   // a course going on with the parts of a deep lesson: it is a course from now on
  now = now.filter(n => n <= list.items.length);
  const first = todoNext();
  if (course) now = [now.length ? Math.min(...now) : first ? first.n : 1];   // a course answer teaches one chapter
  else if (!now.length) now = goOn && !starts ? (first ? [first.n] : []) : list.items.map((x, i) => x.s === 'dropped' ? 0 : i + 1).filter(Boolean);   // a new deep answer (and the go-ahead for a plan shown first) teaches every part
  if (chCourse) now = [turn.askedCh];   // the chapter it was asked for, not a number the plan line counted its own way
  turn.planNow = now;
  if (!now.length || replay) return null;
  const pr = todoPlan(turn, { doing: Math.min(...now) }); turn.todoMarks = null;   // turn.todoMarks: only the marks the teacher wrote itself (planDone, "go on")
  return pr;
}

// "First tell me your plan": an outline answer lists the topics it would teach and teaches none. Its parts become the
// lesson's to-do list at once, waiting for the learner's go-ahead (list.awaitGo): until then the plan does not go on by
// itself and the Continue chip offers "Go ahead". The answer that starts it plans deep or course with "go": true.
// A revised outline (the learner changed it) replaces the list and waits again.
// the ✅ chip's question while a plan shown first waits: the app's own, certain go-ahead. A typed reply is judged by the
// teacher, who answers it with "go": true when it is one (todo.js todoPrompt)
const GO_AHEAD_Q = 'Go ahead with the plan.';
const goAheadQ = q => !!(lesson && lesson.todo && lesson.todo.awaitGo) && q === GO_AHEAD_Q;
function planGoAhead(t, how) {
  delete t.awaitGo;
  if (t.asCourse) { t.course = true; delete t.asCourse; }
  dlog('plan: the learner said go ahead' + how); renderTodo(); renderChips(); saveSoon();
}
function planOutline(turn, plan, replay) {
  if (replay || !todoPlans(turn)) return null;
  const parts = (Array.isArray(plan.parts) ? plan.parts : []).map(x => clip(String(x).replace(/^\s*(?:(?:chapter|part)\s*)?\d+\s*[.:)\-–]\s*/i, ''), 60)).filter(Boolean).slice(0, 12);
  if (parts.length < 2) { dlog('plan: outline without topics: nothing to wait for'); return null; }
  todoPlan(turn, { new: true, parts: true, goal: clip(turn.ask || turn.q || parts[0], 140), add: parts });
  const list = lesson.todo;
  if (!list || list.by !== turn.key) return null;
  list.parts = parts; list.awaitGo = true;
  if (plan.course === true || parts.length > 6) list.asCourse = true;   // more topics than a deep lesson has parts (3-6): a course   // a course's chapters: the go-ahead makes it a course (planGoAhead)
  turn.planParts = true;
  dlog('plan: outline of', parts.length, 'topics: waits for the go-ahead');
  renderTodo(); saveSoon();
  return null;
}

// the parts an answer's plan teaches are done once its lines have played: queued after them (a steer that cuts it drops this)
// nothing said, nothing done
function planDone(turn, run) {
  if (!(turn.planNow && turn.planNow.length && lesson && lesson.todo && turn.saidLines > 0)) return;
  // the lines this answer was expected to say (the same "go on" threshold sendQ uses): one that reached it, at once or
  // after the go-on, taught its whole plan and finishes every part as before. Only one still short after the go-on
  // finishes just the parts it marked done itself and the one it was on; a single part (a course chapter) it was still
  // on stays "doing", and the plan's next question asks for that task again by itself (memory.js planGoesOn)
  const want = wantSays(turn);
  const short = (turn.saidByAnswer != null ? turn.saidByAnswer : (turn.saidLines || 0)) < Math.ceil(want * 0.75);
  const m = turn.todoMarks || { done: [], doing: null };
  // the part it was on: its last mark (todo.js clears doing once that part is marked done), else the first it planned.
  // A stray mark for a part this answer never planned must not move it: the Continue chip would offer the wrong task
  const last = Number(m.doing != null ? m.doing : m.done.length ? Math.max(...m.done.map(Number)) : NaN);
  const on = turn.planNow.includes(last) ? last : Math.min(...turn.planNow);
  const done = !short ? turn.planNow
    : turn.planNow.length === 1 ? m.done.filter(k => Number(k) === turn.planNow[0]).map(Number)   // still short: the chapter is done only if the teacher marked it done itself
    : turn.planNow.filter(n => n === on || m.done.some(k => Number(k) === n));
  if (done.length < turn.planNow.length) dlog('plan: this answer taught parts', done.join(',') || 'none', 'of', turn.planNow.join(','), '· the rest stay to teach');
  // a short single part (a course chapter) the teacher did not mark done stays "doing" (todo.js applies "reopen"); one it
  // marked done itself is done: the teacher knows what it taught, and overruling it re-asked the same chapter until the
  // plan stopped with "no progress"
  const pr = todoPlan(turn, short && turn.planNow.length === 1 && !done.length ? { done, doing: on, reopen: true } : { done }); if (pr) enqueue({ todo: pr, turn, run });
}
// the spoken lines a planned answer was expected to say (the "go on" threshold): one still under 3/4 of them is clearly
// short, one a line short of it is a complete answer. sendQ and a reload's continuation both judge with this, so the
// same answer's plan comes out the same whether the page was reloaded or not
const wantSays = turn => turn.light && !turn.steersMain && turn.depth !== 'deep' && turn.depth !== 'course' ? 0 : (DEPTH_LIMITS[turn.depth] || DEPTH_LIMITS.quick).minSays;
const shortOfPlan = turn => (turn.saidLines || 0) < Math.ceil(wantSays(turn) * 0.75);
// An explain or deep answer that stopped well short of its own plan goes on once, from where it stopped: the learner
// should not have to ask follow-ups to get the rest of what the plan promised. One go-on per answer (turn.goOn is saved
// with it), so a reload in the middle of the go-on asks for the rest, never for a second go-on.
async function goOnOnce(turn, messages, opts, content, signal) {
  turn.goOn = true;
  await untilLive(turn, signal);
  dlog(`a ${turn.depth} answer stopped after`, turn.saidLines || 0, 'lines (plan wants', wantSays(turn) + '+, asks again under', Math.ceil(wantSays(turn) * 0.75) + '): asking it to go on ·', String(content || '').length, 'chars · ends', JSON.stringify(String(content || '').trim().slice(-160)));
  const more = messages.concat(
    { role: 'assistant', content: String(content || '').slice(-12000) || '(no answer)' },
    { role: 'user', content: withTab(turn.tab, () => boardNow()) + `You stopped early: your plan was a ${turn.depth} answer and you said only ${turn.saidLines || 0} lines. Go on from exactly where you stopped, with no plan line, no greeting and no recap (never say again a line you already said; your last one was ${JSON.stringify(turn.lastSay || '')}): finish the whole picture first (every building block, how they connect, one example running through end to end) if it is not complete yet, then go into each component in the order of the flow, ${turn.depth === 'deep' ? 'covering every part you planned' : 'until the idea is fully explained'}. Same beat rhythm (one short say line, then the 2-4 commands that draw it), building on what is already on the board. End with the "next" line.${todoMarksNote(turn)}` });
  return streamAnswer(more, { ...opts, followUp: true });
}
const fmtTok = n => n > 999 ? (n / 1000).toFixed(n > 9999 ? 0 : 1) + 'k' : String(n);
// an answer's tokens for the line under it: what went in (and how much of it the provider's cache served), what came out
function tokMeta(st) {
  const bits = [];
  if (st && st.in) bits.push(`${fmtTok(st.in)} in${st.cached != null && !st.noCache ? ` (${Math.round(100 * st.cached / st.in)}% cached)` : ''}`);
  if (st && st.tok) bits.push(`${st.est ? '≈' : ''}${fmtTok(st.tok)} out`);
  return bits.length ? ' · ' + bits.join(' · ') : '';
}
// Steering: a message sent mid-answer (⌘/Ctrl+Enter, ↪ Steer, hold Q). It is sent at once, in parallel, and the answer
// it steers goes on meanwhile; once the steer's own answer arrives, it takes over at the end of the sentence being
// said, and the rest of the steered answer is dropped (chat.js, releaseHeld). Unlike a side question, it never goes back.
async function send(q, opts = {}) {
  // until its stream opens, the teacher must not go back to a set-aside answer
  let open = false; const opened = () => { if (!open) { open = true; sendsPending = Math.max(0, sendsPending - 1); } };
  sendsPending++;
  try { return await sendQ(q, opts, opened); } finally { opened(); updateSendBtn(); }
}
// Reads the links in a question (server side, /api/links) while the thinking line says so, then notes under the
// learner's message what was read. Best effort: on any failure the answer goes ahead (/api/chat reads them itself).
async function readLinksFirst(q, ub, status, signal) {
  const urls = (String(q).match(/\bhttps?:\/\/[^\s<>"'`]+/gi) || []).slice(0, 3);
  if (!urls.length) return;
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  status({ title: 'Reading the link', detail: [...new Set(urls.map(host))].join(', ') });
  try {
    const r = await fetch('/api/links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: q }), signal });
    const j = r.ok ? await r.json() : null;
    if (!j || !j.links || !j.links.length) return;
    dlog('links:', j.links.map(l => `${l.host} ${l.ok ? 'ok via ' + l.source + ', ' + l.chars + ' chars' : 'failed: ' + l.error}`).join(' | '));
    const note = document.createElement('span'); note.className = 'about linknote';
    note.textContent = j.links.map(l => l.note ? l.note : l.ok ? `🔗 read ${l.host}${/search/.test(l.source) && !/page|post|extract/.test(l.source) ? ' (web search only)' : ''}` : `⚠ couldn't read ${l.host}`).join(' · ');
    note.title = j.links.map(l => `${l.url}\n${l.ok ? `${l.title ? l.title + '\n' : ''}via ${l.source}` : l.error}`).join('\n\n');
    ub.appendChild(note); scrollChat();
  } catch (e) { if (signal.aborted) throw e; dlog('links: read failed', String(e)); }
}
// The planner (server, one small call on the learner's own words) decides before the answer: a web search, or the
// research agent instead (asked for, a task to do, a claim to check, the planner unsure, a second opinion when the
// learner asks again about the last answer, or 'facts' mode for one exact current value read at the source), and
// whether the answer goes on a new tab. A new tab is opened here, before anything is drawn. With the agent there is no
// web search: the agent researches. Returns {searched, agent: {model, effort, mode}|null}.
// If the planner fails (after one retry on the server), the question fails with the reason.
async function searchFirst(messages, model, ub, status, signal, own, turn, effort = null) {
  const slim = messages.filter(m => m.role !== 'system').slice(-12).map(m => ({ role: m.role, content: Array.isArray(m.content) ? m.content.filter(p => p && p.type === 'text') : m.content }));
  const post = step => fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify({ model, session: lesson.session, messages: slim, step, own }) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw Object.assign(new Error((j.error && j.error.message) || 'http ' + r.status), { code: (j.error && j.error.code) || 'planner_failed' }); return j; });
  status({ title: 'Deciding how to answer', detail: 'does this need the web, the research agent, or just the teacher?' });
  const t0 = Date.now(), plan = await post('plan');
  const asked = plan.agent && plan.agent.use;
  dlog('web search plan:', `${plan.search ? (plan.exact ? 'exact facts' : 'search') : 'no search'} via ${plan.via || '-'} ${JSON.stringify(plan.queries || [])}${plan.tab ? ` · new tab “${plan.tab}”` : ''}${asked ? ` · agent${plan.agent.repeat ? ' (second opinion: asked again)' : ''} asked for${plan.agent.model ? ' on ' + plan.agent.model : ''}${plan.agent.effort ? ' · ' + plan.agent.effort : ''}` : ''}`, `${Date.now() - t0}ms`);
  if (turn && plan.tab && !turn.goAhead && openAskedTab(turn, clip(plan.tab, 40))) ownBoardNote(messages, turn, 'I asked for a new tab');   // the go-ahead stays on its plan's board
  // asked again about the same thing: the agent gives a second opinion on the teacher's earlier answer
  if (asked && plan.agent.repeat) { const at = turn && turn.askCtx && turn.askCtx.at; noteSignal('again', at ? at.said[at.said.length - 1] : lineNow(), own); }
  if (asked) return { searched: false, agent: { ...agentModelFor(plan.agent, model, effort), mode: plan.agent.repeat ? 'second' : '' } };
  // one exact, current value (a latest version, a count, a price): the agent reads it from the official source (facts
  // mode: web search and fetch only), since search snippets are often out of date for these
  // (at the agent's default level, not the teacher's: one value to read, measured at low)
  if (plan.exact) return { searched: false, agent: { ...agentModelFor({ model: '', effort: AGENT_DEFAULT.effort }, model, effort), mode: 'facts' } };
  try {
    if (!plan || !plan.search || !(plan.queries || []).length) return { searched: false, agent: null };
    status({ title: 'Searching the web', detail: `“${plan.queries[0].slice(0, 60)}”` });
    const r = await post('run');
    if (!r) return { searched: true, agent: null };
    const hits = (r.results || []).flatMap(x => x.hits || []);
    const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
    dlog('web search:', (r.results || []).map(x => `“${x.q}” ${x.engine || ''} ${x.error ? 'failed: ' + x.error : (x.hits || []).length + ' results'}`).join(' | '), `${Date.now() - t0}ms`);
    const note = document.createElement('span'); note.className = 'about linknote';
    note.textContent = hits.length ? `🔎 searched the web: ${[...new Set(hits.map(h => host(h.url)).filter(Boolean))].slice(0, 3).join(', ')}${hits.length > 3 ? ` (${hits.length} results)` : ''}` : '🔎 searched the web: nothing useful found';
    note.title = (r.results || []).map(x => `“${x.q}” (${x.engine || 'search'})\n${(x.hits || []).map(h => `• ${h.title}\n  ${h.url}`).join('\n')}`).join('\n\n');
    ub.appendChild(note); scrollChat();
    return { searched: hits.length > 0, agent: null };
  } catch (e) { if (signal.aborted) throw e; dlog('web search failed', String(e)); return { searched: false, agent: null }; }
}
async function sendQ(q, opts, opened) {
  if (!lesson) newSession();
  const askedIn = liveTurn;                 // the answer this question was asked inside (named on the way back)
  if (!opts.parallel) tabAway = false;     // asked while looking at another tab: afterwards the set-aside answer is gone back to
  if (opts.parallel) { /* the lesson keeps going; see releaseHeld */ }
  else if (opts.side) parkLive('question');
  else if (opts.steer && (streamingLive() || queueRunning) && !scrub && askedIn) {
    opts = { ...opts, parallel: true, steerOf: askedIn };   // asked in the background like a side question; see releaseHeld
    askedIn.msg.text = askedIn.text.trim();   // what it has said so far is what the steer is answered against
  } else if (streamingLive() || queueRunning || replaying || scrub) stopAll(false, 'new question replaces the answer');
  if (scrub && !opts.parallel) exitScrub();   // a double-click while looking back is answered in the background: the step stays
  Voice.unlock();
  $('#modelPop').hidden = true;
  // opts.ids: the drawings a popup hand-off is about (used instead of the selection; a pending sketch is left alone)
  // a double-click or a popup's "draw it" opens the drawing in its own tab (or the tab it already has)
  const into = tabTarget(opts.newTab, opts.ids);
  const own = !!(opts.ids || opts.newTab);
  const selIds = into ? [] : (opts.ids || [...selection]).filter(id => objs.has(id));
  const inkIds = own ? [] : [...inkSinceAsk].filter(id => objs.has(id));
  const tabId = into ? into.tab : activeTab;
  let image = null;
  if (inkIds.length) { try { const reg = inkRegion(inkIds); if (reg) image = await boardImage(reg); } catch (e) { console.warn('sketch image failed', e); } }
  if (!own) { inkSinceAsk.clear(); $('#attach').hidden = true; input.placeholder = askPlaceholder(); }
  const pics = (opts.images || []).map(p => p.url);
  try { await loadHistory(); } catch (e) {
    dlog('learning history failed:', e.message);
    bubble({ role: 'system', text: `⚠ Couldn't load your learning history (${e.message}), so the question was not sent.` });
    if (!input.value.trim()) input.value = q;   // nothing was sent: the question waits in the box
    return;
  }
  // steers of the same answer still waiting: this one comes after them, so it is answered knowing what they asked
  const before = opts.steerOf ? [...pendingHeld].filter(x => x.steerOf === opts.steerOf).map(x => `“${x.ask}”`) : [];
  // a steer changes the road, not the destination: the model is told the question the steered answer set out to
  // answer, the steers that already changed how (or what) it teaches, and what the answer it replaces still meant to say
  // (not when an earlier steer of it is still waiting: that one replaces it first and may have dropped those lines)
  // (a steer sent while nothing plays replaces the answer it was sent in, without waiting for a sentence end)
  const up = x => x.steerOf || x.steerBase || null;   // steerBase: the answer a steer sent while nothing played replaced
  let root = opts.steerOf || (opts.steer ? askedIn : null); const steers = [];
  while (root && up(root)) { steers.unshift(`“${clip(root.ask, 120)}”`); root = up(root); }
  // a steer carried over a reload keeps its goal (the answers it steered were not saved with it)
  let rootAsk = root && root.ask;
  if (root && root.goalAsk) { steers.unshift(...(root.goalSteers || []), `“${clip(root.ask, 120)}”`); rootAsk = root.goalAsk; }
  const left = opts.steerOf && !before.length ? queue.filter(it => it.turn === opts.steerOf && it.say).map(it => `“${clip(it.say, 120)}”`) : [];
  const goal = root ? `[The question your answer sets out to answer: “${clip(rootAsk, 200)}”${steers.length ? `, as I since steered it with ${steers.join(' and then ')}` : ''}.${left.length ? ` You still meant to say: ${left.slice(0, 12).join(' ')}${left.length > 12 || !opts.steerOf.streamDone ? ' and more' : ''} (some of it may be said before your reply takes over).` : ''} My messages change how you get there, not where: unless one of them asks you to stop, or to drop or change that question, teach everything it still needs, to the end.] ` : '';
  const asked = (opts.moment || '') + (before.length ? `[Before this, while you were answering, I also sent ${before.join(' and ')}; take ${before.length > 1 ? 'those' : 'that'} into account too.] ` : '') + goal + q;
  const returns = !!(opts.parallel && !opts.steerOf);   // asked beside a live answer, which goes on afterwards (a steer replaces it; a park has none)
  const messages = withTab(tabId, () => buildMessages(into ? into.note + asked : asked, selIds, inkIds, image, !!opts.steer, !!opts.aside, pics, returns));
  compactSoon(messages);   // near the model's limit: the older part is summarised in the background (memory.js); this one goes in full
  const tabTag = tabId !== TAB_MAIN ? { tab: tabId, tabTitle: tabTitle(tabId) } : {};
  const userMsg = { role: 'user', text: q, about: into ? into.about : selIds.map(nameOf), ...tabTag, sketch: inkIds.length ? inkIds : undefined, images: pics.length ? opts.images.map(p => p.thumb) : undefined, steer: opts.steer || undefined, via: opts.via || undefined, auto: opts.plan || undefined, at: learnStamp() };   // at: when it was asked (the learner profile takes in what came after its last update, learner.js)
  const held = !!opts.parallel;
  if (!held) chat.push(userMsg);
  const ub = bubble(userMsg);
  if (image) { const im = document.createElement('img'); im.src = image; im.className = 'thumb'; im.alt = 'your sketch'; ub.appendChild(im); }
  const am = { role: 'assistant', text: '', drew: [], meta: '', ...tabTag };
  if (!held) chat.push(am);
  const turn = { msg: am, q: opts.topic || q, from: held ? null : askedIn, text: '', drew: new Set(), el: bubble(am), thinking: true, cmds: 0, key: 't' + Date.now().toString(36), tab: tabId, ask: q, moment: opts.moment || '', askCtx: { at: opts.at || null, earlier: opts.earlier || [] }, aside: !!opts.aside, returns, light: !!(opts.aside || opts.side || opts.steer), intro: opts.intro || null, planAsk: !!opts.plan || PLAN_Q.test(q), got: [] };
  turn.userEl = ub; turn.userMsg = userMsg; turn.ownTab = !!into;
  turn.steerAsk = !!opts.steer;   // a repair after a reload frames its question the same way this one was asked
  // a steer of an answer that nothing goes back to afterwards (not a side answer or a drill) is the lesson itself now
  turn.steersMain = !!opts.steer && !(root && ((root.light && !root.steersMain) || root.aside || root.ownTab)); turn.steerBase = opts.steer && !opts.steerOf ? askedIn : null;
  if (opts.steer && root) { turn.goalAsk = rootAsk; turn.goalSteers = steers; }
  turn.todoList = lesson.todo ? lesson.todo.id || null : null;   // the plan it was asked against (todo.js)
  am.key = turn.key;   // links the chat message to its answer (a reload finds it again)
  // its place in the order (order.js): a question belongs to the answer that was playing when it was asked; a steer
  // takes the place of the answer it steers (and the questions waiting inside that one move to it)
  turn.seq = ++askSeq;
  if (opts.steerOf) { turn.parentTurn = askedIn; turn.steerOf = askedIn; }   // waits inside the answer it steers; replaces it when it takes over
  // (an answer set aside, e.g. carried over a reload and not yet continued, is replaced too: it never comes back)
  else if (opts.steer && askedIn) { turn.parentTurn = askedIn.parentTurn || null; reparentQuestions(askedIn, turn); if (parked && parked.turn === askedIn) dropParked(); }
  else turn.parentTurn = held ? askedIn || null : null;
  addToTree(turn, q, opts, askedIn);
  const body = turn.el.querySelector('.body'); body.classList.add('thinking');
  // asked in the background: its lines are held (and its bubbles kept out of the chat) until it takes over
  if (held) {
    // the question shows at once, marked as waiting; the answer's bubble appears when it takes over
    turn.el.remove(); ub.classList.add('pending');
    const w = document.createElement('span'); w.className = 'wait'; ub.appendChild(w);
    turn.held = []; turn.heldUser = { msg: userMsg, el: ub, wait: w, cancel: cancelButton(turn, ub) }; turn.intro = opts.intro; turn.pulse = opts.pulse || null; turn.askedIn = askedIn;
    turn.pausedAsk = isPaused() && !scrub;   // asked while paused: the lesson stays paused until this answer plays (chat.js)
    // the note is "<what> · <time> · <tokens> · <then>"; the time and tokens are filled in live (showThinking below)
    turn.heldUser.note = turn.steerOf ? ['↪ Steering…', 'the teacher goes on until it is ready, then changes course']
      : turn.pausedAsk ? ['⏳ Answering…', 'the lesson stays paused until it is ready']
      : scrub ? ['⏳ Opening it up…', 'it plays as soon as it is ready: you are taken back to the live board']
      : [opts.aside ? '⏳ Answering on the side…' : '⏳ Opening it up…', 'the lesson goes on until it is ready'];
    w.textContent = turn.heldUser.note.join(' ');
    pendingHeld.add(turn); renderPendingPill();
    // answers that got ready earlier in this pause and wait for ▶ come first (the order asked): they play now too
    if (turn.pausedAsk) for (const x of pendingHeld) if (x.waitResume) { x.waitResume = false; requestRelease(x); }
  }
  // a side question is answered on its own new tab (in the tab strip, with its own steps to look back at later)
  // the go-ahead for a plan shown first stays on the board of that plan (it starts the lesson there)
  // the ✅ chip is the learner's certain go-ahead: the plan is released now, and this answer teaches it (its marks
  // count from its first line, whatever order the teacher writes its plan and marks in, also as a side answer)
  // the plan's own question for a course chapter ("Continue the course with chapter N"): that answer teaches chapter N,
  // so its marks count even if it leaves out its plan line (they were ignored and the course stopped with "no progress").
  // A plan line, if it comes, decides as usual
  const asksCh = turn.planAsk && lesson && lesson.todo && lesson.todo.course && /chapter (\d+)/.exec(q);
  if (asksCh) { turn.askedCh = Number(asksCh[1]); turn.depth = 'course'; turn.planNow = [turn.askedCh]; }
  turn.goAhead = goAheadQ(q);
  turn.planWaits = !!(lesson && lesson.todo && lesson.todo.awaitGo);   // (before the chip's release below: its answer stays on the plan's board too)
  if (turn.goAhead) { turn.goAheadList = lesson.todo.id; turn.planParts = true; turn.planStarter = true; if (lesson.todo.asCourse || lesson.todo.course) { const i = lesson.todo.items.findIndex(x => x.s === 'todo' || x.s === 'doing'); turn.depth = 'course'; turn.planNow = [i + 1]; } /* a course's go-ahead teaches its first chapter, with or without a plan line */ planGoAhead(lesson.todo, ' (the ✅ chip): this answer teaches the plan'); }
  // while a plan shown first waits, a question stays on its board: a typed reply may be its go-ahead (the teacher
  // decides that only in its answer), and the plan is taught where it was shown
  if ((opts.aside || opts.side) && !into && !opts.steer && !turn.planWaits && openAskedTab(turn, clip(q, 40))) { turn.sideTab = true; ownBoardNote(messages, turn, 'it answers a side question'); }
  renderChips(); saveSoon();

  let model = settings.model || (models[0] && models[0].id);
  if (lesson.autoName) nameSession(q, model);   // in parallel with the answer, same model
  // a sketch or a pasted image needs a model that can see images
  const seesImages = messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'));
  if (seesImages && !(modelInfo(model) || {}).vision) { const v = models.find(m => m.id === 'deepseek-v4.1-flash' && m.vision) || models.find(m => m.vision); if (v) model = v.id; }
  const eff = model === settings.model ? currentEffort() : defaultEffort(model);
  let effort = eff === 'auto' ? null : eff;
  const run = { gen };
  const myAbort = new AbortController();
  turn.run = run; turn.abort = myAbort;
  if (!held) { abortCtl = myAbort; liveTurn = turn; activeStreams++; turn.counted = true; streaming = true; }
  opened(); updateSendBtn();

  // live "thinking" indicator so a slow reasoning model never looks frozen
  const t0 = Date.now(); let reasoningChars = 0, contentChars = 0, linkStatus = null, reasonTail = '', glimpse = '';
  const tag = `${modelName(model)}${effort && effort !== 'auto' ? ' · ' + effort : ''}`;
  // a question asked in the background: its note under the question shows the time so far and the tokens received,
  // like the answer's own line does in the main chat (about 4 characters a token until the provider's count is in)
  const showHeld = (done = false) => {
    const hu = turn.heldUser; if (!turn.held || !hu || !hu.note || !hu.wait.isConnected) return;
    const st = turn.stats, tok = done && st && st.tok ? st.tok : Math.round((reasoningChars + contentChars) / 4);
    const exact = done && st && st.tok && !st.est;
    // the research agent's row under the question already shows its live status: the note does not repeat it
    const head = done ? '✓ Ready' : linkStatus && !hu.el.querySelector('.agentRun:not(.done)') ? statusText(linkStatus) : hu.note[0];
    hu.wait.textContent = `${head} · ${Math.round((Date.now() - t0) / 1000)}s${tok ? ` · ${exact ? '' : '≈'}${fmtTok(tok)} tokens` : ''} · ${done ? 'it plays when its turn comes' : hu.note[1]}`;
  };
  // once the answer has started: its first sentence is being turned into speech (it shows when the voice starts), or
  // the model is writing and no sentence is complete yet
  const stage = () => {
    const first = (currentItem && currentItem.turn === turn && currentItem.say != null ? currentItem : queue.find(x => x.turn === turn && x.say != null)) || null;
    if (Voice.enabled() && first) return { title: 'Preparing the voice', detail: `turning “${clip(first.say, 70)}” into speech` };
    return contentChars ? { title: 'Writing the answer', tag, detail: turn.cmds ? `${turn.cmds} drawing step${turn.cmds > 1 ? 's' : ''} planned, the first sentence is on its way` : 'composing the first sentence' } : null;
  };
  // while the research agent works, its row under the question shows its model and steps: the card only says it waits
  const agentLive = () => linkStatus && ub.querySelector('.agentRun:not(.done)') ? { title: linkStatus.title, detail: 'working: its steps show under your question' } : null;
  const showThinking = () => { showHeld(); if (turn.thinking) paintStatus(body, stage() || agentLive() || linkStatus || { title: 'Thinking', tag, detail: glimpse ? `“${glimpse}”` : reasoningChars ? 'working it out' : 'waiting for the model' }, Math.round((Date.now() - t0) / 1000)); };
  showThinking();
  const thinkTimer = setInterval(showThinking, 500);

  let modelApplied = null, failed = false, drawing = false;
  try {
    const opts = { model, effort, run, turn, signal: myAbort.signal, onReasoning: (n, text) => { reasoningChars += n; reasonTail = (reasonTail + text).slice(-1500); const g = thoughtGlimpse(reasonTail); if (g) glimpse = g; }, onContent: n => { contentChars += n; } };
    // links in the question: the server reads them first (the answer then gets them from its cache)
    await readLinksFirst(q, ub, s => { linkStatus = s; showThinking(); }, myAbort.signal);
    // could the web help? the server decides (leaning to yes) and searches; the answer then gets the results
    // (not for opening up a drawing: that is about the board, and it must start as fast as possible)
    const drill = /^what is inside /.test(turn.q || '') || turn.planAsk;   // opening up a drawing (already on its own tab, it must start fast), or the plan going on (no search, no new tab)
    const pre = drill ? { searched: false, agent: null } : await searchFirst(messages, model, ub, s => { linkStatus = s; showThinking(); }, myAbort.signal, q, turn, effort);
    if (pre.agent) await agentFirst(messages, q, pre.agent.model, pre.agent.effort, pre.agent.mode || '', ub, s => { linkStatus = s; showThinking(); }, myAbort.signal, turn.askedTab && tabs.has(turn.tab) ? tabs.get(turn.tab).parent : turn.tab,
      () => { if (pendingHeld.has(turn)) cancelHeld(turn); else { dlog('user: stopped', lab(turn), 'while its agent worked'); myAbort.abort(); } }, turn.askCtx);
    const searched = pre.searched;
    linkStatus = null; showThinking();
    const first = { ...opts, search: searched };
    let r1;
    // a discarded attempt's drawing rejections and said lines were never seen by the learner: they must not reach the
    // fix request, nor make the new attempt's follow-up skip a line as one "already said"
    const discard = () => { turn.rejected = []; turn.saidKeys = new Set(); turn.lastSay = ''; };
    // a completely empty reply (no text, no thinking) is usually a provider hiccup: retry once quietly
    try { r1 = await streamAnswer(messages, first); }
    catch (e) {
      if (myAbort.signal.aborted || turn.cmds) throw e;
      if (e.code === 'empty' || e.code === 'no_lines' || e.code === 'not_structured') { dlog('retrying once: the answer was', e.code === 'empty' ? 'empty' : 'unusable'); discard(); r1 = await streamAnswer(messages, first); }
      else if (e.code === 'thinking_budget' && lowerEffort(model, effort)) {
        // it thought until the token limit without answering: try once more with the lowest reasoning level
        const low = lowerEffort(model, effort);
        dlog('thinking used the whole budget at', effort || 'auto', '· retrying at', low);
        linkStatus = { title: 'Thought too long', detail: `trying again with ${low} reasoning` }; showThinking();
        effort = low; opts.effort = first.effort = low; reasoningChars = 0;
        discard();
        r1 = await streamAnswer(messages, first);
      } else throw e;
    }
    modelApplied = r1.model;
    let answer = r1.content; turn.answer = answer;   // the whole answer's text, kept for the repair after a reload
    // An explain or deep answer that stopped well short of its own plan goes on once, from where it stopped: the
    // learner should not have to ask follow-ups to get the rest of what the plan promised.
    // a side answer goes on only when it planned deep: an explain there stays short, the lesson waits for it. A steer
    // of the main answer is the lesson itself now, so it goes on like a main answer. One still waiting to take over
    // goes on too (another answer taking over meanwhile changed gen, not its place)
    // only when clearly short (under 3/4 of the plan's lines), and never twice for one answer (turn.goOn)
    // the answer is in: a follow-up that fails does not fail it (inflight.js finish() does the same); ■ still stops it
    const followFailed = what => e => { if (e.name === 'AbortError' || myAbort.signal.aborted) throw e; dlog(`the ${what} failed`, e.code || '', e.message || ''); return null; };
    if (!turn.goOn && shortOfPlan(turn) && !myAbort.signal.aborted && stillPlays(turn, run)) {
      linkStatus = { title: 'Going on' }; showThinking();
      const r2 = await goOnOnce(turn, messages, opts, r1.content, myAbort.signal).catch(followFailed('go-on'));
      if (r2) { modelApplied = r2.model || modelApplied; answer += '\n' + r2.content; turn.answer = answer; r1 = { ...r1, content: r1.content + '\n' + r2.content }; }
    }
    // the lines it had said when it finished teaching (before the drawing request): planDone judges "short" by this,
    // so one caption added by the forced drawing reply cannot make a still-short answer look complete
    turn.saidByAnswer = turn.saidLines || 0;
    // The teacher must teach by drawing. If the answer was mostly talk, ask once for the picture.
    const shape = shapeOf(turn);   // decided once, before the follow-up: its own say lines cannot change it
    if ((turn.pics || 0) < (DEPTH_LIMITS[shape] || DEPTH_LIMITS.explain).minPics && !myAbort.signal.aborted && stillPlays(turn, run)) {
      dlog(`a ${shape} answer had only`, turn.pics || 0, 'pictures: asking for a drawing');
      linkStatus = { title: 'Drawing' }; showThinking();
      await untilLive(turn, myAbort.signal);
      const follow = messages.concat(
        { role: 'assistant', content: r1.content.slice(0, 6000) || '(no answer)' },
        { role: 'user', content: withTab(turn.tab, () => boardNow()) + 'That was too wordy for a whiteboard. Now SHOW it: add 10-25 drawing commands (icons, sketch, parts, cycle, venn, pie, axes, solid, axes3d, tokens, arrows, frames, braces, schedule, graph…, whichever fit the idea) laid out with "near" next to what is already on the board. Labels of 1-4 words, no write sentences, at most one short say line. Do not repeat what you already said.' });
      drawing = true;
      const r2 = await streamAnswer(follow, { ...opts, followUp: true }).catch(followFailed('drawing follow-up'));
      if (r2) { modelApplied = r2.model || modelApplied; answer += '\n' + r2.content; turn.answer = answer; }
    }
    // A drawing command that could not be drawn is sent back with the reason, once: the lines that talk about it have
    // played or are queued, so the corrected drawing has to come. One still wrong after that is reported in the chat.
    // The repair can never fail the answer: the answer is complete, only its repair pass failed (an error note says so).
    const r3 = await fixDrawings({ turn, answer, messages, opts, signal: myAbort.signal, status: s => { linkStatus = s; showThinking(); } });
    if (r3 && r3.model) modelApplied = r3.model;
    // ■ during that repair stopped the answer: its lines are not all played, so the plan is not finished here (the
    // queue was wiped; the learner can still go on from the Continue chip)
    if (!myAbort.signal.aborted) { turn.answered = true; planDone(turn, run); }   // every line of the answer is in
  } catch (err) {
    // Safari aborts the fetch as the page goes away: not an error, not a Stop (base.js). If the page stays after all, it was a cut
    if (unloading) { await afterUnload(); if (err.name !== 'AbortError' && !myAbort.signal.aborted) err = Object.assign(new Error(''), { code: 'cut_off' }); }
    failed = true;
    if (err.name !== 'AbortError' && !myAbort.signal.aborted) turn.failed = true;   // the Questions panel shows it failed, not answered
    if (turn.held && (err.name === 'AbortError' || myAbort.signal.aborted)) { dropHeld(turn, 'stopped'); return; }
    if (err.name === 'AbortError' || myAbort.signal.aborted) { if (turn.thinking) { body.classList.remove('thinking'); body.textContent = '(stopped)'; turn.thinking = false; } }
    else {
      const code = err.code || 'network';
      dlog('answer failed', code, err.message);
      if (turn.thinking && !turn.cmds && !turn.saidLines && chat.includes(am)) { turn.el.remove(); chat.splice(chat.indexOf(am), 1); }
      const text = code === 'rate_limited' ? 'Rate limited by OpenCode Go. Wait a moment and ask again.'
        : code === 'thinking_budget' ? `${modelName(model)} used its whole token budget thinking and never wrote an answer. Pick a lower reasoning level (⚙ in the chat header) or another model, then ask again.`
        : code === 'not_granted' ? `The API key was rejected (${err.message}). Check ${keyNameFor(model)} in .env (just the key, nothing before it) and restart the server.`
        : code === 'no_api_key' ? `No API key on the server. Put ${keyNameFor(model)} in .env and restart.`
        : code === 'not_structured' ? `${modelName(model)} did not reply in the structured format it was held to (tried twice): ${err.message}. Pick another model, or take it off STRUCTURED_MODELS in .env.`
        : code === 'planner_failed' ? `Could not prepare the question (the planner that decides on a web search and a new tab failed, tried twice): ${err.message}. Ask again.`
        : code === 'agent_model' ? `The research agent could not run: ${err.message}`
        : code === 'agent_failed' ? `The research agent failed, so the question was not answered: ${err.message}. Ask again, or ask without the agent.`
        : code === 'empty' ? `${modelName(model)} returned an empty answer. Try again, or pick another model.`
        : code === 'no_lines' ? `${modelName(model)}'s answer (tried twice) had nothing the board can say or draw${err.message ? `: it began “${err.message}”` : ''}. Ask again, or pick another model.`
        : code === 'cut_off' ? `${modelName(model)}'s ${drawing ? 'drawing' : 'answer'} stopped midway (the connection ended early). What arrived is shown; ask again to get the rest.`
        : code === 'stalled' ? `${modelName(model)} stopped responding mid-answer. What arrived is shown; ask again or pick another model.`
        : code === 'network' || err instanceof TypeError ? 'Cannot reach the local server. Is `npm start` still running?'
        : `Something went wrong (${code})${err.message ? ': ' + err.message : ''}`;
      if (turn.held) dropHeld(turn, code === 'no_lines' ? 'the answer had nothing to say or draw' : 'failed: ' + code);
      const em = { role: 'error', text }; chat.push(em); bubble(em);
    }
  } finally {
    clearInterval(thinkTimer);
    if (unloading) await afterUnload();   // the checkpoint written as the page closes must still say this answer was cut off, or waiting
    if (!failed && !myAbort.signal.aborted) showHeld(true);   // still waiting its turn: the final time and tokens stay
    if (turn.counted) activeStreams = Math.max(0, activeStreams - 1);
    streaming = activeStreams > 0; turn.streamDone = true;
    if (turn.held) { if (failed || !turn.held.length) dropHeld(turn, failed ? 'failed' : 'the answer had nothing to say or draw'); else requestRelease(turn); }
    if (failed) dropOwnTab(turn);   // stopped or failed before drawing: the tab opened for it goes
    if (failed && !myAbort.signal.aborted && turn.planNow && lesson && lesson.todo) { lesson.planHalted = true; dlog('plan: an answer of it failed, the next task waits for the learner'); }   // the chip still offers it
    if (abortCtl === myAbort) abortCtl = null;
    updateSendBtn();
    const finalize = (final) => {
      am.text = turn.text.trim(); am.drew = [...turn.drew].slice(0, 80);
      if (final && !am.done) { am.done = true; learnSoon(); }   // played to its end (or stopped): the learner profile may take it in now (learner.js)
      if (turn.next) am.next = turn.next;
      if (turn.topics) { am.topics = turn.topics; renderTopics(turn.el, am); }
      if (turn.depth) am.depth = turn.depth;
      const st = turn.stats, speed = st && st.ms > 0 && st.tok > 0 ? `${st.est ? '≈' : ''}${Math.round(st.tok / (st.ms / 1000))} tok/s` : '';
      am.meta = `${modelApplied || model || 'model'}${effort ? ' · ' + effort : ''} · ${Math.round((tEnd - t0) / 1000)}s${speed ? ' · ' + speed : ''}${tokMeta(st)}`;   // how long the answer took to arrive (the line is finalised only once nothing plays)
      const meta = turn.el.querySelector('.meta'); if (meta) meta.textContent = am.meta;
      if (final && turn.thinking && !failed) { body.classList.remove('thinking'); body.textContent = am.drew.length ? '(drew on the board)' : '(no answer)'; turn.thinking = false; }
      renderChips(); saveSoon();
      if (final) { compactSoon(); renderCtx(); }   // the answer is in the chat in full now: near the limit, the older part is summarised in the background
    };
    const tEnd = Date.now();
    // an answer set aside (paused + a question) is finalized only once it is continued or dropped
    const waitDone = () => { if (turn.parkedQ || turn.held || ((queueRunning || typers.size || Voice.speaking()) && Date.now() - tEnd < 600000)) setTimeout(waitDone, 200); else finalize(true); };
    finalize(); waitDone();
  }
}

// The drawing commands of an answer that could not be drawn are sent back to the teacher once, with the reason, to be
// fixed with the same id. Its own request may allow as many commands again as were rejected, so the command limit that
// the answer already reached does not drop the repair. It never fails the answer: the answer is complete, only this
// optional repair pass can fail, and that is one note in the chat (or nothing, when the learner stopped it).
// messages: the answer's conversation, or a function that builds it (after a reload's replay, once that is done)
// an answer that will still be played: the live one, one waiting to take over, or one set aside (a side question, the
// learner switching tabs or looking back) that ▶ continues later. Its go-on and drawing repair are still worth asking for
const stillPlays = (turn, run) => run.gen === gen || pendingHeld.has(turn) || forks.some(f => f.turn === turn);
// a follow-up request of an answer describes its board (BOARD NOW). While the learner looks back on that board, it
// holds a replayed step, not the live one (timeline.js enterScrub): wait until they are back on the live board
async function untilLive(turn, signal) {
  while (scrub && (!turn.tab || turn.tab === activeTab) && !signal.aborted) await sleep(300);
}
async function fixDrawings({ turn, answer, messages, opts, signal, status = () => {} }) {
  const rejected = (turn.rejected || []).splice(0);
  if (!rejected.length || signal.aborted || !stillPlays(turn, opts.run)) return null;
  dlog(rejected.length, 'drawing command(s) rejected: sent back to be fixed');
  status({ title: 'Fixing a drawing' });
  let r;
  try {
    const base = typeof messages === 'function' ? await messages() : messages;
    await untilLive(turn, signal);
    if (signal.aborted) return null;
    const fix = base.concat(
      { role: 'assistant', content: String(answer || '').slice(-12000) || '(no answer)' },
      { role: 'user', content: withTab(turn.tab, () => boardNow()) + `These drawing commands of your answer could not be drawn, so they are NOT on the board:\n${rejected.map(x => `- ${x.why}: ${x.raw}`).join('\n')}\nSend each one again, fixed as the reason says and with the same id, so the board shows what your lines describe. Only those commands: no plan line, no say line, no next line.` });
    r = await streamAnswer(fix, { ...opts, followUp: true, extraCmds: rejected.length, extraWrites: rejected.filter(x => x.write).length });
  } catch (e) {
    if (signal.aborted || e.name === 'AbortError') return null;   // the learner stopped it: the answer stands as it is
    dlog('the drawing fix failed:', e.code || '', e.message || '');
    const m = { role: 'error', text: `A drawing of this answer could not be fixed: ${e.message || e.code || 'the request failed'}.` };
    chat.push(m); bubble(m); saveSoon();
    return null;
  }
  const still = (turn.rejected || []).splice(0);
  if (still.length) { const m = { role: 'error', text: `${still.length === 1 ? 'A drawing' : still.length + ' drawings'} of this answer could not be drawn: ${still.map(x => x.why).join(' · ')}` }; chat.push(m); bubble(m); saveSoon(); }
  return r;
}

// One streamed Chat Completions call. Say lines and board commands are queued as each line completes.
// The JSON schema of a lesson answer (structured output, for the models the server lists): {"lines":[item…]}, each
// item one line of the JSON Lines format. Commands are held to the board's own command names; their fields stay free
// (normalize checks them, as for any answer).
let lessonSchemaCache = null;
function lessonSchema() {
  if (lessonSchemaCache) return lessonSchemaCache;
  const one = (k, v) => ({ type: 'object', required: [k], additionalProperties: false, properties: { [k]: v } });
  const item = { anyOf: [
    one('say', { type: 'string' }),
    { type: 'object', required: ['cmd'], additionalProperties: true, properties: { cmd: { type: 'string', enum: [...TYPES].filter(t => t !== 'ink') } } },
    one('plan', { type: 'object', required: ['depth'], additionalProperties: true, properties: { depth: { type: 'string', enum: ['quick', 'explain', 'deep', 'course', 'suggest', 'outline'] } } }),
    one('next', { type: 'array', items: { type: 'string' } }),
    one('back', { type: 'object', required: ['topic', 'say'], additionalProperties: false, properties: { topic: { type: 'string' }, say: { type: 'string' } } }),
    one('ok', { type: 'boolean' }),
    one('todo', { type: 'object', additionalProperties: true, properties: {} }),
    one('topics', { type: 'array', items: { type: 'object', additionalProperties: true } }),
  ] };
  return (lessonSchemaCache = { type: 'object', required: ['lines'], additionalProperties: false, properties: { lines: { type: 'array', items: item } } });
}
// Reads {"lines":[{…},{…}, …]} as it streams: each item is handed on as soon as its closing brace arrives
// a spoken line compared with the ones already said: case, spacing and punctuation do not count
const sayKey = t => String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function itemReader(onItem) {
  let buf = '', pos = 0, depth = 0, inStr = false, esc = false, start = -1;
  return chunk => {
    buf += chunk;
    for (; pos < buf.length; pos++) {
      const ch = buf[pos];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{' || ch === '[') { depth++; if (depth === 3 && ch === '{') start = pos; }
      else if (ch === '}' || ch === ']') { if (depth === 3 && ch === '}' && start >= 0) { onItem(buf.slice(start, pos + 1)); start = -1; } depth--; }
    }
    if (start < 0 && pos > 4096) { buf = buf.slice(pos); pos = 0; }   // keep only an item still arriving
    else if (start > 4096) { buf = buf.slice(start); pos -= start; start = 0; }
  };
}
// continuation: the rest of an answer cut off by a reload (inflight.js); there {"ok":true} means it was already complete
// The stream is held on the server under its own id (heldstreams.js): when the browser stops reading because another
// lesson was opened or the page reloads (turn.keepStream / unloading), the model answers on and the browser reads it all
// again later with replay: { id, skip, taken } (skip: the items it had already taken in; taken: what it did with each
// command). Ended any other way, it is dropped.
async function streamAnswer(messages, { model, effort, run, turn, signal, onReasoning, onContent, search = false, followUp = false, continuation = false, replay = null, extraCmds = 0, extraWrites = 0 }) {
  // put: the items taken in so far, counting those before a replay (so leaving again mid-replay saves the right place)
  // taken: one char per command of this stream ('1' put, '0' rejected or over a limit): a replay must consume the same
  // put slots, and the limits restored at the checkpoint (the counts as they ended) cannot re-judge the items before it
  const stream = { id: replay ? replay.id : uuid(), put: replay ? replay.skip : 0, taken: replay ? replay.taken || '' : '' }; let skip = replay ? replay.skip : 0;
  // followUp and the repair's allowance saved with the turn: a reload replays with the same dedupe and the same extra
  // commands/writes; the stream id only once its headers came (a request that failed before them has nothing to replay)
  if (turn) { turn.followUp = followUp; turn.extraCmds = extraCmds; turn.extraWrites = extraWrites; }
  let content = '', partial = '', jsonBuf = null, strays = 0, used = 0, proseNoted = false, modelApplied = null, finish = null, ended = false, reasoned = 0;
  let usage = null, firstT = 0;   // the provider's token count (last chunk) and when the reply started arriving
  // brace depth outside strings: >0 means the JSON object continues on the next line
  const depthOf = t => { let d = 0, q = false, esc = false; for (const ch of t) { if (esc) { esc = false; continue; } if (ch === '\\') { esc = true; continue; } if (ch === '"') q = !q; else if (!q) { if (ch === '{' || ch === '[') d++; else if (ch === '}' || ch === ']') d--; } } return d; };
  const tryParse = t => {
    t = t.replace(/,\s*$/, '');
    try { return JSON.parse(t); } catch {}
    if (/}\s*,?\s*{/.test(t)) { try { return JSON.parse('[' + t.replace(/}\s*,?\s*{/g, '},{') + ']'); } catch {} } // {"say":..}{"cmd":..}
    try { return JSON.parse(t.replace(/,\s*([}\]])/g, '$1')); } catch {}                                         // trailing commas
    const m = t.match(/^\{\s*"say"\s*:\s*"(.*)"\s*\}?$/s); if (m) return { say: m[1].replace(/\\"/g, '"').replace(/\\n/g, ' ') }; // a say line with a bad escape
    return undefined;
  };
  // the answer's lines so far: after a reload, a cut-off answer is continued from them
  // a beat (a spoken line and the commands after it) is queued whole, once the next line starts or the reply ends, so
  // the voice never runs ahead of a drawing that has not streamed in yet and the pen draws while its line is said;
  // a slow stream waits at most BEAT_WAIT_MS before the line is said with what has arrived
  let beat = null;
  const flushBeat = () => {
    if (!beat) return;
    const b = beat; beat = null; clearTimeout(b.timer); if (turn && turn.beat === b) turn.beat = null;
    if (!b.cmds.some(x => x.cmd && PICTURE.has(x.cmd.cmd) && x.cmd.cmd !== 'highlight')) dlog('thin beat: a line with no new picture', JSON.stringify(b.say.say.slice(0, 60)));
    enqueue(b.say); b.cmds.forEach(enqueue);
  };
  const put = (item, counts = true, silent = false) => {
    if (counts) used++;   // a plan line alone is not an answer (still "nothing usable": asked again)
    if (skip > 0) { skip--; return; }   // a replay: this one was taken in before
    stream.put++;
    if (silent) return;   // a line this answer already said (H-2): counted for the replay, not said again
    if (item.say != null) {
      if (turn) turn.saidLines = (turn.saidLines || 0) + 1;
      flushBeat();
      beat = { say: item, cmds: [], timer: setTimeout(flushBeat, BEAT_WAIT_MS), sayLine: turn && turn.got && turn.got[turn.got.length - 1] };
      if (turn) turn.beat = beat;   // the unplayed beat is saved with the answer (inflight.js): its lines are already counted in turn.got
      prefetchAhead(undefined, item.voice);   // voice it while its drawing streams in
    } else if (beat) beat.cmds.push(item);
    else enqueue(item);
  };
  const keepLine = l => { if (!turn || !turn.got || skip > 0) return;   // a replay: the lines before were kept the first time
    turn.got.push(l); if (turn.got.length > INFLIGHT_LINES) turn.got.splice(0, turn.got.length - INFLIGHT_LINES); };
  let repeating = false;   // the follow-up's line just read repeats one already said
  let cmdSeen = 0;   // commands read from this stream, in order: stream.taken's chars line up with them
  // the first time, record what each command got ('1' put, '0' rejected or over a limit); a replay reads its saved
  // decisions and only extends the record for what is new (cmdSeen - 1: this item's place in the stream)
  const mark = ok => { if (stream.taken.length === cmdSeen - 1) stream.taken += ok ? '1' : '0'; };
  const handleLine = rawLine => {
    let line = rawLine.trim();
    if (!line || /^```/.test(line)) return;
    if (jsonBuf != null) {
      // a fresh JSON line while a broken one is buffered: drop the broken one
      // (pretty-printed continuation lines never start with {"say"/{"cmd", so a line that does is a new object)
      if (/^\{\s*"(say|cmd|plan|type|op|next|back|topics|todo)"/.test(line)) { dlog('dropped unparsable line', jsonBuf.slice(0, 160)); jsonBuf = null; }
      else { jsonBuf += '\n' + line; line = jsonBuf; }
    }
    if (line.startsWith('{') || line.startsWith('[')) {
      let obj = tryParse(line);
      if (obj === undefined) {
        // several objects on one line (the model left out the line breaks, or wrote them as a literal \n) with one of
        // them broken: each object is read on its own, so only the broken one is lost, not the whole answer
        const parts = line.split(/(?<=\})\s*(?:,|\\n)?\s*(?=\{\s*"(?:say|cmd|plan|type|op|next|back|topics|todo)"\s*:)/);
        if (parts.length > 1) { jsonBuf = null; parts.forEach(handleLine); return; }
        if (depthOf(line) > 0 && line.length < 8000) { jsonBuf = line; return; }  // continues on the next line
        dlog('dropped unparsable line', line.slice(0, 160)); jsonBuf = null; return;
      }
      jsonBuf = null;
      keepLine(line);
      const items = Array.isArray(obj) ? obj : [obj];
      for (const it of items) {
        if (!it || typeof it !== 'object') continue;
        if (turn && (it.say != null || it.cmd || it.type || it.op)) turn.jsonSeen = true;   // a plan line alone does not count: the model may still answer in prose
        if (it.ok === true && continuation) used++;   // "already complete" (a continuation after a reload): an answer, not an empty one
        if (typeof it.plan === 'string') dlog('plan:', it.plan.slice(0, 200));
        if (it.plan && typeof it.plan === 'object' && typeof it.plan.depth === 'string') put({ todo: applyPlan(turn, it.plan, skip > 0) || {}, turn, run }, false);   // always one item, so a replay after a reload counts the same
        if (Array.isArray(it.topics)) { const tp = it.topics.filter(x => x && typeof x === 'object' && typeof x.title === 'string' && x.title.trim()).map(x => ({ title: clip(x.title.trim(), 60), why: clip(str(x.why, 200).trim(), 120) })).slice(0, 5); if (tp.length) turn.topics = tp; }
        if (it.back && typeof it.back === 'object' && str(it.back.say, 300).trim()) turn.back = { say: clip(str(it.back.say, 300).trim(), 200), topic: clip(str(it.back.topic, 120).trim(), 60) };   // said when the lesson goes back (chat.js)
        // progress waits for its place in the lesson; a replay (skip) has applied its plan ops the first time
        if (it.todo && typeof it.todo === 'object') put({ todo: (skip > 0 ? null : todoPlan(turn, it.todo)) || {}, turn, run });
        if (Array.isArray(it.next)) { const nx = it.next.map(x => clip(x, 70)).filter(Boolean).slice(0, 4); if (nx.length) turn.next = nx; }
        if (it.plan && typeof it.plan === 'object' && !lesson.plan) { lesson.plan = { example: str(it.plan.example, 300), colors: it.plan.colors && typeof it.plan.colors === 'object' ? Object.fromEntries(Object.entries(it.plan.colors).slice(0, 8).map(([k, v]) => [str(k, 40), col(v)])) : {} }; saveSoon(); }
        if (it.say != null) {
          const t = trimSay(str(it.say, 1200)); if (t.length < String(it.say).trim().length) dlog('shortened a long spoken line');
          // a follow-up (go on, the drawing) restates its answer's lines now and then: the line is not said again, only
          // it is skipped — the drawing commands after it still come (the forced drawing reply often reuses a heading)
          const k = sayKey(t), said = turn.saidKeys || (turn.saidKeys = new Set());
          repeating = followUp && said.has(k);
          if (repeating) { dlog('a line this answer already said, skipped:', JSON.stringify(t.slice(0, 60))); put(null, false, true); }
          else { said.add(k); turn.lastSay = t; put({ say: t, turn, run, voice: Voice.enabled() ? Voice.prepare(t) : null }); }
        }
        if (it.cmd || it.type || it.op) {
          const at = cmdSeen++, taken = skip > 0 && stream.taken[at];
          // a replay: the live page already settled this command (put it, rejected it, or dropped it over a limit), so
          // consume exactly its put slot and move on. The limits restored at the checkpoint are the answer's final
          // counts, not the counts before each of these items: re-judging them would desynchronise skip from stream.put
          if (taken) { if (taken === '1') put(null, true); continue; }
          // a fix reply (H-3) may send again as many commands, and as many writes, as were rejected: over the answer's limits
          if (turn.cmds >= limitsOf(turn).cmds + extraCmds) { dlog('over the per-answer command limit, skipped', it.cmd); mark(false); continue; }
          const c = normalize(it);
          if (!c) {   // kept with the reason: the teacher is asked to send it again, fixed, once the reply is in (sendQ)
            const why = normalizeWhy || `"${str(it.cmd || it.type || it.op, 40)}" is not a drawing command, or its fields do not fit it`;
            const raw = JSON.stringify(it).slice(0, 600);
            dlog('command rejected:', why, '·', JSON.stringify(it).slice(0, 160));
            const list = turn.rejected || (turn.rejected = []);   // a replay reads the same item again: not twice in the list
            const kind = String(it.cmd || it.type || it.op).toLowerCase();
            if (!list.some(x => x.raw === raw)) list.push({ why, raw, write: (ALIASES[kind] || kind) === 'write' });   // a rejected write gets a write allowed again in the repair
            mark(false);
            continue;
          }
          // the write limit too, extraWrites included: one dropped here never reaches the rejection list, so its drawing
          // would be silently missing (the case extraCmds was added for)
          if (c.cmd === 'write' && (turn.writes || 0) >= limitsOf(turn).writes + extraWrites) { dlog('too much writing: skipped', c.text); mark(false); continue; }
          if (PICTURE.has(c.cmd)) turn.pics = (turn.pics || 0) + 1;
          turn.cmds++; if (c.cmd === 'write') turn.writes = (turn.writes || 0) + 1;
          mark(true); put({ cmd: c, run, turn });
        }
      }
    } else {
      jsonBuf = null;
      // once a say/cmd line has parsed (or in the forced drawing follow-up, which asks for JSON), prose is a stray; before that it is the fallback for models that ignore the format
      if ((turn && turn.jsonSeen) || followUp) { if (++strays <= 3) dlog('dropped a plain-text line in a JSON Lines answer', JSON.stringify(line.slice(0, 60))); return; }
      if (!proseNoted) { proseNoted = true; dlog('plain text before any JSON line: the model is not following the JSON Lines format'); }
      if (!sayable(line)) { dlog('dropped a stray line', JSON.stringify(line.slice(0, 40))); return; }   // e.g. the "}" of {"say":"…"\n}
      const t = trimSay(line.replace(/^\s*(say:|assistant:)\s*/i, '').slice(0, 1200));
      keepLine(JSON.stringify({ say: t }));
      put({ say: t, turn, run, voice: Voice.enabled() ? Voice.prepare(t) : null });
    }
  };

  // The held stream survives when the page itself stopped reading it, however the fetch ended: a reload cancels the
  // fetch without aborting our controller (base.js marks unloading) and a switched lesson keeps it (turn.keepStream).
  // It goes when the read reached the end of the stream, or when the learner stopped it. One kept only because the page
  // was leaving is deleted again if the page stays (base.js unloadEnd): no page would ever read it.
  let readOut = false;
  const kept = () => {
    if (readOut) return false;
    if (unloading) { unloadKept.set(stream.id, turn || null); return true; }
    return !!(turn && turn.keepStream);
  };
  // the server forgets it: the answer must not name it in a checkpoint again (a replay of it would only 404)
  const forget = () => { if (turn && turn.stream === stream) turn.stream = null; dropStream(stream.id); };
  let res;
  try {
    res = replay ? await fetch('/api/chat/held/' + encodeURIComponent(stream.id), { signal })
      : await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ model, effort, session: lesson.session, messages, search: search || undefined, schema: lessonSchema(), own: turn && turn.ask && !followUp && !continuation ? String(turn.ask) : undefined, hold: stream.id }),
      });
  } catch (e) {
    // no headers: this id is not in a checkpoint yet, so nothing can replay it. A new request's hold (made as the
    // request came in) goes, or a closing checkpoint would name an id the server may never have made. A replay's hold
    // is kept while the page is leaving: the next page reads it again
    if (replay ? !kept() : true) forget();
    throw e;
  }
  if (!res.ok) {
    forget();
    const j = await res.json().catch(() => ({}));
    throw Object.assign(new Error((j.error && j.error.message) || res.statusText), { code: (j.error && j.error.code) || 'http_' + res.status });
  }
  if (turn) turn.stream = stream;   // confirmed: the server has it, so a checkpoint may name it
  modelApplied = res.headers.get('X-Model');
  // structured: the reply is one object {"lines":[…]}; its items are read as they complete, as if each were a line
  const structured = res.headers.get('X-Structured') === '1';
  const readItems = structured ? itemReader(t => handleLine(t.replace(/\n/g, ' '))) : null;
  let shapeChecked = !structured;   // structured: the reply must open with {"lines" (checked once, as it starts)
  const reader = res.body.getReader(), dec = new TextDecoder();
  let sse = '', bytes = 0;
  const t0 = Date.now();
  try {
  dlog('stream start', lab(turn), model, effort || 'auto', search ? '· with web search' : '', structured ? '· structured' : '');
  for (;;) {
    // no bytes for 120 s means the model stalled (reasoning models still stream while thinking)
    let stallTimer;
    const stall = new Promise((_, rej) => { stallTimer = setTimeout(() => rej(Object.assign(new Error('The model stopped sending anything for 2 minutes.'), { code: 'stalled' })), window.__wbtStallMs || 120000); });
    let chunk;
    try { chunk = await Promise.race([reader.read(), stall]); }
    catch (e) { try { reader.cancel().catch(() => {}); } catch {} if (e.code === 'stalled') dlog('stream stalled after', bytes, 'bytes'); throw e; }
    finally { clearTimeout(stallTimer); }
    const { done, value } = chunk;
    if (done) sse += dec.decode() + '\n';   // a last event with no trailing newline still counts
    else { bytes += value.length; sse += dec.decode(value, { stream: true }); }
    let nl;
    while ((nl = sse.indexOf('\n')) >= 0) {
      const ln = sse.slice(0, nl).trim(); sse = sse.slice(nl + 1);
      if (!ln.startsWith('data:')) continue;
      const data = ln.slice(5).trim();
      if (data === '[DONE]') { ended = true; continue; }
      if (!data) continue;
      let j; try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw Object.assign(new Error(j.error.message || 'stream error'), { code: j.error.code || j.error.type || 'stream_error' });
      if (j.model) modelApplied = j.model;
      if (j.usage) { usage = j.usage; if (!(j.choices && j.choices.length)) ended = true; }   // final chunk, when the provider reports usage: some end with it alone
      const ch = j.choices && j.choices[0]; if (!ch) continue;
      if (ch.finish_reason) finish = ch.finish_reason;
      const delta = ch.delta; if (!delta) continue;
      if (!firstT && (delta.content || delta.reasoning_content || delta.reasoning)) firstT = Date.now();
      const rz = delta.reasoning_content || delta.reasoning;
      if (typeof rz === 'string' && rz) { reasoned += rz.length; onReasoning && onReasoning(rz.length, rz); }
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content; onContent && onContent(delta.content.length);
        if (!shapeChecked) {
          const head = content.replace(/\s+/g, '');
          if (head.length >= 8) {
            shapeChecked = true;
            if (!head.startsWith('{"lines"')) { try { reader.cancel().catch(() => {}); } catch {} throw Object.assign(new Error(`the reply began ${JSON.stringify(content.trim().slice(0, 60))} instead of the {"lines":[…]} it was held to`), { code: 'not_structured' }); }
          }
        }
        if (readItems) readItems(delta.content);
        else {
          partial += delta.content;
          let k;
          while ((k = partial.indexOf('\n')) >= 0) { handleLine(partial.slice(0, k)); partial = partial.slice(k + 1); }
        }
      }
    }
    if (done) { readOut = true; dlog('stream end', lab(turn), bytes, 'bytes in', ((Date.now() - t0) / 1000).toFixed(1) + 's', 'finish', finish || '-'); if (strays > 3) dlog('dropped', strays, 'plain-text lines in all'); break; }
  }
  if (partial.trim()) handleLine(partial);
  if (jsonBuf) { const b = jsonBuf; jsonBuf = null; try { handleLine(b); } catch {} }
  if (jsonBuf) { dlog('dropped unparsable line at the end of the answer', jsonBuf.slice(0, 160)); jsonBuf = null; }
  } finally { if (signal && signal.aborted) { if (beat) clearTimeout(beat.timer); beat = null; if (turn) turn.beat = null; } else flushBeat(); if (!kept()) forget(); }
  if (!content.trim()) {
    throw Object.assign(new Error(''), { code: reasoned && finish === 'length' ? 'thinking_budget' : !finish && !ended ? 'cut_off' : 'empty' });
  }
  if (usage && usage.prompt_tokens != null) { const c = usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens; dlog('tokens:', usage.prompt_tokens, 'in', c != null ? `(${c} cached, ${Math.round(100 * c / Math.max(1, usage.prompt_tokens))}%)` : '(cache not reported)', '·', usage.completion_tokens, 'out', turn ? lab(turn) : ''); }
  // the prompt and cached tokens of every request the answer made (its "go on" and drawing follow-ups too), for its line
  // the lesson's last request, for the cache share in the context meter (memory.js renderCtx); saved with the lesson
  if (usage && usage.prompt_tokens != null && lesson) {
    const c = usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens;
    lesson.cache = c != null ? { in: usage.prompt_tokens, cached: c } : null; renderCtx(); saveSoon();
  }
  if (turn && usage && usage.prompt_tokens != null) {
    const st = turn.stats || (turn.stats = { tok: 0, ms: 0, est: false }), c = usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens;
    st.in = (st.in || 0) + usage.prompt_tokens;
    if (c != null) st.cached = (st.cached || 0) + c; else st.noCache = true;
  }
  // tokens/second over this reply's streaming time (a turn can stream several replies: the drawing follow-up)
  if (turn && firstT) {
    const exact = !!(usage && usage.completion_tokens != null);
    const st = turn.stats || (turn.stats = { tok: 0, ms: 0, est: false });
    st.tok += exact ? usage.completion_tokens : Math.round((reasoned + content.length) / 4);   // no count from the provider: about 4 characters a token
    st.ms += Date.now() - firstT;
    if (!exact) st.est = true;
  }
  // a clean EOF with neither a finish reason nor [DONE] is a cut-off connection, not a finished answer (the lines that arrived are already queued)
  if (!finish && !ended) { dlog('stream cut off: ended without a finish reason or [DONE]'); throw Object.assign(new Error(''), { code: 'cut_off' }); }
  // text came back but not one line of it could be said or drawn (no JSON say/cmd line, a broken object, or something
  // else entirely): an error, never an answer that quietly shows nothing (the drawing follow-up may add only a little)
  if (!used && !followUp && !(signal && signal.aborted)) {
    dlog('nothing usable in the answer:', content.length, 'chars, starts', JSON.stringify(content.trim().slice(0, 300)));
    throw Object.assign(new Error(content.trim().slice(0, 120)), { code: 'no_lines' });
  }
  return { content, model: modelApplied, finish };
}
