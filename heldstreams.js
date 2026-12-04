// Boardy — a lesson answer's stream kept on the server. The browser names each answer stream (hold: <id>); the model
// goes on answering when the browser stops reading (another lesson was opened, the page reloaded), and everything it
// sent is kept, so the browser can read the whole stream again later (GET /api/chat/held/<id>) and pick up straight
// away instead of asking the model again. Stop (DELETE) ends it. Every hold goes after HOLD_MS (2 h from its start
// while it is still running, from its end once finished), at most MAX_HELD streams; an unknown or expired id is a 404.
'use strict';
const HOLD_MS = 2 * 60 * 60 * 1000, MAX_HELD = 40, MAX_BYTES = 8_000_000;
const held = new Map();   // id → { headers (null until the model starts answering), fail, chunks, bytes, done, at, ac, readers:Set<res> }
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const validId = id => typeof id === 'string' && ID.test(id);

function sweep() {
  const now = Date.now();
  // a hold nobody read again is dropped after HOLD_MS, running or finished: a leak (a reload whose new page took the
  // continuation path, a lesson never reopened) is bounded in time whatever it holds, not only in number
  for (const [id, h] of held) if (now - h.at > HOLD_MS) { h.ac.abort(); end(h); held.delete(id); }
  while (held.size > MAX_HELD) {   // the oldest finished one goes first, then the oldest of all
    const old = [...held].find(([, h]) => h.done) || [...held][0];
    old[1].ac.abort(); end(old[1]); held.delete(old[0]);
  }
}
setInterval(sweep, 60_000).unref();

function end(h) { h.done = true; h.at = Date.now(); for (const r of h.readers) { if (!r.headersSent) head(h, r); r.end(); } h.readers.clear(); }
// made as the request comes in (before links are read and the web is searched), so a reader that comes back while
// those run waits for the answer. ac: the upstream request's AbortController (aborted by DELETE, or when evicted)
function start(id, ac) {
  if (held.has(id)) throw new Error('a held stream with that id already exists');
  const h = { headers: null, fail: null, chunks: [], bytes: 0, done: false, at: Date.now(), ac, readers: new Set() };
  held.set(id, h); sweep();
  return h;
}
// the model is answering: readers get the stream's headers, then its chunks
function open(h, headers) { h.headers = headers; for (const r of h.readers) head(h, r); }
// the request failed before any answer: every reader gets the same error the first one would have
function fail(h, status, body) { h.fail = { status, body }; end(h); }
function head(h, r) {
  if (h.headers) r.writeHead(200, h.headers);
  else { const f = h.fail || { status: 502, body: { error: { code: 'cut_off', message: 'The answer stopped before it began.' } } }; r.writeHead(f.status, { 'Content-Type': 'application/json' }); r.write(JSON.stringify(f.body)); }
}
function push(h, chunk) {
  if (h.done) return;
  h.bytes += chunk.length;
  if (h.bytes > MAX_BYTES) { h.ac.abort(); push0(h, Buffer.from(`data: ${JSON.stringify({ error: { code: 'too_long', message: 'The answer grew too long to keep.' } })}\n\n`)); end(h); return; }
  push0(h, chunk);
}
function push0(h, chunk) { h.chunks.push(chunk); for (const r of h.readers) r.write(chunk); }
// GET: everything so far, then the rest as it comes
function read(id, res) {
  const h = validId(id) && held.get(id);
  if (!h) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'gone', message: 'The server no longer has the rest of this answer (it was restarted, or the answer is too old).' } })); return; }
  if (h.done) { head(h, res); for (const c of h.chunks) res.write(c); res.end(); return; }
  if (h.headers) { head(h, res); for (const c of h.chunks) res.write(c); }
  h.readers.add(res); res.on('close', () => h.readers.delete(res));
}
function stop(id) {
  const h = validId(id) && held.get(id);
  if (h) { h.ac.abort(); end(h); held.delete(id); }
}
module.exports = { validId, start, open, fail, push, end, read, stop };
