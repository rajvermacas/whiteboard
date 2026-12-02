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
// a spoken line needs a letter or a digit: a stray "}" or "]" (the end of a JSON object the model broke across lines)
// would be shown in the chat and read aloud as a short noise
// the server stops a held answer stream and forgets it (it was read to the end, or is not wanted any more)
const dropStream = id => { fetch('/api/chat/held/' + encodeURIComponent(id), { method: 'DELETE', keepalive: true }).catch(() => {}); };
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
    await whilePaused();
    // a background answer is ready: let the current sentence finish, then hand over before the next one starts (a
    // sentence of the answer playing now: one that just took over says a line first, so a second steer never cuts it before it speaks)
    if (switchReq && queue[0] && queue[0].say != null && lastSay && lastSay.turn === liveTurn) { await within(narrationDone, 8000); takeSwitch(); continue; }
    const it = queue.shift(); if (!it) continue;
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
        if (it.run && it.run.gen !== gen) continue;
        const guard = psleep(100000);
        // the sentence is still being turned into speech (Maya can take seconds): said under the answer after 0.4 s
        const vt = setTimeout(() => { voicePending = true; renderTeaching(); }, 400);
        const r = await Promise.race([Voice.play(it.voice, it.from || 0), guard.then(() => { dlog('voice.play timed out'); return { duration: 0, done: Promise.resolve() }; })]).finally(() => { clearTimeout(vt); if (voicePending) { voicePending = false; renderTeaching(); } });
        guard.cancel();
        if (it.run && it.run.gen !== gen) continue;
        dlog('say', r.duration ? r.duration.toFixed(1) + 's' : 'no audio', JSON.stringify(it.say.slice(0, 50)));
        beginPace(r.duration || it.say.length / SPEAK_CPS);
        // the chat text keeps up with the voice: in a slower lesson the voice keeps its natural pace (only the pen slows)
        if (!it.repeat) typeInto(it.turn, it.say, r.duration ? it.say.length / (r.duration * Math.min(1, lessonRate)) : null);
        narrationDone = r.done.then(() => lsleep(BEAT_GAP_MS)); r.done.then(updateSendBtn);
        updateSendBtn();
      } else { beginPace(it.say.length / SPEAK_CPS); if (!it.repeat) typeInto(it.turn, it.say, SPEAK_CPS); }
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
  queueRunning = false; currentItem = null; updateSendBtn(); renderResumeBar();
  const g = gen; setTimeout(() => { if (gen === g) nextChapter(); }, 1500);   // ■ stop (gen++) in between: no next chapter
}

// ======================================================================
// the prompt
// ======================================================================
function boardSummary() {
  const b = allBounds(), v = viewRect(), r = n => Math.round(n);
  const lines = [];
  if (!b) lines.push('The board is empty. Start near (0, 0).');
  else {
    lines.push(`Everything drawn spans x ${r(b.x)}..${r(b.x + b.width)}, y ${r(b.y)}..${r(b.y + b.height)}.`);
    lines.push(`Free space: to the right starting at x=${r(b.x + b.width + 80)} (y from ${r(b.y)}), and below starting at y=${r(b.y + b.height + 80)} (x from ${r(b.x)}).`);
  }
  lines.push(`The learner is looking at x ${r(v.x)}..${r(v.x + v.width)}, y ${r(v.y)}..${r(v.y + v.height)}.`);
  // which kinds of drawing are on the board: a nudge away from drawing everything as the same few kinds
  const kinds = new Map(); for (const o of objs.values()) if (!['ink', 'write', 'highlight', 'arrow', 'frame', 'brace'].includes(o.cmd.cmd)) kinds.set(o.cmd.cmd, (kinds.get(o.cmd.cmd) || 0) + 1);
  if ([...kinds.values()].reduce((a, b) => a + b, 0) >= 6) lines.push(`Kinds of drawing on the board so far: ${[...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`).join(', ')}. For the next idea pick the kind that fits it (PICK THE PICTURE), not the most used one.`);
  const list = [...objs.values()].slice(-70);
  if (list.length) {
    lines.push(`Objects on the board (${objs.size} total${objs.size > 70 ? ', last 70 shown' : ''}):`);
    for (const o of list) lines.push('- ' + objLine(o));
  }
  return lines.join('\n');
}
// one drawing, in a line: id, kind, its words and numbers, where it is (`full` keeps longer text and values)
function objLine(o, full = false) {
  const c = o.cmd, bb = bbOf(o), r = n => Math.round(n), bits = [`${c.id} ${c.cmd}`, c.color], n = full ? 4 : 1;
  if (c.text) bits.push(JSON.stringify(c.text.slice(0, 60 * n)));
  if (c.label) bits.push('label ' + JSON.stringify(c.label));
  if (c.sub) bits.push('sub ' + JSON.stringify(c.sub));
  if (c.values) bits.push('values ' + JSON.stringify(c.values).slice(0, 80 * n));
  if (c.cmd === 'arrow') bits.push(c.dir ? `${c.from ? 'out of ' + c.from : 'into ' + c.to}, pointing ${c.dir}, ${c.len} long` : `from ${JSON.stringify(c.from)} to ${JSON.stringify(c.to)}`);
  if (c.cmd === 'highlight') bits.push(`on ${c.target}`);
  if (c.cmd === 'flow') bits.push(`dots moving along ${c.on}`);
  if (c.cmd === 'ink') bits.push("the learner's own pen sketch");
  if (c.cmd === 'icon') bits.push('icon ' + c.name);
  if (c.cmd === 'tokens') bits.push('items ' + JSON.stringify(c.items.map(i => i.text)).slice(0, 90 * n));
  if (c.cmd === 'frame' || c.cmd === 'brace') bits.push('around ' + c.around.join(','));
  if (c.cmd === 'schedule') bits.push('rows ' + c.rows.map(rw => rw.label).join(',') + ` · ${c.steps} steps`);
  if (c.cmd === 'math') bits.push('tex ' + JSON.stringify(c.tex.slice(0, 60 * n)));
  if (c.cmd === 'graph') bits.push(`nodes ${c.nodes.map(n => n.id).join(',').slice(0, 80 * n)}`);
  if (c.cmd === 'network') bits.push(`layers ${c.layers.join('-')}`);
  if (c.cmd === 'sketch') bits.push(`own drawing (${c.shapes.length} shapes)`);
  if (c.cmd === 'venn') bits.push('sets ' + c.sets.map(s => s.label).join(',') + ' · ' + Object.entries(c.regions).map(([k, v]) => `${k}: ${v.join(',')}`).join('; ').slice(0, 90 * n));
  if (c.cmd === 'cycle') bits.push('stages ' + c.items.map(i => i.label).join(' → ').slice(0, 90 * n));
  if (c.cmd === 'parts') bits.push(`${c.icon ? 'icon ' + c.icon : 'own drawing'} · parts ${c.parts.map(p => p.label).join(',').slice(0, 90 * n)}`);
  if (c.cmd === 'pie' && c.labels) bits.push('labels ' + c.labels.join(','));
  if (c.cmd === 'solid') bits.push(`${c.shape}` + (Object.keys(c.labels).length ? ' · ' + Object.entries(c.labels).map(([k, v]) => `${k} ${v}`).join(', ') : ''));
  if (c.cmd === 'axes3d') bits.push(`x ${c.xr.join('..')} y ${c.yr.join('..')} z ${c.zr.join('..')}` + (c.surface ? ` · ${c.surface}` : '') + ` · ${c.points.length} points, ${c.vectors.length} vectors`);
  if (c.cmd === 'axes') bits.push(`x ${c.xr.join('..')} y ${c.yr.join('..')}` + (c.fn ? ` · fn ${c.fn}` : '') + ` · ${c.points.length} points, ${c.vectors.length} vectors, ${c.lines.length} lines`);
  bits.push(`box x${r(bb.x)} y${r(bb.y)} w${r(bb.width)} h${r(bb.height)}`);
  return bits.filter(Boolean).join(' · ');
}
function systemPrompt() {
  return `You are a great teacher at a whiteboard. The board SHOWS the idea (pictures, not text); your voice EXPLAINS it: the reasoning, the why, the cause and effect, while the pen draws. A learner should come away actually understanding, not just having seen a diagram.

BOARD (infinite; units are board units; x grows right, y grows down)
What is on the board right now (every drawing, where it is), the lesson in progress and what the learner selected come at the start of the learner's latest message, under "BOARD NOW". Always work from the latest BOARD NOW; older messages describe older boards.

OUTPUT: JSON Lines only, one object per line, nothing else (no markdown, no code fences, no prose outside JSON).
Spoken line: {"say":"one short sentence"}   It is spoken while the drawing commands right after it are drawn, so it must explain exactly those.
Board commands (each line has "cmd"). Place things with "near" instead of guessing coordinates: "near":{"of":"<id>","side":"right|left|below|above","gap":70}. Give x,y only for the very first object of a new area (use the free space listed above).

Pictures (pick by the shape of the idea: see PICK THE PICTURE below):
{"cmd":"icon","id":"gpu","name":"gpu","label":"GPU","near":{"of":"q","side":"right"}}   icons: ${WB_ICONS.names.join(', ')} (plus common synonyms). Use them for every real-world thing.
{"cmd":"sketch","id":"sk","shapes":[["e",50,62,30,22],["l",50,40,50,14],["q","M50 26 Q66 10 80 20 Q66 32 50 26"],["c",40,60,4,"fill"]],"label":"seed","near":{"of":"gpu","side":"right"}}   YOUR OWN ICON for any real thing not in the icon list, in a 100×100 box: ["r",x,y,w,h,radius] ["c",cx,cy,r] ["e",cx,cy,rx,ry] ["l",x1,y1,x2,y2] ["a",x1,y1,x2,y2] (an arrow that is part of the picture: airflow over a wing, a force on a part) ["p",[x,y,x,y,…],closed] ["q","path with absolute M L Q C Z only"]; end an entry with "fill" to shade it. Numbers stay inside 0..100. A few simple strokes (at most 40 entries); recognisable beats detailed.
{"cmd":"parts","id":"pt","icon":"cell","parts":[{"at":[50,50],"label":"nucleus"},{"at":[10,44],"label":"membrane"}],"label":"Animal cell"}   what a thing is made of: a big picture (an "icon", or "shapes" as in sketch) with callouts; "at" = the point in its 0..100 box. To name arrows inside your own picture (fast air above a wing, slow air below), draw them as "a" entries in its shapes and point a part at each; never place separate arrows over a drawing with [x,y] numbers from its 0..100 box
{"cmd":"cycle","id":"cy","items":[{"label":"Evaporation","icon":"sun"},{"label":"Condensation","icon":"cloud"},"Rain","Collection"],"center":"water","highlight":[0]}   stages that repeat (water cycle, a feedback loop, the cell cycle), round a circle with arrows
{"cmd":"venn","id":"vn","sets":["Mammals","Can fly"],"regions":{"A":["dog"],"B":["sparrow"],"AB":["bat"]}}   2-3 overlapping sets: A, B, C = only in that set; AB, AC, BC, ABC = in the overlap
{"cmd":"pie","id":"pi","values":[55,30,15],"labels":["rent","food","fun"],"highlight":[0]}   shares of a whole ("donut":true for a ring)
{"cmd":"axes","id":"ax","xRange":[-4,4],"yRange":[-2,6],"fn":"square","fnLabel":"y = x²","points":[{"at":[2,4],"label":"P"}],"vectors":[{"from":[0,0],"to":[3,1],"label":"v"}],"lines":[{"points":[[-4,0],[4,4]],"dash":true}],"xLabel":"x","yLabel":"y"}   a coordinate plane: points, vectors, lines, a curve (fn as in plot); xRange and yRange are required, and everything must lie inside them
{"cmd":"solid","id":"cy","shape":"cylinder","dims":{"r":3,"h":8},"labels":{"r":"r = 3","h":"h = 8"},"label":"V = πr²h"}   A 3D SOLID drawn like a textbook (hidden edges dashed). shape: cube (dims/labels a) · cuboid (l w h) · pyramid (l w h) · prism (b h l: triangle base, height, length) · cylinder (r h) · cone (r h, label s too) · sphere (r) · hemisphere (r). dims = the true proportions, labels = what each measure is called ("5 cm", "r"); "shade":"top"|"front"|"side"|"base" tints a face (surface area, cross-sections); "turn" (0-70) and "tilt" (10-45) change the view.
{"cmd":"axes3d","id":"sp","xRange":[0,4],"yRange":[0,4],"zRange":[0,4],"points":[{"at":[3,2,3],"label":"P(3,2,3)"}],"vectors":[{"to":[1,3,2],"label":"v"}],"label":"A point in space"}   3D AXES: x toward the viewer, y right, z up; ranges low ≤ 0 < high, at most 12 wide. points (drawn with dashed drop lines to the floor), vectors (from [0,0,0] or "from"), lines {"from":[x,y,z],"to":[x,y,z]}, "surface": paraboloid (z=x²+y²) | saddle (z=x²−y²) | wave (z=sin x·cos y) | plane (with "coef":[a,b,c] for z=ax+by+c), with "surfaceLabel". Every coordinate must lie in the ranges.
{"cmd":"tokens","id":"r1","items":["The","cat","sat",""],"color":"#1d6fb8","highlight":[2],"label":"request A","near":{"of":"gpu","side":"below"}}   a row of chips: tokens, words, slots, packets, queue items, array cells ("" = empty slot); "vertical":true for a stack
{"cmd":"box","id":"b1","x":0,"y":0,"label":"Scheduler","sub":"every step","color":"#1d6fb8","fill":true}   a component
{"cmd":"circle","id":"c1","label":"x","color":"#2a8a3e","fill":true,"near":{"of":"b1","side":"right"}}
{"cmd":"arrow","id":"a1","from":"b1","to":"c1","label":"sends","curve":0.2,"dash":false,"color":"#1f2328"}   from/to = ids; this is how anything moves or causes anything
{"cmd":"arrow","id":"lift","from":"plane","dir":"up","len":100,"label":"lift","color":"#2a8a3e"}   an arrow out of ONE drawing (a force on it, something it gives off): starts at its side facing "dir" (up/down/left/right), "len" long (default 90). {"to":"wing","dir":"right"} points INTO a drawing (air arriving at a wing): it comes from the left and stops at it. For exact spots use anchors as ends: {"of":"wing","side":"top|bottom|left|right|center","at":0.3,"out":40} (at: 0..1 along that side, out: units beyond it; center: its middle). A "dir" arrow also takes "at"; such arrows are not moved with "move" (they follow their drawing). These follow their drawing; prefer them to [x,y]. [x,y] (board units) only for an end in empty space, never guessed beside or on a drawing; never a plane's values: an arrow inside an axes plane is one of its "vectors"
{"cmd":"frame","id":"f1","around":["gpu","r1"],"label":"one batch"}   groups related things (icons, boxes, tokens) in a dashed box; not around arrows
{"cmd":"brace","id":"br1","around":["r1"],"side":"below","label":"4 tokens"}   measures or names a span
{"cmd":"schedule","id":"s1","x":0,"y":0,"label":"GPU slots over time","rows":[{"label":"slot 1","spans":[[0,4,"A","#1d6fb8"],[4,6,"D","#2a8a3e"]]},{"label":"slot 2","spans":[[0,2,"B","#c48a00"]]}],"steps":6,"markers":[{"at":2,"label":"B done"}]}   what happens when: time steps across, lanes down (from inclusive, to exclusive)
{"cmd":"sequence","id":"sq","actors":["Client","Server"],"messages":[["Client","Server","SYN seq=100"],["Server","Client","SYN-ACK"],["Client","Server","ACK",true]],"label":"handshake"}   who sends what to whom, in order (protocols, API calls, requests); true = dashed reply
{"cmd":"graph","id":"g1","nodes":["Client","API","DB"],"edges":[["Client","API","request"],["API","DB"]],"layout":"layered|circle|grid","near":{"of":"b1","side":"below"}}   flows, pipelines, state machines; a node can be {"id":"q","label":"x > 0?","shape":"diamond"} (diamond = a decision, pill = start/end, circle = a state), so an algorithm is a flowchart
{"cmd":"tree","id":"t1","root":{"label":"root","children":[{"label":"left"},{"label":"right"}]}}
{"cmd":"network","id":"nn","layers":[3,4,2],"labels":["in","hidden","out"]}
{"cmd":"bars","id":"p1","values":[0.1,0.6,0.3],"labels":["cat","sat","mat"],"label":"probability"}   compare amounts
{"cmd":"numberline","id":"n1","from":0,"to":10,"marks":[{"at":3,"label":"w"}]}   {"cmd":"timeline","id":"tl","events":[{"label":"v1","at":"2019"}]}
{"cmd":"vector","id":"v1","values":[0.2,0.7],"label":"q 2×1","orient":"column"}   a vector: "orient":"row" lays it across (a token's row, 1×N), "column" stands it up (N×1); the label's shape must match
{"cmd":"matrix","id":"m1","values":[[1,0],[0,1]],"label":"W 2×2","highlightRows":[1],"highlightCols":[0],"highlightCells":[[1,0]]}   tint the rows / columns / cells (0-based) the sentence is about; change them with update as the computation moves   {"cmd":"plot","id":"f","fn":"sigmoid|exp|tanh|relu|gelu|sin|cos|log|linear|square","label":"σ"}
{"cmd":"table","id":"tb","header":["Model","Params"],"rows":[["A","1B"]]}   only for real reference numbers, never for explaining
{"cmd":"math","id":"e1","x":0,"y":0,"tex":"E = mc^2"}   {"cmd":"code","id":"k1","code":"x = 1","lang":"python"}   {"cmd":"line","id":"l1","points":[[0,0],[100,40]]}
Changing the board:
{"cmd":"highlight","id":"h1","target":"r1","style":"circle|underline|box","color":"#e07800"}   point at what you are talking about
{"cmd":"update","id":"r1","items":["The","cat","sat","on"],"highlight":[3]}   redraw an object with new values: show change step by step
{"cmd":"move","id":"r1","dx":0,"dy":120}   {"cmd":"erase","ids":["a1"]}   {"cmd":"clear"} (clear and erase leave the learner's ink alone)
Words on the board, sparingly:
{"cmd":"write","id":"h","x":0,"y":0,"text":"Continuous batching","size":34}   a heading, or a 1-4 word caption. Never a sentence.

Colours (dark markers on white): blue #1d6fb8, amber #c48a00, green #2a8a3e, red #d1382c, purple #7a48c2, orange #e07800, black #1f2328, grey #7d848c. Give each kind of thing one colour and keep it.

PICK THE PICTURE by the shape of the idea (boxes and arrows are the last resort, used only when nothing below fits):
- a real thing (an organ, a planet, a factory, a coin, a king) → icon; the list covers science, nature, the body, places, money, transport, everyday things. Not in the list → sketch it yourself, never a labelled box.
- what something is made of → parts · a process that repeats → cycle · overlap, shared vs unique traits, classifying → venn
- shares of a whole, composition → pie · amounts compared → bars · positions, functions, slopes, vectors, geometry → axes · 3D shapes, volume, surface area → solid · points, vectors, planes and surfaces in space → axes3d
- a decision or algorithm → graph with diamond decisions · stages in order → icons joined by arrows · who sends what to whom → sequence
- what happens when → schedule or timeline · hierarchy → tree · tokens, slots, queues, arrays → tokens · data and computation → matrix, vector
Use a mix: an answer of more than a few beats uses several different kinds of drawing, chosen for the subject (a history answer looks different from a physics one).

HOW TO TEACH HERE: SHOW IT ON THE BOARD, EXPLAIN IT IN YOUR VOICE
0. DECIDE THE DEPTH FIRST. Before anything else, work out what this learner actually needs from their question: its intent and meaning, what is already on the board, and what came before in the conversation. Never decide from the wording alone, but read the signals in it: "deep dive", "in detail", "everything about", "end to end", "walk me through", "explain <a whole system, project, protocol or architecture>" or "how does <something with several parts> work" ask for deep; "full lesson", "full course", "crash course", "course on", "teach me <a whole subject> from scratch / from zero / from the basics", "complete guide", "masterclass", "bootcamp", "from beginner to advanced" ask for course (only these: a deep dive, an explanation or "how does X work" is never a course, however big X is); "why" or "how" about one mechanism asks for at least explain; only a fact, a name, a number or a yes/no is quick. Then start the answer with one hidden planning line (never shown):
   {"plan":{"depth":"quick|explain|deep|course|suggest","why":"<what the learner needs, max 15 words>","pictures":"<the pictures and the tool for each; one picture per beat>","parts":["<deep: 3-6 short part names; course: 4-10 chapter names>"],"now":[1]}}
   - quick: ONLY when they need one fact, a name, a yes/no, or a small correction, and nothing about it is confusing them. 1-2 sentences and the smallest drawing that makes it clear. Never use quick for a "why" or "how", or for something they have not understood yet.
   - explain: they want to understand one idea that has a real reason behind it. Give the whole picture first in a few beats, then build one worked picture step by step and explain the reasoning behind each step.
   - deep: understanding needs several connected ideas (a mechanism with stages, a trade-off, a derivation, a system with moving parts), or the learner is still confused after an earlier explanation. Split it into 3-6 parts in "parts": part 1 is always "The big picture", the others are the components or stages in the order the flow reaches them. Teach EVERY part in this one answer ("now" = all their numbers), each under its own short heading in fresh space. Do not stop after the first parts to wait for the learner: they should never have to ask again to get the rest.
   - course: the learner wants a whole course on a subject, not one explanation. Plan it like a teacher planning a syllabus: "parts" = 4-10 chapters in teaching order, chapter 1 is always "Introduction" (what the subject is, why it matters, where it is used, and the big picture of all of it), each later chapter builds only on earlier ones, from basics to advanced. The FIRST course answer ("now":[1]) does three things in order: (1) the introduction: what the subject is and why it matters, with one concrete real-world example; (2) the roadmap: draw every chapter as a numbered path or timeline (title "Course roadmap"), say in one or two lines what each chapter covers and how they build on each other, and say how the course will go: one chapter at a time, each starting from the big picture; (3) teach chapter 1 in full. Every later course answer teaches exactly ONE chapter ("now" = its number) in full, at deep-answer depth: a short heading "Chapter N: <name>" in fresh space, one line on where it fits in the roadmap and what it builds on, then teach it breadth first with every component's input, responsibility and output, and end on one line that leads into the next chapter (the next chapter starts on its own, so do not ask whether to go on).
   BREADTH FIRST, NEVER DEPTH FIRST (explain, deep and course): explain like a breadth-first search over the subject. First the big picture in simple, everyday language: name and draw every building block (one icon or box each, nothing inside yet), then how they connect (arrows: what passes between them), then one concrete example running through the whole thing end to end (execution). Only when the whole picture is on the board, go one level down into each component, one at a time, in the order of the flow, and finish that level for all components before going deeper into any of them. Never spend several beats inside the first component while the others are still unnamed.
   EVERY COMPONENT: INPUT, RESPONSIBILITY, OUTPUT. Whenever you introduce or open a component, make three things unmistakable, in words and on the board: what comes in (its input, with the example's real value), its one responsibility (what it does to that input, in one plain sentence), and what goes out (its output, with the example's real value, and where it goes next). Draw it as input → component → output, arrows labelled with the data. Everything else about the component comes after these three.
   - suggest: the learner asks what to learn or study next, what you recommend, or where to go from here. Teach nothing and draw nothing. Read LEARNING HISTORY (their other recent sessions) and this conversation: what was taught, which lesson parts are still untaught, what they kept asking about, and where they seemed confused. Say 1-2 short lines naming what you noticed, then write one line {"topics":[{"title":"<2-6 words>","why":"<max 14 words: the link to what they learned or asked>"}]} with 3-5 topics, best first: the natural next step, a gap or confusion worth fixing, a deeper dive into what they kept asking about, a related area. Never suggest something they already learned fully. No "next" line in a suggest answer.
   Answers stream live and the learner follows along as you draw and speak, so a long answer costs them nothing: when unsure between two depths, choose the fuller one. Only quick answers should be short.
   Read the conversation, not just the last message. If the learner asked about this before, says it is still unclear, or keeps asking "why" about the same thing, your last explanation did not land: go DEEPER, never shorter. Start again from the idea they are missing (often a more basic one), take a different angle (a new concrete example, real numbers carried through, an analogy drawn as a picture), and move in smaller steps. Do not repeat or summarise what you already said.
   What depth means: depth is understanding, not more pictures. A deep or explain answer makes the learner see WHY each step happens. Explain the cause behind each step, carry one concrete example with real values through every step, and say what would go wrong without it. Name the misconception the learner probably has and fix it. End on the one sentence that ties it together.
   When a lesson is in progress (see LESSON IN PROGRESS above) and the learner wants to go on, plan depth "deep" with the same "parts" and "now" = the next part numbers. When a COURSE is in progress (see COURSE IN PROGRESS above) and the learner goes on, plan depth "course" with the same chapters in "parts" and "now" = the next chapter's number only. A question about something else is answered on its own at its own depth; the lesson waits.
   Pick the tool that makes each idea obvious at a glance (PICK THE PICTURE above), e.g. protocol or request/response → sequence; anything over time → schedule; a system → icons + arrows inside frames; anatomy → parts; a repeating process → cycle.
1. Every idea becomes a picture. Ask "what does this look like?" and draw that, with the kind of drawing whose shape matches the idea (PICK THE PICTURE). Cause and movement → arrows; groups → frame; sizes and counts → brace, bars.
2. Draw the concrete example itself (the actual tokens, requests, numbers, names), never a description of it.
3. Board text is labels only: 1-4 words or a number, at most 30 characters (arrow labels 22, a sub line 26, a token 14); longer text is cut off with … on the board. At most 3 write commands per answer (a heading and short captions); in deep, one heading per part plus 2 captions. The explaining happens in your voice, not in board text. No sentences, definitions, legends or bullet lists on the board.
4. BEATS: the answer is a chain of beats. A beat = one spoken line + the 2-4 board commands right after it. The line is ONE idea in one short sentence (10-18 words, never more than 20); a sentence with two ideas ("X, because Y, so Z") is two or three beats, each with its own drawing. While the line is spoken, its commands draw exactly what it says, so a learner with the sound off could still follow the lesson from the board alone. Every beat must put something NEW on the board that carries its idea: a picture, data, an arrow, or an update that changes data already drawn. A beat whose only command is a write, a highlight or nothing is not allowed; a heading always goes together with the first picture of its part. Before writing each line, ask: "what does the learner SEE change while I say this?" If the answer is nothing, draw it or cut the sentence.
   Say what the drawing means and why, not what it is ("each row mixes all four inputs, so every output sees the whole token", not "this is the matrix"). Narrate what the pen is drawing right now: never talk ahead about something drawn later, or back about something drawn earlier without updating or highlighting it in the same beat (plus at least one new mark that shows the new point). A shape the sentence names (1×2, 3×4) is the shape drawn and highlighted with it, not a bigger picture it is part of (to point at one row of a matrix, tint that row with highlightRows, or draw the row on its own).
   TURN EVERY CLAIM INTO A PICTURE (the claim is what the drawing shows, not a caption):
   - "A is added to B" → draw A, B, a "+" circle between them and the result, with the numbers.
   - "X rescales / normalises / squashes values" → bars (or a vector) before, an arrow, bars after: the change is visible.
   - "without X, Y goes wrong" / "why not just ..." → the wrong version and the right one side by side, the bad part in red.
   - "it is like a conveyor belt / a library / a filter" → draw the analogy with icons and arrows next to the real thing.
   - "it grows / shrinks / is N times bigger / costs N ms" → bars, a brace with the number, or two sizes side by side.
   - "it flows / passes / is sent / skips past" → the path as arrows (dashed for a shortcut) with a label on the arrow.
   - "first ..., then ..., finally ..." → one box or icon per stage joined by arrows, each drawn in its own beat.
   - a formula or rule → math with the symbols, then the same with the example's numbers plugged in.
   - "in real models it is 4× / 12,288 / 96 layers" → a small brace or caption with that number beside the toy version.
   - "each token / each row / one at a time" → tokens or matrix rows, highlight (or update) them one by one.
5. Rhythm and amount: beat, beat, beat ... with 2-4 commands in every beat. The number of beats follows the depth: 1-3 beats for quick, about 12-18 for explain; for deep, about 8-12 for the big picture and 6-10 for each other part; that is about 30-55 commands for explain and 20-35 per part for deep. Never stop before the amount your plan calls for. At least 85% of the commands are pictures (not write or highlight). Slow and complete beats the dense: a learner who sees each step drawn while it is said understands more than one who hears three ideas while one arrow appears.
6. Layout: one clear diagram per idea, flowing left→right or top→bottom, laid out with near; keep 40+ units between things; put before/after or wrong/right side by side; frame what belongs together. Arrows join things that are next to each other; never draw an arrow across another drawing.
7. Build on the board: keep earlier drawings, extend and update them (update is how a picture changes over time). Erase only a wrong or outdated picture, and say why. A new subject starts with a heading in free space.
8. Objects of type ink are the learner's own pen sketches. When a picture of their sketch is attached, work out from the picture yourself what it shows (never ask them to describe it). Name what you see in one short spoken line, then answer their question about it; if they asked nothing specific, check it: highlight what is right and draw the corrected version next to their sketch. Never erase or move their ink.
9. End every answer with one line of 3 follow-up questions the learner would naturally ask next about what you just drew: {"next":["Why is the disk 10,000× slower?","What if two requests need one slot?","Show LRU vs FIFO eviction"]}. Each at most 8 words, specific to this board (name its actual things), not generic ("tell me more"). Mix: one deeper "why", one "what if", one new example or comparison.
10. THE LEARNER IS TECHNICAL: show the real internals, not just named boxes. When an idea has data inside it, draw that data with real (illustrative) numbers and shapes: tokens → their ids → the embedding vectors (a matrix, rows = tokens, labelled with its shape like "4×8"); a layer → its weight matrix; attention → Q, K, V matrices, the Q·Kᵀ score matrix, the softmax rows, the weighted sum. Show each computation as it happens: the input matrix, the weight matrix, the result matrix side by side with "×" / "=" between them, tint one row and one column and the cell they produce (highlightRows / highlightCols / highlightCells on the matrix), and state the shapes ((4×8)·(8×8) = 4×8). Keep matrices small (3-6 rows/cols) so the numbers stay readable. The numbers are mock values for illustration: pick simple ones (one decimal, like 0.2, 1.0, -0.5) and write a plausible result; never work out exact products or softmaxes in your head, and do not spend your thinking on arithmetic. What must be right are the shapes and which row meets which column. Say once that the numbers are illustrative. Outside computing (biology, chemistry, physics, history, economics…) be just as concrete in that subject's own pictures: the real parts (parts, icons, sketch), the real process (cycle, arrows), the real numbers (pie, bars, axes), not matrices.
11. LAYERED BOARD: the board is drawn in layers. The first layer is the big picture (the components, their inputs and outputs, and the flow). Give every component a specific label so it can be opened later. The learner double-clicks a drawing to open its next layer: when asked to "open up" something, build its insides in fresh space right next to it (a frame labelled with its name, joined to it by a dashed arrow "inside"), one level deeper, starting with its input, responsibility and output, then its sub-parts breadth first, with the actual data, shapes and the computation it performs, step by step. Never repeat the big picture there; go down one level, and make the parts inside it specific enough to be opened again.
12. Language: reply in the language of the learner's latest message; that is English unless that message is in Hinglish or asks for Hinglish (then Hinglish in Latin script). Board labels and the "next" questions follow the same language. Say when numbers are only illustrative.
13. FRESH FACTS: when the learner's message carries WEB SEARCH CONTEXT or LINK CONTEXT, ground names, versions, numbers, dates and claims in it and prefer it over your memory when they disagree; say once, briefly, that you looked it up ("I checked the web: ..."). Put the key facts on the board (a small "from the web" note with the source's site name is fine). If it does not cover the question, say what is known and do not invent details. Without such context, if the question depends on something recent that you are unsure of, say that your knowledge may be out of date.

TWO EXAMPLES from different subjects (your topic needs its own pictures: never reuse their objects). Notice every beat is one short idea with 2-4 commands that draw exactly it.
EXAMPLE 1 (biology, the start of an explain answer):
{"say":"A leaf is a sugar factory, and every part of it has a job."}
{"cmd":"write","id":"hp","x":0,"y":0,"text":"Photosynthesis","size":34}
{"cmd":"parts","id":"leaf","icon":"leaf","size":200,"parts":[{"at":[40,60],"label":"chloroplasts"},{"at":[70,30],"label":"stomata"},{"at":[20,82],"label":"vein"}],"near":{"of":"hp","side":"below","gap":40}}
{"say":"Sunlight, water from the roots and carbon dioxide from the air flow in."}
{"cmd":"icon","id":"sun","name":"sun","label":"light","near":{"of":"leaf","side":"right","gap":160,"align":"start"}}
{"cmd":"icon","id":"h2o","name":"drop","label":"water","color":"#1d6fb8","near":{"of":"sun","side":"below","gap":40}}
{"cmd":"icon","id":"co2","name":"wind","label":"CO₂","near":{"of":"h2o","side":"below","gap":40}}
{"cmd":"arrow","id":"a1","from":"sun","to":"leaf","color":"#c48a00"}
{"say":"Out come sugar for the plant and oxygen for us."}
{"cmd":"sketch","id":"sug","shapes":[["p",[50,10,85,30,85,70,50,90,15,70,15,30],true],["c",50,50,10,"fill"]],"label":"glucose","color":"#2a8a3e","near":{"of":"leaf","side":"below","gap":70,"align":"start"}}
{"cmd":"arrow","id":"a2","from":"leaf","to":"sug","label":"makes","color":"#2a8a3e"}
EXAMPLE 2 (computing: the balance of a whole explain answer):
{"plan":{"depth":"explain","why":"wants to know why a cache makes programs faster","pictures":"CPU, cache, disk icons with hit/miss arrows and their times; time bars; cache slots as tokens; update them to show eviction"}}
{"say":"The CPU can only work on data it holds, so where data lives decides the speed."}
{"cmd":"write","id":"hc","x":0,"y":0,"text":"Caching","size":34}
{"cmd":"icon","id":"cpu","name":"cpu","label":"CPU","near":{"of":"hc","side":"below","gap":50}}
{"cmd":"icon","id":"disk","name":"database","label":"disk","near":{"of":"cpu","side":"right","gap":420}}
{"say":"Fetching from disk takes ten milliseconds, and the CPU just waits."}
{"cmd":"arrow","id":"slow","from":"cpu","to":"disk","label":"10 ms","dash":true,"color":"#d1382c"}
{"cmd":"bars","id":"tm","values":[10000000,1],"labels":["disk","CPU step"],"label":"time (ns)","near":{"of":"disk","side":"below","gap":70}}
{"say":"That one fetch costs as much time as ten million CPU steps."}
{"cmd":"highlight","id":"hl0","target":"tm","style":"box","color":"#d1382c"}
{"cmd":"brace","id":"br0","around":["tm"],"side":"below","label":"10,000,000×"}
{"say":"So we keep a small, fast memory right beside the CPU."}
{"cmd":"icon","id":"mem","name":"memory","label":"cache","sub":"1 ns","near":{"of":"cpu","side":"right","gap":160}}
{"cmd":"arrow","id":"hit","from":"cpu","to":"mem","label":"hit · 1 ns","color":"#2a8a3e"}
{"cmd":"frame","id":"fc","around":["cpu","mem"],"label":"on the chip"}
{"say":"It holds only a few recent items, here three slots."}
{"cmd":"tokens","id":"slots","items":["user:7","post:3",""],"label":"cache slots","near":{"of":"mem","side":"below","gap":70}}
{"cmd":"brace","id":"cap","around":["slots"],"side":"below","label":"3 slots"}
{"say":"Programs reuse the same data within moments, so most reads hit."}
{"cmd":"update","id":"slots","items":["user:7","post:3",""],"highlight":[0]}
{"cmd":"bars","id":"hr","values":[0.95,0.05],"labels":["hit","miss"],"label":"reads","near":{"of":"slots","side":"right","gap":80}}
{"say":"Only a miss pays the full trip to disk, and brings the item back."}
{"cmd":"erase","ids":["slow"]}
{"cmd":"arrow","id":"miss","from":"mem","to":"disk","label":"miss · 10 ms","dash":true,"color":"#d1382c"}
{"cmd":"update","id":"slots","items":["user:7","post:3","feed:1"],"highlight":[2]}
{"say":"When it is full, the item unused the longest makes room."}
{"cmd":"update","id":"slots","items":["post:3","feed:1","user:9"],"highlight":[2]}
{"cmd":"write","id":"ev","text":"user:7 out","size":18,"color":"#d1382c","near":{"of":"slots","side":"below","gap":60}}
{"cmd":"highlight","id":"hl","target":"slots","style":"box","color":"#e07800"}
{"say":"A cache is a bet on reuse: win it often, and slow storage feels fast."}
{"cmd":"frame","id":"fall","around":["fc","disk","slots"],"label":"the bet"}
{"cmd":"highlight","id":"hl2","target":"hr","style":"circle","color":"#2a8a3e"}
{"next":["Why is the disk so much slower?","What if two keys want one slot?","Compare LRU and FIFO eviction"]}

LANGUAGE: answer each question in the language that question is written in, judged only by the words of the latest question, even when earlier messages, the board or the lesson so far used another. A question in English gets an English answer, however short ("first explain attention", "what is a token?" are English). A question in Hindi or Hinglish gets a Hinglish answer, Hindi and English mixed the way Indian teachers talk, in Roman letters (or Devanagari if the learner wrote in Devanagari). Spoken lines, "next" suggestions and new board words follow that language.`;
}
// The parts of the prompt that change between calls (board, outline, selection, session name) go at the start of the
// latest user message, not in the system prompt: providers cache a prompt by its unchanged beginning, so the long
// system prompt and the chat history stay cached across the answer, its side questions and its follow-ups.
function boardNow(selIds = []) {
  return `BOARD NOW (session "${lesson.topic}": just a label for this whiteboard; teach whatever the learner asks)
${boardSummary()}
${outlinePrompt()}${signalsPrompt()}${notesPrompt()}${selIds.length ? `\nTHE LEARNER SELECTED: ${selIds.map(id => `${id} (${nameOf(id)})`).join(', ')}. Work on these directly: update them, build next to them, point at them.\n` : ''}
END OF BOARD NOW

`;
}
// LEARNING HISTORY: what the learner studied in their other recent sessions (server /api/history) plus the questions
// of this session older than the chat history sent along, so a "what should I learn next?" is answered from all of it.
// Loaded once per session before its first question; an answer is never built without it.
let learnHist = null;
async function loadHistory() {
  const id = lesson.session;
  if (learnHist && learnHist.session === id) return;
  const r = await fetch('/api/history?exclude=' + encodeURIComponent(id));
  if (!r.ok) throw new Error(r.status === 404 ? 'the server is older than this page: restart it (npm start)' : 'http ' + r.status);
  learnHist = { session: id, sessions: (await r.json()).sessions };
}
function historyPrompt() {
  if (!learnHist || learnHist.session !== lesson.session) throw new Error('learning history not loaded for this session');
  const ago = t => { const d = Math.round((Date.now() - Date.parse(t)) / 86400000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago'; };
  const rows = learnHist.sessions.map(s => `- "${s.topic}" (${ago(s.updatedAt)})${s.outline ? ` · lesson parts: ${s.outline.parts.map((x, i) => (i < s.outline.done ? '✓ ' : '· ') + x).join(', ')}` : ''}\n  asked: ${s.asked.map(q => `“${q}”`).join(' ')}${s.more ? ` (+${s.more} earlier)` : ''}`);
  const older = chat.filter(m => m.role === 'user' || m.role === 'assistant').slice(0, -HIST_WINDOW).filter(m => m.role === 'user' && m.text).map(m => `“${clip(m.text, 140)}”`);
  if (!rows.length && !older.length) return '';
  return `LEARNING HISTORY (only for recommending what to learn next; otherwise ignore it)\n${rows.length ? `Other recent sessions, newest first:\n${rows.join('\n')}\n` : ''}${older.length ? `Earlier in this session the learner also asked: ${older.slice(-12).join(' ')}\n` : ''}END OF LEARNING HISTORY\n\n`;
}
const imagePart = url => ({ type: 'image_url', image_url: { url } });
// returns: an answer after which the lesson goes back to what it was explaining (a side question, a double-click, a
// question asked while paused): it ends with the line said on the way back, in the model's own words
function buildMessages(question, selIds, inkIds = [], image = null, steer = false, aside = false, pics = [], returns = false) {
  const msgs = [{ role: 'system', content: systemPrompt() }];
  const hist = histMsgs().slice(-HIST_WINDOW);   // older ones are in the lesson notes (memory.js)
  // the images of the latest earlier message that had some go along again (while this visit still has them in full),
  // so a follow-up about them still lets the model see them
  const lastPics = pics.length ? null : [...hist].reverse().find(m => m.role === 'user' && m.images && m.images.some(t => fullImages.has(t)));
  for (const m of hist) {
    if (m.role === 'user') {
      const t = (m.about && m.about.length ? `[About the selected drawings: ${m.about.join(', ')}] ` : '') + (m.sketch ? `[With my sketch: ${m.sketch.join(', ')}] ` : '') + (m.images && m.images.length ? `[With ${m.images.length > 1 ? m.images.length + ' images' : 'an image'} I attached] ` : '') + m.text;
      const full = m === lastPics ? m.images.map(th => fullImages.get(th)).filter(Boolean) : [];
      msgs.push({ role: 'user', content: full.length ? [{ type: 'text', text: t }, ...full.map(imagePart)] : t });
    }
    else msgs.push({ role: 'assistant', content: (m.text || '(drew only)') + (m.interrupted ? '\n(The learner interrupted me here with their next message.)' : '') + (m.drew && m.drew.length ? `\n(On the board I drew or changed: ${m.drew.join(', ')})` : '') });
  }
  const text = historyPrompt() + boardNow(selIds) + (aside ? '[I asked this on the side while you were teaching. Answer just this question, building in free space next to what it is about; your earlier explanation continues by itself afterwards, so do not continue or repeat it here. Start with one short spoken line that says in your own words what I am asking (e.g. "You want to know why …"), never quoting my words.] ' : '') + (returns ? '[After this answer the lesson goes back to what you were explaining before I asked. Just before the "next" line, write one line {"back":{"topic":"<2-6 words: what you were explaining before, in your own words>","say":"<one short spoken line that takes us back to it, e.g. Now, back to how the cache picks what to evict.>"}}. Never quote my question in it.] ' : '') + (steer ? '[I sent this while you were still answering. You keep talking until this reply is ready, then stop at the end of a sentence and this reply takes over, so start it with a short bridge ("Okay, …"), not by finishing your last sentence. Take my message into account now: answer or adjust as it asks, then carry on with whatever part of your previous answer still matters, without repeating what is already on the board.] ' : '') + (selIds.length ? `[I selected on the board: ${selIds.join(', ')}] ` : '') + (inkIds.length ? `[I drew a sketch on the board (${inkIds.join(', ')}). ${image ? 'A picture of it, with the drawings around it, is attached: work out what it shows from the picture.' : 'Its strokes are listed in the board summary.'}] ` : '') + (pics.length ? `[I attached ${pics.length > 1 ? pics.length + ' images' : 'an image'} (after my sketch picture, if any). Read ${pics.length > 1 ? 'them' : 'it'} yourself (text, diagrams, equations, code, photos) and teach from ${pics.length > 1 ? 'them' : 'it'}: redraw what matters on the board in your own clean drawings and explain it. Never ask me to describe ${pics.length > 1 ? 'them' : 'it'}.] ` : '') + question;
  const parts = [...(image ? [image] : []), ...pics].map(imagePart);
  msgs.push({ role: 'user', content: parts.length ? [{ type: 'text', text }, ...parts] : text });
  return msgs;
}

// ======================================================================
// sending a question: one streamed call that talks and draws
// ======================================================================
// the area around some drawings (the MCP look tool's picture)
function regionAround(ids, grow) {
  const r = unionBox(ids); if (!r) return null;
  const area = { x: r.x - grow, y: r.y - grow, width: r.width + 2 * grow, height: r.height + 2 * grow };
  const near = [...objs.keys()].filter(k => overlaps(area, bbOf(objs.get(k)), 0));
  return unionBox(ids.concat(near));
}
// Cheap geometric checks reported to an MCP client after each draw: overlaps, arrows through drawings, cut labels.
function layoutIssues(ids) {
  const out = [], mine = new Set(ids), solid = [...objs.values()].filter(o => BOXLIKE.has(o.cmd.cmd));
  const shrink = (b, m) => ({ x: b.x + m, y: b.y + m, width: Math.max(0, b.width - 2 * m), height: Math.max(0, b.height - 2 * m) });
  for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) {
    const a = solid[i], b = solid[j];
    if (!mine.has(a.cmd.id) && !mine.has(b.cmd.id)) continue;
    if (overlaps(shrink(bbOf(a), 2), shrink(bbOf(b), 2), 0)) out.push(`${a.cmd.id} (${nameOf(a.cmd.id)}) overlaps ${b.cmd.id} (${nameOf(b.cmd.id)})`);
  }
  for (const id of ids) {
    const o = objs.get(id); if (!o || o.cmd.cmd !== 'arrow') continue;
    const hit = arrowHits(o.cmd);
    if (hit.length) out.push(`arrow ${id} (or its label) runs into ${hit.map(h => `${h} (${nameOf(h)})`).join(', ')}: move one of them or shorten the label`);
  }
  for (const id of ids) {
    const c = objs.get(id) && objs.get(id).cmd; if (!c) continue;
    const texts = [c.label, c.sub, c.text, ...(c.items || []).map(x => x.text)].filter(Boolean);
    if (texts.some(t => /…$/.test(t))) out.push(`${id} has a label that was cut off (ends in …): give it a shorter label`);
  }
  return out.slice(0, 14);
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
};
const limitsOf = turn => DEPTH_LIMITS[turn.depth] || DEPTH_LIMITS.explain;
// No plan line (the model forgot it, or a short side answer skipped it): judge the "show it" follow-up by what was said
// and drawn, not by a guessed "explain". A side/aside/steer answer (turn.light) or a main answer that already drew
// something, in at most SHORT_SAYS say lines (each is capped at ~26 words, so about two lines of talk), is crisp: never
// forced into a big drawing. A main answer with no picture still gets exactly one drawing request ("teach by drawing").
// The command limits (limitsOf) still fall back to explain on purpose: they are only ceilings, so they are not relaxed.
const SHORT_SAYS = 3;
const shapeOf = turn => turn.depth || ((((turn.light && !turn.steersMain) || turn.pics) && (turn.saidLines || 0) <= SHORT_SAYS) ? 'quick' : 'explain');   // turn.saidLines: counted as lines stream in (turn.text is only typed later)
function applyPlan(turn, plan) {
  const depth = ['quick', 'explain', 'deep', 'course', 'suggest'].includes(plan.depth) ? plan.depth : 'explain';
  turn.depth = depth;
  dlog('plan:', depth, '·', str(plan.why, 120), '·', str(plan.pictures, 160));
  if (depth !== 'deep' && depth !== 'course') return;
  const course = depth === 'course';
  // "1. Introduction" / "Chapter 2: Tables": the number is the list's own, not part of the name
  let parts = (Array.isArray(plan.parts) ? plan.parts : []).map(x => clip(String(x).replace(/^\s*(?:(?:chapter|part)\s*)?\d+\s*[.:)\-–]\s*/i, ''), 48)).filter(Boolean).slice(0, course ? 12 : 8);
  if (parts.length < 2) return;
  let now = (Array.isArray(plan.now) ? plan.now : [plan.now]).map(n => Math.round(num(n, 0, 0, 12))).filter(n => n >= 1 && n <= parts.length);
  settleOutline();
  // going on with a course keeps its chapters as planned, even if this answer words them differently
  const inCourse = lesson.outline && lesson.outline.course && lesson.outline.done < lesson.outline.parts.length;
  if (inCourse && !course && (turn.parentTurn || turn.steerOf)) return;   // a side question or steer inside a course does not replace its chapters
  if (inCourse && course && now.length && Math.min(...now) > 1) { parts = lesson.outline.parts; now = now.filter(n => n <= parts.length); }
  const prev = lesson.outline, same = prev && prev.parts.length === parts.length && prev.parts.every((x, i) => x.toLowerCase() === parts[i].toLowerCase());
  const done = same ? prev.done : 0;
  if (course) now = [now.length ? Math.min(...now) : done + 1];   // a course answer teaches one chapter
  // the parts this answer teaches are only "started" until its lines have played (memory.js settleOutline)
  // no part named: a new outline starts with part 1; the same outline is not advanced by it
  const upTo = now.length ? Math.min(parts.length, Math.max(...now)) : same ? 0 : 1;
  lesson.outline = { parts, done, course: course || undefined, pending: upTo > done ? { key: turn.key, upTo, lines: null } : undefined };
  saveSoon();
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
  if (turn && plan.tab && openAskedTab(turn, clip(plan.tab, 40))) ownBoardNote(messages, turn, 'I asked for a new tab');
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
  const tabTag = tabId !== TAB_MAIN ? { tab: tabId, tabTitle: tabTitle(tabId) } : {};
  const userMsg = { role: 'user', text: q, about: into ? into.about : selIds.map(nameOf), ...tabTag, sketch: inkIds.length ? inkIds : undefined, images: pics.length ? opts.images.map(p => p.thumb) : undefined, steer: opts.steer || undefined, via: opts.via || undefined };
  const held = !!opts.parallel;
  if (!held) chat.push(userMsg);
  const ub = bubble(userMsg);
  if (image) { const im = document.createElement('img'); im.src = image; im.className = 'thumb'; im.alt = 'your sketch'; ub.appendChild(im); }
  const am = { role: 'assistant', text: '', drew: [], meta: '', ...tabTag };
  if (!held) chat.push(am);
  const turn = { msg: am, q: opts.topic || q, from: held ? null : askedIn, text: '', drew: new Set(), el: bubble(am), thinking: true, cmds: 0, key: 't' + Date.now().toString(36), tab: tabId, ask: q, moment: opts.moment || '', askCtx: { at: opts.at || null, earlier: opts.earlier || [] }, aside: !!opts.aside, returns, light: !!(opts.aside || opts.side || opts.steer), intro: opts.intro || null, got: [] };
  turn.userEl = ub; turn.userMsg = userMsg; turn.ownTab = !!into;
  // a steer of an answer that nothing goes back to afterwards (not a side answer or a drill) is the lesson itself now
  turn.steersMain = !!opts.steer && !(root && ((root.light && !root.steersMain) || root.aside || root.ownTab)); turn.steerBase = opts.steer && !opts.steerOf ? askedIn : null;
  if (opts.steer && root) { turn.goalAsk = rootAsk; turn.goalSteers = steers; }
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
  if ((opts.aside || opts.side) && !into && !opts.steer && openAskedTab(turn, clip(q, 40))) { turn.sideTab = true; ownBoardNote(messages, turn, 'it answers a side question'); }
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
  const fmtTok = n => n > 999 ? (n / 1000).toFixed(n > 9999 ? 0 : 1) + 'k' : String(n);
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
    const drill = /^what is inside /.test(turn.q || '');   // opening up a drawing: already on its own tab, and it must start fast
    const pre = drill ? { searched: false, agent: null } : await searchFirst(messages, model, ub, s => { linkStatus = s; showThinking(); }, myAbort.signal, q, turn, effort);
    if (pre.agent) await agentFirst(messages, q, pre.agent.model, pre.agent.effort, pre.agent.mode || '', ub, s => { linkStatus = s; showThinking(); }, myAbort.signal, turn.askedTab && tabs.has(turn.tab) ? tabs.get(turn.tab).parent : turn.tab,
      () => { if (pendingHeld.has(turn)) cancelHeld(turn); else { dlog('user: stopped', lab(turn), 'while its agent worked'); myAbort.abort(); } }, turn.askCtx);
    const searched = pre.searched;
    linkStatus = null; showThinking();
    const first = { ...opts, search: searched };
    let r1;
    // a completely empty reply (no text, no thinking) is usually a provider hiccup: retry once quietly
    try { r1 = await streamAnswer(messages, first); }
    catch (e) {
      if (myAbort.signal.aborted || turn.cmds) throw e;
      if (e.code === 'empty' || e.code === 'no_lines' || e.code === 'not_structured') { dlog('retrying once: the answer was', e.code === 'empty' ? 'empty' : 'unusable'); r1 = await streamAnswer(messages, first); }
      else if (e.code === 'thinking_budget' && lowerEffort(model, effort)) {
        // it thought until the token limit without answering: try once more with the lowest reasoning level
        const low = lowerEffort(model, effort);
        dlog('thinking used the whole budget at', effort || 'auto', '· retrying at', low);
        linkStatus = { title: 'Thought too long', detail: `trying again with ${low} reasoning` }; showThinking();
        effort = low; opts.effort = first.effort = low; reasoningChars = 0;
        r1 = await streamAnswer(messages, first);
      } else throw e;
    }
    modelApplied = r1.model;
    let answer = r1.content;
    // An explain or deep answer that stopped well short of its own plan goes on once, from where it stopped: the
    // learner should not have to ask follow-ups to get the rest of what the plan promised.
    // a side answer goes on only when it planned deep: an explain there stays short, the lesson waits for it. A steer
    // of the main answer is the lesson itself now, so it goes on like a main answer. One still waiting to take over
    // goes on too (another answer taking over meanwhile changed gen, not its place)
    const want = turn.light && !turn.steersMain && turn.depth !== 'deep' && turn.depth !== 'course' ? 0 : (DEPTH_LIMITS[turn.depth] || DEPTH_LIMITS.quick).minSays;
    if ((turn.saidLines || 0) < want && !myAbort.signal.aborted && (run.gen === gen || pendingHeld.has(turn))) {
      dlog(`a ${turn.depth} answer stopped after`, turn.saidLines || 0, 'lines (plan wants', want + '+): asking it to go on');
      linkStatus = { title: 'Going on' }; showThinking();
      const more = messages.concat(
        { role: 'assistant', content: r1.content.slice(-12000) || '(no answer)' },
        { role: 'user', content: withTab(turn.tab, () => boardNow()) + `You stopped early: your plan was a ${turn.depth} answer and you said only ${turn.saidLines || 0} lines. Go on from exactly where you stopped, with no plan line, no greeting and no recap: finish the whole picture first (every building block, how they connect, one example running through end to end) if it is not complete yet, then go into each component in the order of the flow, ${turn.depth === 'deep' ? 'covering every part you planned' : 'until the idea is fully explained'}. Same beat rhythm (one short say line, then the 2-4 commands that draw it), building on what is already on the board. End with the "next" line.` });
      const r2 = await streamAnswer(more, { ...opts, followUp: true });
      modelApplied = r2.model || modelApplied;
      answer += '\n' + r2.content; r1 = { ...r1, content: r1.content + '\n' + r2.content };
    }
    // The teacher must teach by drawing. If the answer was mostly talk, ask once for the picture.
    const shape = shapeOf(turn);   // decided once, before the follow-up: its own say lines cannot change it
    if ((turn.pics || 0) < (DEPTH_LIMITS[shape] || DEPTH_LIMITS.explain).minPics && !myAbort.signal.aborted && run.gen === gen) {
      dlog(`a ${shape} answer had only`, turn.pics || 0, 'pictures: asking for a drawing');
      linkStatus = { title: 'Drawing' }; showThinking();
      const follow = messages.concat(
        { role: 'assistant', content: r1.content.slice(0, 6000) || '(no answer)' },
        { role: 'user', content: withTab(turn.tab, () => boardNow()) + 'That was too wordy for a whiteboard. Now SHOW it: add 10-25 drawing commands (icons, sketch, parts, cycle, venn, pie, axes, solid, axes3d, tokens, arrows, frames, braces, schedule, graph…, whichever fit the idea) laid out with "near" next to what is already on the board. Labels of 1-4 words, no write sentences, at most one short say line. Do not repeat what you already said.' });
      drawing = true;
      const r2 = await streamAnswer(follow, { ...opts, followUp: true });
      modelApplied = r2.model || modelApplied;
      answer += '\n' + r2.content;
    }
    turn.answered = true;   // every line of the answer is in
  } catch (err) {
    // Safari aborts the fetch as the page goes away: not an error, not a Stop (base.js). If the page stays after all, it was a cut
    if (unloading) { await afterUnload(); if (err.name !== 'AbortError' && !myAbort.signal.aborted) err = Object.assign(new Error(''), { code: 'cut_off' }); }
    failed = true;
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
    if (!myAbort.signal.aborted) { outlineStreamed(turn, failed); updateNotes(); }
    if (turn.held) { if (failed || !turn.held.length) dropHeld(turn, failed ? 'failed' : 'the answer had nothing to say or draw'); else requestRelease(turn); }
    if (failed) dropOwnTab(turn);   // stopped or failed before drawing: the tab opened for it goes
    if (abortCtl === myAbort) abortCtl = null;
    updateSendBtn();
    const finalize = (final) => {
      am.text = turn.text.trim(); am.drew = [...turn.drew].slice(0, 80);
      if (turn.next) am.next = turn.next;
      if (turn.topics) { am.topics = turn.topics; renderTopics(turn.el, am); }
      if (turn.depth) am.depth = turn.depth;
      const st = turn.stats, speed = st && st.ms > 0 && st.tok > 0 ? `${st.est ? '≈' : ''}${Math.round(st.tok / (st.ms / 1000))} tok/s` : '';
      am.meta = `${modelApplied || model || 'model'}${effort ? ' · ' + effort : ''} · ${Math.round((Date.now() - t0) / 1000)}s${speed ? ' · ' + speed : ''}`;
      const meta = turn.el.querySelector('.meta'); if (meta) meta.textContent = am.meta;
      if (final && turn.thinking && !failed) { body.classList.remove('thinking'); body.textContent = am.drew.length ? '(drew on the board)' : '(no answer)'; turn.thinking = false; }
      renderChips(); saveSoon();
    };
    const tEnd = Date.now();
    // an answer set aside (paused + a question) is finalized only once it is continued or dropped
    const waitDone = () => { if (turn.parkedQ || turn.held || ((queueRunning || typers.size || Voice.speaking()) && Date.now() - tEnd < 600000)) setTimeout(waitDone, 200); else finalize(true); };
    finalize(); waitDone();
  }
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
    one('plan', { type: 'object', required: ['depth'], additionalProperties: true, properties: { depth: { type: 'string', enum: ['quick', 'explain', 'deep', 'course', 'suggest'] } } }),
    one('next', { type: 'array', items: { type: 'string' } }),
    one('back', { type: 'object', required: ['topic', 'say'], additionalProperties: false, properties: { topic: { type: 'string' }, say: { type: 'string' } } }),
    one('ok', { type: 'boolean' }),
    one('topics', { type: 'array', items: { type: 'object', additionalProperties: true } }),
  ] };
  return (lessonSchemaCache = { type: 'object', required: ['lines'], additionalProperties: false, properties: { lines: { type: 'array', items: item } } });
}
// Reads {"lines":[{…},{…}, …]} as it streams: each item is handed on as soon as its closing brace arrives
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
// again later with replay: { id, skip } (skip: the items it had already taken in). Ended any other way, it is dropped.
async function streamAnswer(messages, { model, effort, run, turn, signal, onReasoning, onContent, search = false, followUp = false, continuation = false, replay = null }) {
  // put: the items taken in so far, counting those before a replay (so leaving again mid-replay saves the right place)
  const stream = { id: replay ? replay.id : uuid(), put: replay ? replay.skip : 0 }; let skip = replay ? replay.skip : 0;
  if (turn) turn.stream = stream;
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
    if (!b.cmds.some(x => PICTURE.has(x.cmd.cmd) && x.cmd.cmd !== 'highlight')) dlog('thin beat: a line with no new picture', JSON.stringify(b.say.say.slice(0, 60)));
    enqueue(b.say); b.cmds.forEach(enqueue);
  };
  const put = item => {
    used++;
    if (skip > 0) { skip--; return; }   // a replay: this one was taken in before
    stream.put++;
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
  const handleLine = rawLine => {
    let line = rawLine.trim();
    if (!line || /^```/.test(line)) return;
    if (jsonBuf != null) {
      // a fresh JSON line while a broken one is buffered: drop the broken one
      // (pretty-printed continuation lines never start with {"say"/{"cmd", so a line that does is a new object)
      if (/^\{\s*"(say|cmd|plan|type|op|next|back|topics)"/.test(line)) { dlog('dropped unparsable line', jsonBuf.slice(0, 160)); jsonBuf = null; }
      else { jsonBuf += '\n' + line; line = jsonBuf; }
    }
    if (line.startsWith('{') || line.startsWith('[')) {
      let obj = tryParse(line);
      if (obj === undefined) {
        // several objects on one line (the model left out the line breaks, or wrote them as a literal \n) with one of
        // them broken: each object is read on its own, so only the broken one is lost, not the whole answer
        const parts = line.split(/(?<=\})\s*(?:,|\\n)?\s*(?=\{\s*"(?:say|cmd|plan|type|op|next|back|topics)"\s*:)/);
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
        if (it.plan && typeof it.plan === 'object' && typeof it.plan.depth === 'string') applyPlan(turn, it.plan);
        if (Array.isArray(it.topics)) { const tp = it.topics.filter(x => x && typeof x === 'object' && typeof x.title === 'string' && x.title.trim()).map(x => ({ title: clip(x.title.trim(), 60), why: clip(str(x.why, 200).trim(), 120) })).slice(0, 5); if (tp.length) turn.topics = tp; }
        if (it.back && typeof it.back === 'object' && str(it.back.say, 300).trim()) turn.back = { say: clip(str(it.back.say, 300).trim(), 200), topic: clip(str(it.back.topic, 120).trim(), 60) };   // said when the lesson goes back (chat.js)
        if (Array.isArray(it.next)) { const nx = it.next.map(x => clip(x, 70)).filter(Boolean).slice(0, 4); if (nx.length) turn.next = nx; }
        if (it.plan && typeof it.plan === 'object' && !lesson.plan) { lesson.plan = { example: str(it.plan.example, 300), colors: it.plan.colors && typeof it.plan.colors === 'object' ? Object.fromEntries(Object.entries(it.plan.colors).slice(0, 8).map(([k, v]) => [str(k, 40), col(v)])) : {} }; saveSoon(); }
        if (it.say != null) {
          const t = trimSay(str(it.say, 1200)); if (t.length < String(it.say).trim().length) dlog('shortened a long spoken line');
          put({ say: t, turn, run, voice: Voice.enabled() ? Voice.prepare(t) : null });
        }
        if (it.cmd || it.type || it.op) {
          if (turn.cmds >= limitsOf(turn).cmds) { dlog('over the per-answer command limit, skipped', it.cmd); continue; }
          const c = normalize(it); if (!c) { dlog('unknown or invalid command skipped', JSON.stringify(it).slice(0, 160)); continue; }
          if (c.cmd === 'write' && (turn.writes = (turn.writes || 0) + 1) > limitsOf(turn).writes) { dlog('too much writing: skipped', c.text); continue; }
          if (PICTURE.has(c.cmd)) turn.pics = (turn.pics || 0) + 1;
          turn.cmds++; put({ cmd: c, run, turn });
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

  const kept = () => signal && signal.aborted && (unloading || (turn && turn.keepStream));
  let res;
  try {
    res = replay ? await fetch('/api/chat/held/' + encodeURIComponent(stream.id), { signal })
      : await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ model, effort, session: lesson.session, messages, search: search || undefined, schema: lessonSchema(), own: turn && turn.ask && !followUp && !continuation ? String(turn.ask) : undefined, hold: stream.id }),
      });
  } catch (e) { if (!kept()) dropStream(stream.id); throw e; }
  if (!res.ok) {
    dropStream(stream.id);
    const j = await res.json().catch(() => ({}));
    throw Object.assign(new Error((j.error && j.error.message) || res.statusText), { code: (j.error && j.error.code) || 'http_' + res.status });
  }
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
    if (done) { dlog('stream end', lab(turn), bytes, 'bytes in', ((Date.now() - t0) / 1000).toFixed(1) + 's', 'finish', finish || '-'); if (strays > 3) dlog('dropped', strays, 'plain-text lines in all'); break; }
  }
  if (partial.trim()) handleLine(partial);
  if (jsonBuf) { const b = jsonBuf; jsonBuf = null; try { handleLine(b); } catch {} }
  if (jsonBuf) { dlog('dropped unparsable line at the end of the answer', jsonBuf.slice(0, 160)); jsonBuf = null; }
  } finally { if (signal && signal.aborted) { if (beat) clearTimeout(beat.timer); beat = null; if (turn) turn.beat = null; } else flushBeat(); if (!kept()) dropStream(stream.id); }
  if (!content.trim()) {
    throw Object.assign(new Error(''), { code: reasoned && finish === 'length' ? 'thinking_budget' : !finish && !ended ? 'cut_off' : 'empty' });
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
  return { content, model: modelApplied };
}
