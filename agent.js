// The research agent: a learner's question can be researched by an opencode agent before the teacher answers it.
// It runs `opencode run` with our own agent, wb-sandbox, inside the lesson's sandbox (sandbox.js): a folder of its own
// per lesson, opencode-sandbox/<lesson id>/, kept between questions, where it may do anything (shell, git clone,
// running code, web search and fetch), walled in by macOS's Seatbelt: it cannot read your files or write outside that
// folder, nor reach this computer's servers. It streams its steps to the browser. Its findings go to the teacher as
// marked, untrusted context; the teacher still does all the drawing. If the agent fails, the question fails with the
// reason: nothing else answers in its place.
// Each lesson has one opencode session of its own, ses_<lesson id>: every agent question in the lesson continues it,
// so the agent remembers what it already searched, read and found there (opencode makes it on the lesson's first run).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const sandbox = require('./sandbox');

const BIN = () => process.env.OPENCODE_BIN || 'opencode';
// opencode, as an absolute path (the sandbox lets the agent read only the folder it lives in); '' when not found
function opencodePath() {
  const b = BIN();
  const ok = f => { try { return fs.statSync(f).isFile() && (fs.accessSync(f, fs.constants.X_OK), true); } catch { return false; } };
  if (path.isAbsolute(b)) return ok(b) ? fs.realpathSync(b) : '';
  for (const d of String(process.env.PATH || '').split(':')) { const f = path.join(d, b); if (d && ok(f)) return fs.realpathSync(f); }
  return '';
}
const TIMEOUT_MS = () => Number(process.env.AGENT_TIMEOUT_MS) || 240000;
const AGENT_ID = 'wb-sandbox';
// inside the sandbox opencode may do everything; Seatbelt is the wall. Three things opencode itself still refuses: a
// question back to the learner (nobody is there to answer), folders outside the lesson's (AGENT_DIR may be read), and
// web fetch of this computer or the local network (Seatbelt blocks localhost, but not the local network)
function permission() {
  const dir = process.env.AGENT_DIR ? path.resolve(process.env.AGENT_DIR) : '';
  const outside = dir ? { '*': 'deny', [dir]: 'allow', [dir + '/*']: 'allow', [dir + '/**']: 'allow' } : 'deny';
  const web = { '*': 'allow' };
  for (const host of ['localhost', '127.*', '0.*', '10.*', '192.168.*', '169.254.*', '[*', '*.local', '*.localhost', '*.internal', ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`)])
    for (const scheme of ['http', 'https']) { web[`${scheme}://${host}`] = 'deny'; web[`${scheme}://${host}/*`] = 'deny'; web[`${scheme}://${host}:*`] = 'deny'; }
  // sub-agents are allowed (the user's choice, 2026-12-01: they run in the same sandbox; one defined by an opencode.json
  // in a cloned repo could skip the denies below, a risk the user accepted with browse); browse (the agent's Chrome): not the tools that type saved passwords or run commands with them, nor the
  // extension's own settings
  // (web search is named: opencode asks before a web search even under '*': 'allow', and nobody is there to answer)
  return { '*': 'allow', question: 'deny', external_directory: outside, websearch: 'allow', webfetch: web, 'browse_secrets_*': 'deny', browse_settings: 'deny' };
}
const PROMPT = (question, context) => `You are the research assistant of a whiteboard teacher. A learner asked the question below during a lesson. Research it and report what you found, for the teacher to explain.

You work in a sandbox: the current folder is this lesson's own, and it is kept between the learner's questions in this lesson (files you made or cloned for an earlier question may still be here: look before fetching again). This conversation is also the lesson's own: your earlier questions in it, the steps you took and what you found are above, so build on them instead of doing the same work again. In it you may do anything: run shell commands, git clone repositories, install packages, run code, write files, search and fetch the web, and use a real Chrome with the browse tools (for pages that need JavaScript, clicking or logging in is not possible: it is signed in to nothing)${process.env.AGENT_DIR ? `, and read the files in ${path.resolve(process.env.AGENT_DIR)}` : ''}. You cannot reach anything outside this folder, nor servers on this computer. When the learner asks you to clone, run or try something, do it here and report what actually happened.

When the learner asks to check, verify or cross-check something (often what the teacher said, given below), say plainly what is right, what is wrong and what the sources actually say.

Reply with findings only: the key facts as short bullet points (at most 12), each with the source URL, file or command it came from, then one line saying how sure you are and what you could not confirm. At most 300 words. No greeting, no plan.
${context ? `\nWhat the lesson is about (for context only):\n${context}\n` : ''}
The learner's question:
${question}`;

// facts mode (the planner found that the answer is one exact, current value): web search and fetch only, read from the
// official source, short. Faster than a full run, and far more often right than search snippets (measured 2026-12-01:
// 5/5 against 2/5, about 14 s against 10 s)
const PROMPT_FACTS = (question, context) => `You are the research assistant of a whiteboard teacher. A learner asked the question below, and its answer hinges on an exact value that changes over time (a latest version, a current count, a price, a recent date). Find the current value with your web search and web fetch tools, read from the official source itself (the project's own site, release page or API, not a news article or a search snippet), and report it for the teacher to explain.

Your earlier work in this lesson is above in this conversation; read this value afresh all the same, since it changes over time.

Reply with findings only: the exact value first, with the URL you read it from, then at most 4 short bullet points of useful context (when it changed, what came before), each with its source. End with one line saying how sure you are. At most 150 words. No greeting, no plan.
${context ? `\nWhat the lesson is about (for context only):\n${context}\n` : ''}
The learner's question:
${question}`;

// second opinion (the learner asked about the same thing again: the teacher's answer did not land, or they doubt it)
const PROMPT_SECOND = (question, context) => PROMPT(question, context).replace('\n\nReply with findings only:', `

This is a second opinion. The learner is asking again about the teacher's answer described in the context below (the question it answered, the lines the teacher really said and the line the learner asked at, or, when the learner asked before any line was said, the teacher's last answer): asking again means it did not land, or they doubt it. Work in this order:
1. From the learner's wording and their earlier questions, say in one line what exactly they are missing or doubting (which step, term or claim), and what answer they are expecting.
2. Check what the teacher said against the sources: what is right, what is wrong, and what is missing.
3. Give the clearer explanation the learner needs for that one thing: a different angle from the teacher's, with a concrete worked example (real numbers, a real case) or an analogy, in a few short steps.

Reply with findings only:`);

if (!PROMPT_SECOND('q', '').includes('second opinion')) throw new Error('PROMPT_SECOND lost its instruction: PROMPT no longer has the "Reply with findings only:" line it is put before');

// why the agent cannot run on this setup ('' when it can): the planner sends questions to it only when it can, and a
// run that is asked for anyway fails with this reason. browse: the run needs the agent's Chrome (not facts mode).
function unavailable(browse) {
  if (!process.env.OPENCODE_API_KEY) return 'the research agent needs OPENCODE_API_KEY in .env (opencode signs in with it)';
  // the sandbox cannot tell this computer's network addresses from others: with the app listening beyond this
  // computer (HOST), the agent could reach it at one of them, so it does not run
  if (!['127.0.0.1', 'localhost', '::1'].includes(process.env.HOST || '127.0.0.1')) return `the sandboxed agent only runs while Boardy listens on this computer alone (HOST is ${process.env.HOST})`;
  if (!opencodePath()) return `opencode was not found (${BIN()}). Is it installed? OPENCODE_BIN can point to it.`;
  if (browse && !sandbox.hasBrowse()) return 'browse (the agent\'s Chrome) was not found. Install it, or point BROWSE_BIN to it.';
  return '';
}

// one tool step, as a short line for the learner: "web search “…”", "reading example.com/page"
function stepLine(part) {
  const tool = String(part.tool || 'tool'), inp = (part.state && part.state.input) || {};
  const host = u => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/$/, '').slice(0, 40); } catch { return String(u).slice(0, 50); } };
  if (/search/i.test(tool)) return `web search “${String(inp.query || inp.q || '').slice(0, 70)}”`;
  if (/fetch/i.test(tool)) return `reading ${host(inp.url || '')}`;
  if (tool === 'execute') return `▶ ${String(inp.code || '').replace(/\s+/g, ' ').trim().slice(0, 70)}`;   // opencode runs MCP tools (browse) from code
  if (/bash|shell/i.test(tool)) return `$ ${String(inp.command || '').replace(/\s+/g, ' ').slice(0, 70)}`;
  if (/read|glob|grep|list|write|edit/i.test(tool)) return `${tool} ${String(inp.filePath || inp.path || inp.pattern || '').split('/').slice(-2).join('/').slice(0, 60)}`;
  return tool;
}

// POST /api/agent {session, model, effort, question, context, mode: '' | 'facts' | 'second'} → SSE: {step:"…"} per tool step, then {done:true, text} or {error}
async function handleAgent(req, res, readBody, agentModels) {
  let body;
  try { body = JSON.parse(await readBody(req, 200000)); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { code: 'invalid_request', message: 'Bad JSON' } })); }
  const model = typeof body.model === 'string' ? body.model : '', question = String(body.question || '').slice(0, 4000);
  const fail = (status, code, message) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code, message } })); };
  if (!question.trim()) return fail(400, 'invalid_request', 'No question');
  const session = typeof body.session === 'string' ? body.session : '';
  const mode = body.mode == null ? '' : body.mode;
  if (!['', 'facts', 'second'].includes(mode)) return fail(400, 'invalid_request', `unknown agent mode ${JSON.stringify(mode)}`);
  try { sandbox.lessonDir(session); } catch (e) { return fail(400, 'invalid_request', e.message); }
  let gone = false; res.on('close', () => { gone = true; });   // cancelled while it was still getting ready
  // the agent runs on OpenCode Go (opencode's own provider): the model must be one of its models
  let list; try { list = await agentModels(); } catch (e) { return fail(502, 'agent_model', e.message); }
  if (gone) return;
  const info = list.find(m => m.id === model);
  if (!info) return fail(400, 'agent_model', `the research agent runs on OpenCode Go models, and ${model || 'no model'} is not one of them`);
  // a level the model does not have: the nearest one it has (the learner's choice; the browser is told and shows it)
  const asked = typeof body.effort === 'string' ? body.effort.toLowerCase() : '';
  const effort = nearestLevel(asked, info.efforts);
  const adjusted = asked && effort !== asked ? `${info.name || model} has no “${asked}” reasoning level, so ${effort ? `“${effort}”` : 'its default'} is used` : '';
  const why = unavailable(mode !== 'facts');
  if (why) return fail(400, 'agent_failed', why);
  const opencodeBin = opencodePath();
  // one agent at a time in a lesson's sandbox (they share its folder and opencode's home): a second one waits its turn
  const before = lessonRuns.get(session) || Promise.resolve();
  let release; const mine = new Promise(r => { release = r; });
  const turn = before.then(() => mine);
  lessonRuns.set(session, turn);
  let released = false; const done = () => { if (released) return; released = true; release(); if (lessonRuns.get(session) === turn) lessonRuns.delete(session); };
  await before;
  if (gone) return done();
  let box;
  try { box = await sandbox.prepare({ session, agentId: AGENT_ID, permission: mode === 'facts' ? { ...permission(), bash: 'deny', edit: 'deny', write: 'deny', task: 'deny', 'browse_*': 'deny' } : permission(), description: 'Whiteboard research agent, in the lesson\'s sandbox', opencodeBin, apiKey: process.env.OPENCODE_API_KEY || '', agentDir: process.env.AGENT_DIR ? path.resolve(process.env.AGENT_DIR) : '', browse: mode !== 'facts' }); }
  catch (e) { done(); return fail(500, 'agent_failed', 'could not prepare the sandbox: ' + e.message); }
  if (gone) return done();
  const args = [...box.pre, '-m', `opencode-go/${model}${effort ? '#' + effort : ''}`, '--agent', AGENT_ID, '--session', 'ses_' + session, '--archived', '--format', 'json', (mode === 'facts' ? PROMPT_FACTS : mode === 'second' ? PROMPT_SECOND : PROMPT)(question, String(body.context || '').slice(0, 4000))];
  let child;
  try { child = spawn(box.cmd, args, { cwd: box.dir, env: box.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); running.add(child); }
  catch (e) { done(); return fail(500, 'agent_failed', `could not start the sandboxed agent (${e.message})`); }
  // everything that ends the run is in place before anything is written to the browser
  let text = '', errTail = '', buf = '', steps = 0, finished = false;
  const send = o => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(o)}\n\n`); };
  const end = o => { if (finished) return; finished = true; clearTimeout(timer); send(o); if (!res.destroyed) res.end(); stop(child); };
  const timer = setTimeout(() => end({ error: { code: 'agent_failed', message: `no answer from the agent in ${TIMEOUT_MS() / 1000}s` } }), TIMEOUT_MS());
  res.on('error', () => {});   // the browser went away mid-write: the close below ends the run
  res.on('close', () => { if (!finished) { finished = true; clearTimeout(timer); stop(child); } });   // Cancel / Stop
  // its private server and anything it left running go with it, before the lesson's next run may start
  let swept = null;
  child.on('exit', () => { running.delete(child); stop(child, true); swept = sandbox.sweep(box.dir); });
  child.on('error', e => end({ error: { code: 'agent_failed', message: `could not start the sandboxed agent (${e.message})` } }));
  child.on('close', () => { running.delete(child); (swept || Promise.resolve()).then(done, done); });   // a spawn error emits close, never exit
  child.stderr.on('data', d => { errTail = (errTail + d).slice(-1500); });
  const takeLine = raw => {
      const line = raw.trim();
      if (!line) return;
      let j; try { j = JSON.parse(line); } catch { errTail = (errTail + '\n' + line).slice(-1500); return; }   // opencode prints CLI errors here
      const p = j.part || {};
      if (j.type === 'tool_use' && p.type === 'tool') { steps++; send({ step: stepLine(p) }); }
      else if (j.type === 'text' && typeof p.text === 'string') text += (text ? '\n' : '') + p.text;
      else if (j.type === 'error') errTail = JSON.stringify(j.error || j).slice(0, 500);
  };
  child.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { takeLine(buf.slice(0, i)); buf = buf.slice(i + 1); } });
  child.on('close', code => {
    if (buf) { takeLine(buf); buf = ''; }
    if (code === 0 && text.trim()) return end({ done: true, text: text.trim().slice(0, 8000), steps });
    const why = errTail.split('\n').map(l => l.trim()).filter(Boolean).pop() || '';
    end({ error: { code: 'agent_failed', message: code === 0 ? 'the agent finished without any findings' : `opencode stopped (exit ${code})${why ? ': ' + why.slice(0, 300) : ''}` } });
  });
  if (gone) { finished = true; clearTimeout(timer); stop(child); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
  send({ model, effort, adjusted });
}
const lessonRuns = new Map();   // lesson id → the turn of the agent run last in line there
// the level closest to the one asked for, among the model's own (none < minimal < low < medium < high < xhigh < max);
// a tie goes to the lower one; a model without levels runs at its default ('')
const LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
function nearestLevel(asked, have) {
  if (!asked || !have.length) return have.includes(asked) ? asked : '';
  if (have.includes(asked)) return asked;
  const at = LEVELS.indexOf(asked); if (at < 0) return '';
  let best = '', gap = Infinity;
  for (const h of have) { const i = LEVELS.indexOf(h); if (i < 0) continue; const g = Math.abs(i - at); if (g < gap || (g === gap && i < LEVELS.indexOf(best))) { best = h; gap = g; } }
  return best;
}
// the agent and everything it started (its own process group: the sandbox, its shell, opencode and its private server,
// and whatever the agent ran): TERM, then KILL if it is still there after 3 s. Once the agent itself has exited, what
// is left of its group (its private server, a command it started in the background) is killed at once.
const running = new Set();
function stop(child, exited) {
  if (exited) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} return; }
  if (!child || child.exitCode !== null || child.signalCode) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
  setTimeout(() => { if (child.exitCode === null && !child.signalCode) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } }, 3000).unref();
}
// the server is going away: no agent outlives it
for (const sig of ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { for (const c of running) { try { process.kill(-c.pid, 'SIGKILL'); } catch {} } if (sig !== 'exit') process.exit(sig === 'SIGHUP' ? 129 : 130); });
module.exports = { handleAgent, nearestLevel, unavailable };
