// The research agent: a learner's question can be researched by an opencode agent before the teacher answers it.
// It runs `opencode run` with our own agent, wb-research, defined in the config of its working folder: everything is
// denied except web search and web fetch, and reading the files in AGENT_DIR when that is set. No shell, no editing,
// no sub-agents, no MCP servers, no other folders (opencode's own "plan" agent only blocks editing: it may run shell
// commands and start a sub-agent that may do anything). It streams its steps to the browser. Its findings go
// to the teacher as marked, untrusted context; the teacher still does all the drawing. If the agent fails, the
// question fails with the reason: nothing else answers in its place.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BIN = () => process.env.OPENCODE_BIN || 'opencode';
const TIMEOUT_MS = () => Number(process.env.AGENT_TIMEOUT_MS) || 240000;
// each run works in a new private folder of its own (mode 700, removed afterwards), whose opencode.json defines
// wb-research; AGENT_DIR, a folder of yours, may only be read
const AGENT_ID = 'wb-research';
function workDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'whiteboard-agent-'));
  fs.chmodSync(d, 0o700);
  const dir = process.env.AGENT_DIR ? path.resolve(process.env.AGENT_DIR) : '';
  // read and external_directory are checked against paths: only AGENT_DIR (the folder itself is read to list it);
  // glob and grep are checked against their pattern, and the folder they search is held by external_directory
  const only = dir ? { '*': 'deny', [dir]: 'allow', [dir + '/*']: 'allow', [dir + '/**']: 'allow' } : 'deny';
  // web fetch: any public page, never this computer or the local network (a page could otherwise make the agent read
  // this app's own API, or a router's, and pass it on)
  const web = { '*': 'allow' };
  for (const host of ['localhost', '127.*', '0.*', '10.*', '192.168.*', '169.254.*', '[*', '*.local', '*.localhost', '*.internal', ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`)])
    for (const scheme of ['http', 'https']) { web[`${scheme}://${host}`] = 'deny'; web[`${scheme}://${host}/*`] = 'deny'; web[`${scheme}://${host}:*`] = 'deny'; }
  const permission = { '*': 'deny', websearch: 'allow', webfetch: web, read: only, external_directory: only, glob: dir ? 'allow' : 'deny', grep: dir ? 'allow' : 'deny' };
  const cfg = { agent: { [AGENT_ID]: { mode: 'primary', description: 'Whiteboard research agent: web search and fetch only (and reading AGENT_DIR)', permission } } };
  fs.writeFileSync(path.join(d, 'opencode.json'), JSON.stringify(cfg, null, 1));
  return d;
}
const PROMPT = (question, context) => `You are the research assistant of a whiteboard teacher. A learner asked the question below during a lesson. Research it with your tools (web search, web fetch${process.env.AGENT_DIR ? `, and the files in ${path.resolve(process.env.AGENT_DIR)}` : ''}) and report what you found, for the teacher to explain. Do not modify any file and do not run commands that change anything.

When the learner asks to check, verify or cross-check something (often what the teacher said, given below), say plainly what is right, what is wrong and what the sources actually say.

Reply with findings only: the key facts as short bullet points (at most 12), each with the source URL or file it came from, then one line saying how sure you are and what you could not confirm. At most 300 words. No greeting, no plan.
${context ? `\nWhat the lesson is about (for context only):\n${context}\n` : ''}
The learner's question:
${question}`;

// one tool step, as a short line for the learner: "web search “…”", "reading example.com/page"
function stepLine(part) {
  const tool = String(part.tool || 'tool'), inp = (part.state && part.state.input) || {};
  const host = u => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/$/, '').slice(0, 40); } catch { return String(u).slice(0, 50); } };
  if (/search/i.test(tool)) return `web search “${String(inp.query || inp.q || '').slice(0, 70)}”`;
  if (/fetch/i.test(tool)) return `reading ${host(inp.url || '')}`;
  if (/read|glob|grep|list/i.test(tool)) return `${tool} ${String(inp.filePath || inp.path || inp.pattern || '').split('/').slice(-2).join('/').slice(0, 60)}`;
  return tool;
}

// POST /api/agent {model, effort, question, context} → SSE: {step:"…"} per tool step, then {done:true, text} or {error}
async function handleAgent(req, res, readBody, agentModels) {
  let body;
  try { body = JSON.parse(await readBody(req, 200000)); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { code: 'invalid_request', message: 'Bad JSON' } })); }
  const model = typeof body.model === 'string' ? body.model : '', question = String(body.question || '').slice(0, 4000);
  const fail = (status, code, message) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code, message } })); };
  if (!question.trim()) return fail(400, 'invalid_request', 'No question');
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
  let cwd; try { cwd = workDir(); } catch (e) { return fail(500, 'agent_failed', 'could not prepare the agent folder: ' + e.message); }
  let cleaned = false; const cleanup = () => { if (cleaned) return; cleaned = true; fs.rm(cwd, { recursive: true, force: true }, () => {}); };
  const args = ['run', '-m', `opencode-go/${model}${effort ? '#' + effort : ''}`, '--agent', AGENT_ID, '--standalone', '--archived', '--format', 'json', PROMPT(question, String(body.context || '').slice(0, 4000))];
  let child;
  // only what opencode needs to run (it signs in with its own stored login): none of this server's API keys
  const env = {}; for (const k of ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) if (process.env[k]) env[k] = process.env[k];
  try { child = spawn(BIN(), args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); running.add(child); }
  catch (e) { cleanup(); return fail(500, 'agent_failed', `could not start opencode (${e.message}). Is it installed? OPENCODE_BIN can point to it.`); }

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
  const send = o => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(o)}\n\n`); };
  send({ model, effort, adjusted });
  let text = '', errTail = '', buf = '', steps = 0, finished = false;
  const end = o => { if (finished) return; finished = true; clearTimeout(timer); send(o); res.end(); stop(child); };
  child.on('exit', () => { running.delete(child); cleanup(); });
  child.on('close', () => { running.delete(child); cleanup(); });   // a spawn error emits close, never exit
  const timer = setTimeout(() => end({ error: { code: 'agent_failed', message: `no answer from the agent in ${TIMEOUT_MS() / 1000}s` } }), TIMEOUT_MS());
  res.on('close', () => { if (!finished) { finished = true; clearTimeout(timer); stop(child); } });   // Cancel / Stop
  child.on('error', e => end({ error: { code: 'agent_failed', message: `could not start opencode (${e.message}). Is it installed? OPENCODE_BIN can point to it.` } }));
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
}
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
// the agent and everything it started (its own process group): TERM, then KILL if it is still there after 3 s
const running = new Set();
function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
  setTimeout(() => { if (child.exitCode === null && !child.signalCode) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } }, 3000).unref();
}
// the server is going away: no agent outlives it
for (const sig of ['exit', 'SIGINT', 'SIGTERM']) process.on(sig, () => { for (const c of running) { try { process.kill(-c.pid, 'SIGKILL'); } catch {} } if (sig !== 'exit') process.exit(130); });
module.exports = { handleAgent, nearestLevel };
