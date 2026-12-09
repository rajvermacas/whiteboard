/* Boardy — the home screen: the app opens on it, and clicking the Boardy wordmark opens it again over the board. Start a new lesson (with its first
 * question, or empty), continue the one open now, or open a recent one; Esc or ✕ goes back to the board. */
'use strict';
const homeDlg = $('#homeDlg');
const HOME_RECENT = 8;
async function openHome(why = 'user: Boardy') {
  dlog(why, '→ home');
  saveNow(); await saveToServer();
  const cur = lesson && !untouched() ? lesson : null;
  $('#homeContinue').hidden = !cur;
  if (cur) $('#homeCurTitle').textContent = cur.topic;
  const ul = $('#homeRecent'); ul.textContent = '';
  if (!homeDlg.open) homeDlg.showModal();
  $('#homeTopic').value = ''; $('#homeTopic').focus({ preventScroll: true });
  const list = (await listSessions()).filter(s => !(lesson && s.id === lesson.session))
    .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0)).slice(0, HOME_RECENT);
  if (!list.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = cur ? 'No other saved lessons yet.' : 'No saved lessons yet. Ask your first question above.'; ul.appendChild(li); return; }
  for (const it of list) {
    const li = document.createElement('li'), b = document.createElement('button'); b.type = 'button';
    const t = document.createElement('span'); t.className = 't'; t.textContent = it.topic;
    const m = document.createElement('span'); m.className = 'm';
    m.textContent = `${ago(it.updatedAt)} · ${it.messages} question${it.messages === 1 ? '' : 's'}`;
    b.append(t, m); b.onclick = async () => { dlog('user: home → open', it.id); homeDlg.close(); await resumeSession(it.id); };
    li.appendChild(b); ul.appendChild(li);
  }
}
$('#homeBtn').onclick = () => openHome();
$('#homeClose').onclick = () => homeDlg.close();
$('#homeContinueBtn').onclick = () => homeDlg.close();
$('#homeAll').onclick = () => { homeDlg.close(); openSessions(); };
// a new lesson: its first question is asked right away (and names it); without one it starts empty, ready to type
$('#homeStart').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#homeTopic').value.trim();
  dlog('user: home → new lesson', q ? JSON.stringify(q) : '(empty)');
  homeDlg.close(); await newSession();
  if (q) { input.value = q; $('#composer').requestSubmit(); } else input.focus();
});
// back to the board (✕, Esc, Continue): there is always a lesson under it
homeDlg.addEventListener('close', () => { if (!lesson) newSession(); else if (!$('#sessDlg').open && document.activeElement !== input) focusBoard(); });
