// The research agent: a learner's question can be researched by an opencode agent before the teacher answers it.
// It runs `opencode run` with the read-only "plan" agent (web search, web fetch, and reading files in AGENT_DIR; it
// never edits anything) on the teacher's own OpenCode Go model, and streams its steps to the browser. Its findings go
// to the teacher as marked, untrusted context; the teacher still does all the drawing. If the agent fails, the
// question fails with the reason: nothing else answers in its place.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BIN = () => process.env.OPENCODE_BIN || 'opencode';
const TIMEOUT_MS = () => Number(process.env.AGENT_TIMEOUT_MS) || 240000;
// where the agent works: AGENT_DIR (a folder of yours it may read), else an empty folder of its own (web only)
function workDir() {
  if (process.env.AGENT_DIR) return process.env.AGENT_DIR;
  const d = path.join(os.tmpdir(), 'whiteboard-agent');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const PROMPT = (question, context) => `You are the research assistant of a whiteboard teacher. A learner asked the question below during a lesson. Research it with your tools (web search, web fetch${process.env.AGENT_DIR ? ', and the files in this folder' : ''}) and report what you found, for the teacher to explain. Do not modify any file and do not run commands that change anything.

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
  // the agent runs on OpenCode Go (opencode's own provider): the teacher's model must be one of its models
  let list; try { list = await agentModels(); } catch (e) { return fail(502, 'agent_failed', 'could not read the OpenCode Go model list: ' + e.message); }
  const info = list.find(m => m.id === model);
  if (!info) return fail(400, 'agent_model', `the research agent runs on OpenCode Go models, and ${model || 'no model'} is not one of them`);
  const effort = typeof body.effort === 'string' ? body.effort : '';
  if (effort && !info.efforts.includes(effort)) return fail(400, 'agent_model', `${model} has no reasoning level “${effort}” (it has: ${info.efforts.join(', ') || 'none'})`);
  const args = ['run', '-m', `opencode-go/${model}${effort ? '#' + effort : ''}`, '--agent', 'plan', '--archived', '--format', 'json', PROMPT(question, String(body.context || '').slice(0, 4000))];
  let child;
  try { child = spawn(BIN(), args, { cwd: workDir(), stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { return fail(500, 'agent_failed', `could not start opencode (${e.message}). Is it installed? OPENCODE_BIN can point to it.`); }

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
  const send = o => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(o)}\n\n`); };
  let text = '', errTail = '', buf = '', steps = 0, finished = false;
  const end = o => { if (finished) return; finished = true; clearTimeout(timer); send(o); res.end(); try { child.kill('SIGTERM'); } catch {} };
  const timer = setTimeout(() => end({ error: { code: 'agent_failed', message: `no answer from the agent in ${TIMEOUT_MS() / 1000}s` } }), TIMEOUT_MS());
  res.on('close', () => { if (!finished) { finished = true; clearTimeout(timer); try { child.kill('SIGTERM'); } catch {} } });   // Cancel / Stop
  child.on('error', e => end({ error: { code: 'agent_failed', message: `could not start opencode (${e.message}). Is it installed? OPENCODE_BIN can point to it.` } }));
  child.stderr.on('data', d => { errTail = (errTail + d).slice(-1500); });
  child.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      const p = j.part || {};
      if (j.type === 'tool_use' && p.type === 'tool') { steps++; send({ step: stepLine(p) }); }
      else if (j.type === 'text' && typeof p.text === 'string') text += (text ? '\n' : '') + p.text;
      else if (j.type === 'error') errTail = JSON.stringify(j.error || j).slice(0, 500);
    }
  });
  child.on('close', code => {
    if (code === 0 && text.trim()) return end({ done: true, text: text.trim().slice(0, 8000), steps });
    const why = errTail.split('\n').map(l => l.trim()).filter(Boolean).pop() || '';
    end({ error: { code: 'agent_failed', message: code === 0 ? 'the agent finished without any findings' : `opencode stopped (exit ${code})${why ? ': ' + why.slice(0, 300) : ''}` } });
  });
}
module.exports = { handleAgent };
