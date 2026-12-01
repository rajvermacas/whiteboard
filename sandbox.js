// The research agent's sandbox: each lesson has its own folder, opencode-sandbox/<lesson id>/, kept between questions,
// where the agent may do anything (shell, git clone, installing, running code, editing files). macOS's Seatbelt
// (sandbox-exec) is the wall: everything is denied by default; inside, the agent may read the system (not /Users,
// /Volumes, the temp folders, this project or the terminals: only its lesson folder, the folders its tools live in and
// AGENT_DIR), write only its lesson folder, and reach the internet but not this computer (no localhost, no unix sockets),
// except its own opencode server and Boardy's browse relay.
// opencode runs with a home of its own inside the folder (.home: its sessions, caches, tmp), so it never sees your
// opencode login, sessions or MCP servers; its config comes in OPENCODE_CONFIG_CONTENT and it signs in with
// OPENCODE_API_KEY (the agent can read that key). The server writes nothing inside a folder the agent can write (the
// agent could have left a symlink there): the home is made by the sandboxed shell.
// Its one MCP server is browse (a real Chrome for the agent), as Boardy's own browse: its own home in
// opencode-sandbox/.browse, its own relay port (BOARDY_BROWSE_PORT, 19989) and its own pairing, so it can only drive
// the Chrome profile paired with it (`node sandbox.js pair-browser`, from the Chrome profile kept for the agent),
// never the browsers your own browse is paired with. Its relay runs inside the sandbox too.
// Known limits: the agent can see other programs' command lines (as `ps` can), can listen on this computer's network
// addresses, and a process it detaches from its session outlives the run (still sandboxed; swept by its folder).
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, 'opencode-sandbox');
const BROWSE_DIR = path.join(ROOT, '.browse');
const BROWSE_PORT = () => Number(process.env.BOARDY_BROWSE_PORT) || 19989;
const BROWSE_BIN = () => process.env.BROWSE_BIN || path.join(process.env.HOME || '', '.local', 'bin', 'browse');
// Boardy's own browse: its home (where it keeps its pairing, relay token and sessions; the relay reads them from the
// home's usual places, so the XDG folders are set to exactly those) and its relay port. browse makes the folders.
function browseEnv() {
  const home = path.join(BROWSE_DIR, 'home');
  return { HOME: home, TMPDIR: path.join(home, 'tmp'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'), XDG_CACHE_HOME: path.join(home, '.cache'), OPENCODE_BROWSER_PORT: String(BROWSE_PORT()) };
}
const SESSION_RE = /^[\w-]{1,80}$/;   // as the server's own session ids
function lessonDir(session) {
  if (typeof session !== 'string' || !SESSION_RE.test(session)) throw new Error('no lesson id for the sandbox');
  return path.join(ROOT, session);
}
// a folder the server is about to use must be a real folder, not a symlink the agent left in its place
function ownFolder(d) {
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  try { fs.mkdirSync(d, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = fs.lstatSync(d);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${path.basename(d)} in opencode-sandbox is not a plain folder; remove it and try again`);
}

// The lesson's sandbox is removed with everything in it, its opencode session too, when the lesson is deleted. It is first renamed
// out of the way (only the server can write opencode-sandbox itself, so this cannot be undone by the agent), then
// deleted in the background, after lifting the locks and permissions the agent may have set on its files.
function removeLesson(session) {
  const d = lessonDir(session);
  if (!fs.existsSync(d)) return;
  const trash = path.join(ROOT, `.trash-${session}-${crypto.randomBytes(4).toString('hex')}`);
  fs.renameSync(d, trash);
  if (fs.lstatSync(trash).isSymbolicLink()) return fs.unlinkSync(trash);   // the agent put a link in its folder's place
  sweep(trash);   // anything still running in it
  execFile('/usr/bin/chflags', ['-R', 'nouchg,noschg', trash], () => execFile('/bin/chmod', ['-R', 'u+rwX', trash], () =>
    fs.rm(trash, { recursive: true, force: true }, e => { if (e) console.error(`opencode-sandbox: could not remove ${trash}: ${e.message}`); })));
}

// a port for the agent's private opencode server, free right now; if another program takes it first, the server fails
// to start and the question fails with that
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const q = p => '"' + String(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';   // a path as a Seatbelt string
const HIDDEN = ['/Users', '/Volumes', '/private/var/folders', '/private/tmp', '/private/var/tmp'];
function profile({ dir, ports, readable, browse = true }) {
  // every folder above the lesson folder may be looked at (not listed or read), so the folder's path resolves
  const ancestors = []; for (let d = path.dirname(dir); d !== path.dirname(d); d = path.dirname(d)) ancestors.push(d);
  const hidden = [...HIDDEN, ...HIDDEN.map(h => '/System/Volumes/Data' + h), __dirname];
  return `(version 1)
(deny default)
(allow process-exec process-fork)
(allow signal (target same-sandbox))
(allow process-info* (target same-sandbox))
(allow sysctl-read)
(allow pseudo-tty)
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.notification_center")
  (global-name "com.apple.system.logger") (global-name "com.apple.trustd") (global-name "com.apple.trustd.agent")
  (global-name "com.apple.TrustEvaluationAgent") (global-name "com.apple.SecurityServer")
  (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.dnssd.service") (global-name "com.apple.mDNSResponder") (global-name "com.apple.FSEvents")
  (global-name "com.apple.cfprefsd.daemon") (global-name "com.apple.cfprefsd.agent") (global-name "com.apple.sysmond"))
(allow system-socket)
;; an allow with a filter would win over the denies below, so the allow is plain (tested)
(allow network-outbound)
(deny network-outbound (remote unix-socket))
(deny network-outbound (remote ip "localhost:*"))
(allow network-outbound ${ports.map(p => `(remote ip "localhost:${p}")`).join(' ')})
(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
(allow network-bind network-inbound (local ip "localhost:*"))
(allow file-read*)
(deny file-read* ${hidden.map(h => `(subpath ${q(h)})`).join(' ')} (regex #"^/dev/(ttys|cu\\.|tty\\.)"))
(allow file-read-metadata ${ancestors.map(a => `(literal ${q(a)})`).join(' ')})
(allow file-read* ${[dir, ...readable].map(r => `(subpath ${q(r)})`).join(' ')})
${browse ? `(allow file-read* file-write* (subpath ${q(BROWSE_DIR)}))\n` : ''}(allow file-write* (subpath ${q(dir)}))
(allow file-read* file-write* file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (subpath "/dev/fd")
  (literal "/dev/dtracehelper"))
`;
}

// The agent's private opencode server is started inside the sandbox on its own port and password, and `opencode run`
// talks to it there (opencode's --standalone server would take a random localhost port the sandbox cannot name). The
// shell makes opencode's home (in the sandbox, so a symlink the agent left can only point back inside), and the
// server counts as up only once its own log says it listens on our port (not just anything answering there).
const SCRIPT = `set -u
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME" "$TMPDIR" || exit 1
log="$TMPDIR/serve-$BOARDY_PORT.log"; rm -f "$log"
"$BOARDY_OPENCODE" serve --hostname 127.0.0.1 --port "$BOARDY_PORT" >"$log" 2>&1 &
sv=$!
i=0
until grep -q "listening on http://127.0.0.1:$BOARDY_PORT" "$log" 2>/dev/null; do
  i=$((i+1))
  if [ $i -ge 150 ] || ! kill -0 $sv 2>/dev/null; then echo "the sandboxed opencode server did not start: $(tail -c 300 "$log")" >&2; kill -9 $sv 2>/dev/null; exit 1; fi
  sleep 0.1
done
# web search: opencode asks once which provider to use and keeps the answer; nobody is here to answer, so the answer
# "allow" (any of OpenCode's providers, as "random") is kept in the agent's own opencode database before it starts
db="$XDG_DATA_HOME/opencode/opencode.db"; now=$(date +%s)000; v='"random"'
/usr/bin/sqlite3 "$db" "insert into kv values ('websearch:provider', '$v', $now, $now) on conflict(key) do update set value = excluded.value" || { echo "could not turn on web search in $db" >&2; kill -9 $sv; exit 1; }
"$BOARDY_OPENCODE" run --server "http://127.0.0.1:$BOARDY_PORT" "$@"; rc=$?
kill -9 $sv 2>/dev/null
exit $rc`;

// the folders the agent's tools live in, as real paths: never the home itself, a folder above it, or one of the
// home's folders that hold other programs' data and logins (~/.local, ~/.config, ~/Library) or this project
function toolFolder(p) {
  const r = fs.realpathSync(p), home = fs.realpathSync(process.env.HOME || '/');
  const within = b => r === b || r.startsWith(b + path.sep);
  if (r === home || home.startsWith(r + path.sep) || r === path.join(home, '.local')) return '';
  if ([path.join(home, '.local', 'share'), path.join(home, '.local', 'state'), path.join(home, '.config'), path.join(home, 'Library'), __dirname].some(within)) return '';
  return r;
}

// Everything one agent run needs: the lesson folder (made on first use), the command, arguments and environment to
// spawn. `opencodeBin` must be an absolute path to the opencode executable.
// browse: whether the agent gets its Chrome (facts mode does not: it only searches and reads pages)
async function prepare({ session, agentId, permission, description, opencodeBin, apiKey, agentDir, browse }) {
  if (browse && !hasBrowse()) throw new Error(`browse was not found at ${BROWSE_BIN()} (the agent's browser). Install it, or point BROWSE_BIN to it.`);
  if (!apiKey) throw new Error('the sandboxed agent needs OPENCODE_API_KEY in .env (opencode signs in with it there)');
  const dir = lessonDir(session);
  ownFolder(dir); ownFolder(BROWSE_DIR);
  const home = path.join(dir, '.home');
  const xdg = { XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: path.join(home, '.local', 'state') };
  const config = { agent: { [agentId]: { mode: 'primary', description, permission } }, mcp: { servers: browse ? { browse: { type: 'local', command: [BROWSE_BIN(), 'mcp'], environment: browseEnv() } } : {} } };
  const port = await freePort();
  // opencode's install folder, node's, and the PATH folders under /Users (nvm's node, ~/.local/bin…)
  const readable = new Set([toolFolder(path.dirname(path.dirname(opencodeBin))), toolFolder(path.dirname(path.dirname(process.execPath)))]);
  if (browse) readable.add(toolFolder(path.dirname(BROWSE_BIN())));
  for (const p of String(process.env.PATH || '').split(':')) if (p.startsWith('/Users/') && fs.existsSync(p)) readable.add(toolFolder(p));
  if (agentDir) readable.add(fs.realpathSync(agentDir));
  readable.delete('');
  const env = { ...xdg, HOME: home, TMPDIR: path.join(home, 'tmp'), PATH: process.env.PATH || '/usr/bin:/bin', OPENCODE_API_KEY: apiKey, OPENCODE_PASSWORD: crypto.randomBytes(24).toString('base64url'), OPENCODE_CONFIG_CONTENT: JSON.stringify(config), BOARDY_PORT: String(port), BOARDY_OPENCODE: opencodeBin, TERM: 'dumb' };
  for (const k of ['USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL']) if (process.env[k]) env[k] = process.env[k];
  return { dir, cmd: '/usr/bin/sandbox-exec', pre: ['-p', profile({ dir, ports: browse ? [port, BROWSE_PORT()] : [port], readable: [...readable], browse }), '/bin/sh', '-c', SCRIPT, 'boardy-agent'], env };
}

// What is left of a run: every process whose working folder is inside the lesson folder (a command the agent started
// and detached from its session, which a kill of its process group does not reach) is killed. Resolves when done, so
// the lesson's next run starts only after it.
function sweep(dir) {
  return new Promise(resolve => execFile('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-F', 'pn', '-u', String(process.getuid())], { maxBuffer: 8e6, timeout: 10000, killSignal: 'SIGKILL' }, (err, out) => {   // a stuck lsof never holds up the lesson's queue
    let pid = 0;
    for (const line of String(out || '').split('\n')) {
      if (line[0] === 'p') pid = Number(line.slice(1));
      else if (line[0] === 'n' && pid && pid !== process.pid && (line.slice(1) === dir || line.slice(1).startsWith(dir + '/'))) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    }
    resolve();
  }));
}
const hasBrowse = () => fs.existsSync(BROWSE_BIN());
module.exports = { prepare, removeLesson, lessonDir, sweep, hasBrowse, ROOT };

// `node sandbox.js pair-browser`: pairs a Chrome profile with Boardy's own browse, inside the sandbox (so its relay is
// started there). It prints a one-time code; redeem it in the browse extension of the Chrome profile kept for the agent.
if (require.main === module) {
  if (process.argv[2] !== 'pair-browser') { console.error('usage: node sandbox.js pair-browser'); process.exit(2); }
  if (!fs.existsSync(BROWSE_BIN())) { console.error(`browse was not found at ${BROWSE_BIN()}`); process.exit(1); }
  ownFolder(BROWSE_DIR);
  const { spawnSync } = require('child_process');
  const env = { ...browseEnv(), PATH: process.env.PATH, TERM: process.env.TERM || 'dumb' };
  const readable = [toolFolder(path.dirname(BROWSE_BIN()))].filter(Boolean);
  const r = spawnSync('/usr/bin/sandbox-exec', ['-p', profile({ dir: BROWSE_DIR, ports: [BROWSE_PORT()], readable }), BROWSE_BIN(), 'pair', '--wait-seconds', '600'], { env, stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}
