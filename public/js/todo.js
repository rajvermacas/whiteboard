/* Boardy — the lesson's to-do list: the teacher's own plan for the lesson, kept like a checklist (a goal and the
 * tasks that reach it). The teacher writes and updates it with {"todo":{…}} lines in its answers; it is sent with every
 * question (steers, side questions and "go on" follow-ups too), is never summarised away, and shows in the chat.
 *
 *   lesson.todo = { goal, items: [{ task, s: 'todo' | 'doing' | 'done' | 'dropped', autoStalled? }] }   (numbered from 1, never renumbered)
 *   autoStalled: the plan asked for the task by itself once and nothing moved forward: it is not asked for again that
 *   way (memory.js planGoesOn), only by the Continue chip.
 *
 * Planning ops (new, goal, add, edit, drop) apply as soon as they stream in; progress ops (doing, done) are queued with
 * the lines around them and apply when the lesson actually gets there (runQueue), so a task is done only once its
 * lines have played, and a task whose answer was cut by a steer stays "doing" for the answer that replaces it. */
const TODO_MAX = 12;

const todoNum = (n, items) => { if (typeof n !== 'number' && !(typeof n === 'string' && /^\s*\d+\s*$/.test(n))) return -1; const i = Math.round(Number(n)) - 1; return i >= 0 && i < items.length ? i : -1; };
const todoNums = v => (Array.isArray(v) ? v : [v]).filter(x => x != null);

// is `key` an answer this one steers (directly, or through earlier steers)?
const steeredBy = (turn, key) => { for (let x = turn && (turn.steerOf || turn.steerBase), n = 0; x && n < 20; x = x.steerOf || x.steerBase, n++) if (x.key === key) return true; return false; };
// which ops an answer may use: a side answer (or a drill) only adds what the learner asked to cover as well
const todoPlans = turn => !!(turn && turn.planStarter) || (!(turn && turn.light && !turn.steersMain) && !(turn && turn.ownTab));   // planStarter: the go-ahead that started a plan shown first marks it, even as a side answer (teacher.js)

// the planning part of a {"todo":{…}} line, applied as it streams in; returns the progress part (to be queued) or null
function todoPlan(turn, op) {
  if (!lesson || !op || typeof op !== 'object') return null;
  const full = todoPlans(turn);
  const tasks = v => (Array.isArray(v) ? v : [v]).map(x => clip(str(x, 300).trim(), 90)).filter(Boolean);
  let t = lesson.todo;
  // a plan shown first waits for the go-ahead: nothing is marked doing or done on it before then (an outline answer
  // sometimes writes todo marks anyway); planOutline and planGoAhead (teacher.js) change it themselves
  // (the ✅ chip's own answer is the go-ahead: its first mark starts the plan, even before or without a plan line)
  if (t && t.awaitGo && !op.parts && (op.doing != null || op.done != null)) {
    if (turn && turn.goAhead && todoPlans(turn)) { turn.planParts = true; turn.planStarter = true; planGoAhead(t, ' (its first mark came before any plan line)'); }
    else { dlog('todo: marks ignored, the plan waits for the go-ahead'); return null; }
  }
  // an answer works on the list it first wrote to: once a newer answer (a steer that changed the topic) has replaced
  // that list, the older answer's lines no longer change the new one
  // (a steer works on the list of the answer it replaces, even one written after the steer was asked)
  if (turn && t && turn.todoList !== (t.id || null) && t.by && steeredBy(turn, t.by)) turn.todoList = t.id || null;
  if (turn && turn.todoList !== undefined && turn.todoList !== (t && t.id || null)) { dlog('todo: ignored, its list was replaced:', JSON.stringify(op).slice(0, 120)); return null; }
  // a list from a plan's parts is replaced only by another plan: not by a "new" line of the answer that made it, nor,
  // while a course has chapters left, by any answer's own list
  if (op.new && !op.parts && ((turn && (turn.planParts || (turn.planAsk && t && todoNext()))) || (t && t.course && todoNext()) || (t && t.awaitGo))) { dlog('todo: "new" ignored, the list is a plan\'s parts'); op = { doing: op.doing, done: op.done }; }   // its tasks would repeat the plan's parts
  if (full && (op.new || !t) && (op.goal || op.add)) {
    t = lesson.todo = { goal: clip(str(op.goal, 300).trim(), 140), items: [], id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), by: turn && turn.key || null };   // id: marks queued for an older list are not applied to this one
    dlog('todo: new list ·', JSON.stringify(t.goal));
    if (turn) turn.todoList = t.id;   // the answer that starts a list works on it
  } else if (full && op.goal && t) t.goal = clip(str(op.goal, 300).trim(), 140);
  if (!t) return null;
  if (turn && turn.todoList === undefined) turn.todoList = t.id || null;   // an answer from before this was saved
  for (const task of tasks(op.add || [])) if (t.items.length < TODO_MAX) t.items.push({ task, s: 'todo' });
  if (full && op.edit && typeof op.edit === 'object') for (const [n, v] of Object.entries(op.edit)) { const i = todoNum(n, t.items); if (i >= 0 && str(v, 300).trim()) t.items[i].task = clip(str(v, 300).trim(), 90); }
  if (full) for (const n of todoNums(op.drop)) { const i = todoNum(n, t.items); if (i >= 0 && t.items[i].s !== 'done') t.items[i].s = 'dropped'; }
  if (op.add || op.edit || op.drop || op.goal) { dlog('todo:', JSON.stringify(op).slice(0, 200)); renderTodo(); saveSoon(); }
  let doing = full && op.doing != null ? op.doing : null, done = full && op.done != null ? todoNums(op.done) : [];
  if (turn && t.course && !op.parts) {   // a course's chapters are marked only by the answer teaching that chapter, and only that one
    const mine = n => turn.depth === 'course' && (turn.planNow || []).some(k => k === Number(n));
    if (doing != null && !mine(doing)) { dlog('todo: chapter', doing, 'marked by an answer that does not teach it: ignored'); doing = null; }
    done = done.filter(mine);
  }
  if (turn && (doing != null || done.length)) {   // what this answer already marked, though its lines have not played yet ("go on" is told)
    const m = turn.todoMarks || (turn.todoMarks = { done: [], doing: null });
    for (const n of done) if (!m.done.includes(n)) m.done.push(n);
    if (doing != null) m.doing = doing;
    if (m.doing != null && m.done.some(n => Number(n) === Number(m.doing))) m.doing = null;   // finished since
  }
  // reopen goes with the op too (planDone's "still short" call): without it todoProgress refuses to start a done item again
  return doing != null || done.length ? { doing, done, list: t.id || null, ...(op.reopen ? { reopen: true } : {}) } : null;
}

// a queued progress op, reached in the lesson (runQueue): tasks are marked done, or started, only now
function todoProgress(p) {
  const t = lesson && lesson.todo; if (!t || !p || (p.list || null) !== (t.id || null)) return;   // queued for a list since replaced
  for (const n of p.done || []) { const i = todoNum(n, t.items); if (i >= 0 && t.items[i].s !== 'dropped') t.items[i].s = 'done'; }
  if (p.doing != null) {
    const i = todoNum(p.doing, t.items);
    // reopen: planDone overrules the teacher's own "done" for a part its answer was still short of (a course chapter),
    // so the next task is not mistaken for the one still being taught; the plan asks for this one again (memory.js)
    if (i >= 0 && t.items[i].s !== 'dropped' && (p.reopen || t.items[i].s !== 'done')) { for (const x of t.items) if (x.s === 'doing') x.s = 'todo'; t.items[i].s = 'doing'; }
  }
  if (!(p.done && p.done.length) && p.doing == null) return;
  dlog('todo:', p.done && p.done.length ? 'done ' + p.done.join(',') : '', p.doing != null ? 'doing ' + p.doing : '');
  renderChips(); saveSoon();   // the panel and the Continue chip
}

// for the "go on" follow-up of an answer: the tasks it marked are not shown as done yet (their lines still play)
const todoMarksNote = turn => { const m = turn && turn.todoMarks; return m && (m.done.length || m.doing != null) ? ` In this answer you already marked${m.done.length ? ` done: task ${m.done.join(', ')}` : ''}${m.done.length && m.doing != null ? ';' : ''}${m.doing != null ? ` doing: task ${m.doing}` : ''} (the to-do list does not show that yet, because those lines are still being said). Do not teach or mark the done ones again${m.doing != null && !m.done.includes(m.doing) ? `; finish teaching task ${m.doing} from where you stopped and mark it done${turn.depth === 'course' ? '' : ', then go on'}` : turn.depth === 'course' ? '' : ', go on with the next unfinished task'}.${turn.depth === 'course' ? ' This answer teaches only its own chapter: never start the next one, it comes in the next answer.' : ''}` : ''; };
// the next task to teach, for the Continue chip
// a plan shown first waits for the learner's go-ahead (teacher.js planOutline): nothing is next until then
const todoNext = () => { const t = lesson && lesson.todo; if (!t || t.awaitGo) return null; const i = t.items.findIndex(x => x.s === 'doing' || x.s === 'todo'); return i < 0 ? null : { n: i + 1, task: t.items[i].task }; };

// the list as sent with every question (the last message, so it never breaks the cached history before it)
function todoPrompt() {
  const t = lesson && lesson.todo;
  if (!t || !t.items.length) return '\nLESSON TO-DO LIST: none yet (start one, see THE LESSON TO-DO LIST).\n';
  const mark = { todo: '[ ]', doing: '[doing]', done: '[done]', dropped: '[dropped]' };
  const left = t.items.filter(x => x.s === 'todo' || x.s === 'doing').length;
  if (t.awaitGo) return `\nLESSON TO-DO LIST, WAITING FOR THE LEARNER'S GO-AHEAD (the outline you showed; nothing of it is taught yet):\nGoal: ${t.goal || '(not set)'}\n${t.items.map((x, i) => `${i + 1}. [ ] ${x.task}`).join('\n')}\nIf this message gives the go-ahead for THIS outline (yes, go ahead, continue, start, sounds good, teach task N, or the like, said about the plan, not "go on" with some other answer), plan ${t.asCourse ? '"course" (it is a course: teach chapter 1)' : '"deep"'} with "go": true and these same tasks as "parts", in this order, and teach. If it changes the outline, answer with a revised "outline". Anything else: answer it, and the outline keeps waiting.\n`;
  return `\n${t.course ? 'COURSE' : 'LESSON'} TO-DO LIST (your plan for this ${t.course ? 'course: its tasks are its chapters, one per answer' : 'lesson'}; ${left ? `${left} task${left > 1 ? 's' : ''} still to teach` : 'no task left to teach'}):\nGoal: ${t.goal || '(not set)'}\n${t.items.map((x, i) => `${i + 1}. ${mark[x.s]} ${x.task}`).join('\n')}\n`;
}

// the checklist in the chat; an unfinished task can be clicked to have it taught now. Its header folds it away (▾/▸ on
// the right, like the Questions panel), and that choice is remembered
let todoOpen = true; try { todoOpen = localStorage.getItem('wbt.todoOpen') !== '0'; } catch {}
function renderTodo() {
  const el = document.getElementById('todoPanel'); if (!el) return;
  const t = lesson && lesson.todo;
  if (!t || !t.items.length) { el.hidden = true; el.replaceChildren(); return; }
  el.hidden = false;
  const head = document.createElement('button'); head.type = 'button'; head.className = 'todoGoal';
  head.setAttribute('aria-expanded', String(todoOpen)); head.title = `${todoOpen ? 'Hide' : 'Show'} the plan`;
  const done = t.items.filter(x => x.s === 'done').length, all = t.items.filter(x => x.s !== 'dropped').length;
  const doing = t.items.find(x => x.s === 'doing');
  const label = document.createElement('span'); label.className = 'todoLabel';
  // folded: the task being taught still shows in the header
  label.textContent = t.awaitGo ? `Plan · waiting for your go-ahead · ${t.goal || ''}` : `${t.course ? 'Course' : 'Plan'} · ${done}/${all} · ${todoOpen || !doing ? t.goal || '' : '▶ ' + doing.task}`;
  const caret = document.createElement('span'); caret.className = 'todoCaret'; caret.textContent = todoOpen ? '▾' : '▸'; caret.setAttribute('aria-hidden', 'true');
  head.append(label, caret);
  head.onclick = () => { todoOpen = !todoOpen; try { localStorage.setItem('wbt.todoOpen', todoOpen ? '1' : '0'); } catch {} renderTodo(); el.querySelector('.todoGoal').focus(); };   // the new header keeps the keyboard focus
  if (!todoOpen) { el.replaceChildren(head); return; }
  const list = document.createElement('ol'); list.className = 'todoList';
  t.items.forEach((x, i) => {
    const li = document.createElement('li'); li.className = 'todo-' + x.s;
    li.textContent = `${{ todo: '○', doing: '▶', done: '✓', dropped: '–' }[x.s]} ${x.task}`;
    if (x.s === 'todo') { li.tabIndex = 0; li.title = 'Teach this now'; li.onclick = li.onkeydown = e => { if (e.type === 'keydown' && e.key !== 'Enter') return; ask(`Teach task ${i + 1} of the plan now: ${x.task}`, liveBusy() || isPaused() ? 'steer' : 'fork'); }; }
    list.appendChild(li);
  });
  el.replaceChildren(head, list);
}

// a lesson saved before the to-do list kept its deep/course parts as lesson.outline: they become its list
function todoFromOutline(L) {
  const o = L && L.outline; if (!o) return;
  delete L.outline;
  if ((L.todo && !o.course) || !Array.isArray(o.parts) || !o.parts.length) return;   // a course's chapters win over a list kept beside them
  L.todo = { goal: (L.todo && L.todo.goal) || clip(String(o.parts[0]), 140), items: o.parts.map((x, i) => ({ task: clip(String(x), 90), s: i < (Number(o.done) || 0) ? 'done' : 'todo' })), id: (L.todo && L.todo.id) || Date.now().toString(36), by: null, course: o.course || undefined, parts: o.parts.map(String) };   // the same id: marks saved for the list still apply
}
