# Boardy — Live-Tested Gaps Report

**Date:** 9 Dec 2026 · **Branch:** `docs/functional-gaps-live-report`
**Method:** every gap below was tested against the *running* application — HTTP probes
(`curl`), headless Chrome 158 (CDP, real keyboard/mouse input), and direct calls into
`links.js` / `sandbox.js`. No LLM chat calls were spent; no user data was deleted
(temp test files were created and removed, counts verified). Only findings that
**reproduced live** are marked ✅ Confirmed. Code-only suspicions are labelled as such.

**Environment:** main server on `http://127.0.0.1:5173` (already running), LAN IP
`192.168.0.126`, Node v24.22.1, ~258 session files / 5.3 MB in `sessions/` at
first probe (259 non-inflight + 99 `.inflight.json` sidecars by re-test).

---

## Gap list and verdicts

| # | Gap (from review) | Live test | Verdict |
|---|---|---|---|
| F1 | Question-tree focus theft (`chat.js:603-615`) | Headless Chrome: focus `.qtHead`, flip turn state, wait for app's own 600 ms poll | ✅ **Confirmed** |
| F2 | Mic button keyboard-inoperable (`dictate.js:90-93`) | CDP real Enter key vs real mouse hold | ✅ **Confirmed** |
| F3 | Fetches hang forever with no timeout (`quickText`, popup `streamText`, voice status) | Hanging-fetch stub in page; 1.5 s race | ✅ Confirmed (`quickText`, popup) · code-only (voice poll) |
| F4 | Dictation parses JSON before `res.ok`, masks errors (`dictate.js:35-37`) | HTML 502 page fed to `dictation('start')` in page | ✅ **Confirmed** |
| F5 | No authentication; LAN exposure with `HOST=0.0.0.0` (`server.js:42-51`) | `curl` probes + second instance on LAN IP | ✅ **Confirmed** (severity conditional on `HOST`) |
| F6 | No CSP/SRI; `window.__wbt` in prod; KaTeX `trust` not explicit | Response headers, served HTML/JS, runtime `window.__wbt` | ✅ **Confirmed** (KaTeX `trust`: code-only) |
| F7 | Sandbox egress broader than claimed; real API key inside sandbox (`sandbox.js:89,156`) | Generated a real profile/env via `sandbox.prepare()` | ✅ **Confirmed** (by generation, no agent run) |
| F8 | Link-context stall; abort not threaded (`links.js:399-451`, `server.js:282-290`) | `links.readLinks()` on 5 s-delay and 404 URLs | ⚠️ **Partially confirmed** |
| F9 | Sessions listing re-reads all files synchronously (`server.js:552-578`) | Timing at 258 files, then +200 files (cleaned up) | ⚠️ **Partially confirmed** — real, but low impact today |
| F10 | TTS job ignores client disconnect (`server.js:775-799`) | Abort mid-generation, re-request same text | ✅ **Confirmed** |
| F11 | Popup Markdown re-rendered per delta — O(n²) (`popup.js:262`) | Timed `mdToHtml` one-shot vs paint pattern in page | ✅ **Confirmed** (material only for long answers) |
| F12 | CSS a11y/mobile: focus outline none, 14 px inputs, labels hidden on mobile | Computed styles in desktop + 400 px emulation | ✅ **Confirmed** |

Not live-tested (no faithful reproduction attempted — expensive/unsafe or tooling absent):
Safari <16.4 parse failure (no old Safari at hand); Maya head-of-line blocking/reload;
agent stdout OOM; sandbox escape attempt; `learningHistory` delete-race crash;
board-bridge forgery (subsumed by F5's missing auth).

---

## Classification: are these functional gaps?

Not all of them. Collapsing every finding under "functional" would mislead: a
*functional* gap means a user-visible behaviour is wrong or a feature is
unreachable. Security posture and performance defects produce correct output
at unsafe exposure or excessive cost — real gaps, but not functional ones.

| # | Category | Why |
|---|---|---|
| F1 Focus theft | **Functional** (keyboard/AT users) | Focus is silently lost while using the Questions panel — keyboard interaction is broken |
| F2 Mic button | **Functional** | Feature unreachable by keyboard/switch users (mouse and hold-E work) |
| F3 Hanging fetches | **Functional** (reliability) | Spinner forever, no error or recovery except Stop/reload |
| F4 Dictation error masking | **Functional** (minor) | User sees a `SyntaxError` instead of the real HTTP error |
| F12 (touch part) | **Functional** (touch users) | "Ask whiteboard" popups are right-click-only — unreachable on touch input |
| F8 Link stall | Performance | Correct answer, delayed ≥5.7 s by an uncancellable fetch |
| F9 Session scan | Performance | Correct list, tens of ms today; cost grows with total session bytes |
| F10 TTS disconnect | Performance | Correct audio, but a dead client's job still blocks the queue |
| F11 Popup repaint | Performance | Correct rendering, O(n²) main-thread cost on long answers |
| F5 No auth / `HOST` | Security | Works as designed locally; exposure only if bound beyond loopback |
| F6 CSP/SRI/`__wbt` | Security | No malfunction until/unless exploited |
| F7 Sandbox egress/key | Security | Agent functions correctly; the sandbox boundary is wider than documented |
| F12 (rest) | Accessibility presentation | 14 px inputs, hidden labels, no `role="log"`/SVG labelling |
| Appendix B | Process / docs | No tests or CI, dependency CVEs, branch hygiene, README/env drift, no LICENSE |

**Count:** 5 of 12 findings are functional (F1, F2, F3, F4, and the touch-input
part of F12); 4 are performance (F8–F11); 3 are security (F5–F7); F12's remainder
is accessibility presentation. Appendix B is entirely non-functional.

**Scope caveat:** this round spent no LLM calls, so the core teaching loop —
ask → talk + draw, plans/courses, side questions, tab drilling, replay, learner
profile updates, MCP drawing — was **not** functionally tested. Verified working
live: TTS audio generation, dictation start/stop, `/api/sessions` and
`/api/history`, and static serving.

---

## Confirmed findings in detail

### F1 — Focus theft in the question tree ✅

Seeded one active tree turn in the live page (no LLM call), focused the
`.qtHead` button, flipped the turn state, and waited — the app's own 600 ms
`renderTreeSoon` poll did the rebuild:

```
focusedBefore: true → sameNodeAfter: false → oldNodeConnected: false
→ focusLostToBody: true (document.activeElement === BODY), newHeadExists: true
```

Anyone keyboard-navigating the Questions panel loses focus to the top of the
page on the next state change. Fix: skip/reconcile the `innerHTML` swap while
focus is inside `#qtree` (`chat.js:613`).

### F2 — Mic (🎙️ Speak) button is dead for keyboard users ✅

Real CDP input against the focused `#micBtn`:

```
Enter key (keydown+keyup):  calls: []                 micState: idle
Mouse press-and-hold:       calls: [/api/dictation/start]   micState: listening
Mouse release:              calls: […, /api/dictation/stop] micState: idle
```

The button only listens to `pointerdown/up`; `click` is `preventDefault`-ed
(`dictate.js:90-93`), and native Enter/Space activation produces a click — so
keyboard and switch users get nothing. (Hold-E still works; this is the button.)

### F3 — `quickText` and popup `streamText` can hang forever ✅ (voice poll: code-only)

With `window.fetch` stubbed to a never-resolving promise, both raced against
1.5 s: **still pending** — neither function installs its own timeout; they only
settle if the caller aborts. Some callers do abort (new suggestion supersedes;
popup close) and several `quickText` callers pass
`AbortSignal.timeout(300000)` (`learner.js:122,164`, `memory.js:151`,
`supert.js:87`), so those paths do time out after 5 min. The strongest case is
session-title naming, which passes **no signal at all** (`settings.js:282-284`)
— a hung answer leaves the fallback title with no recovery but Stop/reload.
The voice status poll (`public/voice.js:83-86`) is worse on
paper — `polling` stays `true` forever behind a hanging fetch, blocking all
later checks — but that one was **not** runtime-reproduced here.

### F4 — Dictation error masking ✅

Fed a proxy-style HTML 502 into `dictation('start')` in the live page:

```
SyntaxError: Failed to execute 'json' on 'Response': Unexpected token '<', "<html><bod"...
```

`res.json()` runs before `res.ok` (`dictate.js:35-37`), so a non-JSON error
page throws a confusing SyntaxError instead of `HTTP 502 …`. Two-line fix:
check `res.ok` first.

### F5 — No authentication on the local API ✅

```
GET /api/sessions (no Origin — any non-browser client)   → 200
GET /api/sessions (Origin: https://evil.example)          → 403
GET /api/sessions (Host: evil.example)                    → 403
```

Second throwaway instance with `HOST=0.0.0.0 PORT=5199`:

```
curl http://192.168.0.126:5199/api/sessions  (no Origin) → 200
… same with foreign Origin                               → 403
```

On loopback this is a deliberate local-trust design; note with `ANY_HOST`
(`HOST=0.0.0.0`) the Host check is skipped entirely (`server.js:46`), so a
no-Origin client passes regardless of Host. But with `HOST=0.0.0.0`
any LAN device using a non-browser client gets full API access — including
spending the owner's LLM keys via `/api/chat` — and the README documents
`HOST` with no warning. Instance stopped after the probe; main server untouched.

### F6 — No CSP, no SRI, `__wbt` exposed ✅

- `GET /` headers: only `Cross-Origin-Opener-Policy` / `Embedder-Policy` — **no `Content-Security-Policy`**.
- Served HTML: KaTeX (script `index.html:12` **and** CSS `:11`) and Google Fonts
  (`:10`) load with **no `integrity` attribute** (runtime check: `integrity: null` on every script).
- Runtime: `window.__wbt` present in the normal page, exposing
  `objs, camera, execCommand, selection, stopAll, send, lesson, steps, scrub,
  showStep, stepBy, exitScrub` (`settings.js:482`, verified in served JS and live page).
- KaTeX called without explicit `trust: false` (`shapes.js:219,224`, `popup.js:346`) — currently relying on KaTeX's safe default.

### F7 — Sandbox egress + in-sandbox API key ✅ (by profile generation)

Called the real `sandbox.prepare()` with a dummy key and inspected the result:

```
cmd: /usr/bin/sandbox-exec
allows general network-outbound: true                 ← (allow network-outbound), sandbox.js:89
denies metadata/private-LAN explicitly: false         ← no 169.254 / 192.168 / 10.* denial
denies localhost (except own ports): true
env carries OPENCODE_API_KEY verbatim: true           ← sandbox.js:156
```

So a sandboxed shell can reach LAN hosts and link-local metadata, and can read
the real OpenCode key from its environment. The key exposure is disclosed in
`sandbox.js:8-9`'s own header comment; the wider-than-README egress is the gap
(`README.md:261` says it cannot reach this computer). Probe folder removed afterwards.

### F8 — Link-fetch stall ⚠️ partially confirmed

`links.readLinks()` accepts **text only — no AbortSignal parameter exists**
(verified: `readLinks.length === 1`), and `/api/chat` awaits it with no deadline.

Live timings:

```
https://httpbin.org/delay/5        → 5,698 ms answer stall (direct fetch dominates)
https://example.com/no-such-page…  → 822 ms (404 → DuckDuckGo fallback, fast this time)
```

**Confirmed:** a slow linked page stalls the answer by at least its fetch time,
and nothing can cancel it. Per-stage timeouts do exist (8 s `request` deadline,
`links.js:12,55-62`; 15 s Tavily, `links.js:310`) and the lower layers accept an
abort signal (`links.js:93`) — but `readLinks`/`readCached` (`links.js:427-451`)
drop it, and there is no *overall* caller deadline; `/api/links` is a second
no-signal caller (`server.js:532`). **Not reproduced:** the review's ~30–45 s worst case
(8 s fetch → 15 s Tavily → 2 searches). That bound is arithmetic from the code
timeouts, not a measured run.

### F9 — Session listing is a synchronous full scan ⚠️ partially confirmed

`listSessions()` re-reads and re-parses every session file synchronously
(`server.js:552-566`), and `learningHistory()` (`server.js:569-591`) then
re-reads each listed session again — it stops after collecting 8 and skips the
excluded/no-message ones, so it is a second pass over most files, not all.

Measured live (258 files, 5.3 MB): `/api/sessions` ≈ **54–105 ms**, `/api/history`
≈ 49–56 ms. After temporarily adding 200 small copies (458 files): ≈ 60–72 ms /
60–62 ms — then all copies removed, count verified back at 258.
**Verdict:** the blocking full-scan is real in code, but impact today is tens of
milliseconds; it becomes a problem only as total session bytes grow (and the
unguarded second read in `learningHistory` remains a theoretical 500 on a
mid-scan deletion — not reproduced).

### F10 — TTS generation continues after the client disconnects ✅

Unique phrase, Kokoro voice. Client aborted at 1 s; identical re-request:

```
Server X-Gen-Ms: 10604 ms      Second request wall time: 9.58 s
```

The second request joined the *first* job: its wall time is the generation
time minus the ~1 s already elapsed, and total elapsed ≈ `X-Gen-Ms`. I.e. the
aborted client's job ran to completion in the single global chain, holding up
everyone behind it. (Disconnect is only checked after generation, `server.js:795`.)

### F11 — Popup Markdown painting is quadratic ✅ (long answers only)

`popup.js:262` re-runs `mdToHtml` over the *entire accumulated* answer per delta (gated to >6 grown chars or
whitespace-ending deltas, `popup.js:268` — so not literally every token).
Timed in the live page (65,000-char answer with maths):

```
one-shot mdToHtml(65k):            ~80 ms
paint pattern (200-char deltas):   ~11,010 ms total  (≈135× one-shot)
per-call: 3,250 chars ≈ 7.5 ms · 16,250 ≈ 28 ms · 65,000 ≈ 80 ms
```

A single call is near-linear; the *pattern* is O(n²). For short popup answers
(a few KB) this is invisible; for a multi-thousand-character answer it burns
seconds of main-thread time repainting.

### F12 — CSS accessibility/mobile gaps ✅

Computed styles in the live page (desktop, then 400 px emulation):

```
#messages role: null · #board role/aria-label: null   (board diagrams unreachable by AT;
                                                       chat text still readable, no log/live region)
#input font-size: 14px                                (iOS Safari zooms on focus)
#boardWrap:focus outline-style: none                  (rule at style.css:68; reachable because
                                                       JS sets tabIndex=-1, chat.js:688, and
                                                       click-to-focus-board focuses it)
400px width: #newBtn .lbl display: none               (labels hidden at ≤899px per style.css:81;
                                                       icon-only toolbar; titles don't fire on touch)
```

Right-click-only "Ask whiteboard" popups (no touch/long-press equivalent) were
confirmed from source (`popup.js:12-26`), not exercised with touch input.

---

## Appendix B — process/docs gaps (confirmed by command)

These are not functional bugs, but were re-verified live for completeness:

| Item | Evidence |
|---|---|
| No tests / CI / lint / types | `package.json:7-10` scripts = `start`, `dev` only; no `.github/`; no test/lint files tracked |
| 4 HIGH dependency vulns, none fixable | `npm audit`: `{"high": 4, "total": 4}` — `kokoro-js`, `@huggingface/transformers`, `sharp`, `tar` (independently re-verified) |
| Branch hygiene vs trunk-based rule | 33 local branches, **31 merged into `main`**, 18 remote — merged branches never pruned |
| 1000-line rule at the brink | `public/js/teacher.js` **988** lines, `server.js` **921** (`AGENTS.md:1` limit) |
| Undocumented env vars | Undocumented in **both** `.env.example` and README: `STRUCTURED_MODELS`, `PLANNER_TIMEOUT_MS`, `MAYA_LOAD_TIMEOUT_MS`, `OPENCODE_BIN`, `AGENT_DIR`, `AGENT_TIMEOUT_MS`, `BROWSE_BIN`, `BOARDY_BROWSE_PORT`, `HEX_CLI`, `OPENROUTER_API_BASE`. Documented in README prose/table but missing from `.env.example`: `VOICE_SCRIPT_MODEL`, `MAYA`, `MAYA_PYTHON`, `MAYA_MODEL`, `TTS`, `TTS_DTYPE`, `WHITEBOARD_URL`, `WHITEBOARD_OPEN`, `WHITEBOARD_OPEN_DELAY_MS` |
| Placeholder key suppresses warning | `.env.example:3` ships uncommented `OPENCODE_API_KEY=oc_sk_your_key_here`; warn condition `!API_KEY` is `false` for it (verified), so `cp .env.example .env` yields silent 401s |
| README drift | "last 8 turns" (`README.md:153`) vs whole-conversation (`:86`, `prompt.js:260`); "90 commands" cap (`:158`) is one depth only (actual 24–300, `teacher.js:153-161`); `hex` appears 0 times in README despite the dictation feature |
| No LICENSE file | `package.json` declares MIT; no `LICENSE` tracked |
| Untracked junk | `git status`: `?? .dev-resources/`, `?? meter.out` — neither in `.gitignore` |
| No backup/export | `sessions/` (5.3 MB), `learner/profile.json`, `opencode-sandbox/` are single-copy, git-ignored; delete is immediate `unlink` |

---

## Recommended fix order (from these confirmed results)

1. **F1 + F6 + F4** — minutes each, zero behaviour risk: focus guard in
   `renderTree`, CSP/SRI + gate `__wbt`, `res.ok` before `res.json()`.
2. **F5** — decide explicitly: document "loopback only — `HOST=0.0.0.0` exposes
   your API keys to the LAN" in README, or add a token. Restrict sandbox egress
   (F7) to the tool's real needs regardless.
3. **F3 + F8 + F10** — one shared pattern: caller-owned `AbortSignal` with a
   deadline, threaded through link fetch and TTS, so slow/hung work fails fast
   instead of stalling answers or queuing forever.
4. **F2 + F12** — keyboard-operable mic button (click-toggles dictate), visible
   `:focus-visible`, 16 px mobile inputs, `role="log"` / SVG labelling.
5. **F11** — incremental popup painting (append resolved blocks, don't re-render all).
6. **F9** — async, cached session listing once session bytes grow; guard the
   `learningHistory` second read.
7. **Appendix B** — the cheapest item on this list: a CI smoke check
   (`node --check` + boot) would have caught several of the above classes;
   prune merged branches; sync README/`.env.example` with the code.
