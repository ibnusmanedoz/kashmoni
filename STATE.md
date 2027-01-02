# Kash Moni AI — project state

What: the user's own personal AI agent (Android app + PC browser extension + a Python
helper in Termux). Source of truth for *where code lives* is CODEMAP.md — read that first.

How to work: edit `pc/extension/*` (shared), mirror sidepanel.html changes in web/index.html,
never edit generated files (`web/app.js`, `web/app.css`, `web/shared/`, `app/src/main/assets/app/`).
Check: `node --check` on changed .js, `python3 -m py_compile` for the helper, then `bash build-web.sh`.
Ship: commit + push → GitHub Actions builds the APK (~8 min). `VERSION`/versionCode come from the build number.

Version / live: rolling APK on the `latest` release of ibnusmanedoz/kashmoni; CI builds from main.
Last shipped: build-98 (2027-01-01 07:18Z, run 98 green, APK 80.8 MB: voice orb overlay + phone `scroll`). Before: build-97 (2027-01-01, wake word starts a new chat; run 97 green). Pending: build-98 (voice orb + scroll, uncommitted at time of writing); build-94 (2027-01-01, wake diagnostics); build-95 (mic handed back while sound plays / app open / on a call); build-96 (2027-01-01, released: tag build-96, run 96 green, APK 80.8 MB; Claude's hands-free v2 patch: silent Vosk wake word, spoken replies, phone control + notifications - see below). build-92 (2027-01-01, sound-alike matcher); build-93 (wake diagnostics in the notification + PC Hands-free block). Earlier: build-91 - background wake word (WakeService). Earlier: build-90 video attachments (ext 1.5.11), build-87 Android helper Test fix, build-77 rollback of the 2026-12-29 agent features. Helper python 1.8.0.

Recent changes (newest first)
- **2027-01-02 (audit fix): approval gate hardened - no auto-yes.** confirmMode is only `safe` (default: 16 read-only tools run, all 21 others ask every time) or `always`; old `never`/`risky` values migrate to `safe`. Side panel: generated-file save asks, preview open does not. Browser relay (`background.js`) auto-runs a job only when the daemon marked it `approved: "voice"` after the spoken gate (push-to-talk key + enrolled voiceprint + spoken code word); otherwise a Chrome notification with Approve/Deny asks (90 s, fail closed). Daemon dist rebuilt and reinstalled to `~/.kashmoni/agent/`. Voice + agent services were inactive at the time.
- **2027-01-02 (later): better voice, barge-in, push-to-talk hotkey (installed & live, not yet committed).** `km_voice.py`: speech is now the free Microsoft Edge neural voice via `edge-tts` -> mp3 -> ffmpeg -> paplay (Piper only as offline fallback); config keys `tts` (`edge`), `edge_voice` (`en-GB-HollieNeural`), `edge_rate`, `barge_in_score`. Barge-in: speech-band energy while it talks stops playback and `POST /cancel`s the daemon turn (also `POST /stop`); talking again while a `/turn` is still in flight cancels that turn and sends the new text (`daemon_busy()`, `turn_active`). Voiceprint module (sherpa-onnx `campplus_sv_en.onnx`, 512-d, cosine 0.55) loads but `voiceprint_enforce` is off until enrollment; `pc/voice/km_enroll.py` + `enroll_passage.txt` do the enrollment (NOT run yet). **Push-to-talk:** `~/.local/bin/km-talk` POSTs `/wake` (starts the service if it is down), installed as GNOME custom shortcut **Super+K** (the Windows key) by `pc/voice/km-hotkey.sh install '<Super>k'` (also `status` / `test` / `remove`; writes the relocatable schema `...media-keys.custom-keybinding:/org/.../km-talk/`). Tested: shortcut listed in gsettings, km-talk run -> log `state -> listening`, event `wake hotkey:true`. Pressing it while it speaks = barge-in.
- **2027-01-02: voice conversation follow-up ("responds and disappears" fix, installed & live).** `pc/voice/km_voice.py`: after an answer the service no longer drops to idle. `send_turn(text, followup=0)` queues `Req("followup", n+1)` and sets state `listening`; new `_serve` branch `followup` records with `wait_start_s=followup_s`, strips a repeated wake word (and re-listens if only "hey jarvis" was said), drops too-quiet whisper hallucinations (`followup_min_level`), then starts the next turn with `followup=n`. New config keys in `~/.kashmoni/voice/config.json`: `followup` true, `followup_s` 12, `followup_max` 8, `followup_min_level` 0.04, `followup_guard_s` 1.5, `tail_guard_window_s` 1.5. `record(..., tail_guard_for=)` now only drops an echo-tail blip in the first `tail_guard_for` seconds of the call (default `tail_guard_window_s`), so a short real command ("stop", "yes") said later is no longer swallowed as the wake tail. Tested: unit sims (`/tmp/test_followup.py` 6 cases, `/tmp/test_tailguard.py`) + live `/ask "what is 9 times 9"` → thinking → speaking → listening ~12 s → idle.
- **2027-01-02: voice parity with the side panel + wake fixes (adbb789, installed & live).** Daemon `daemonRunTool` now allows `generate_image` (same OpenRouter image model; auto `save_path` `images/<slug>-<stamp>.png`; only text returned to the model/voice chat) and refuses `create_3d_model` with a plain `Error:` string. `km_agent_import.mjs` keeps `confirmMode` on re-import and merges voice-saved memories into the extension's list. `km_voice.py`: `record(tail_guard=True)` after wake (drops echo tail), `_wake_verify()` gate, `strip_wake` no longer eats "Cash flow is bad", bare jarvis/kash in `pkeys`. Live tests on :8791: call_api GitHub repos OK (17 s), generate_image OK → `~/KashMoniProjects/fox-icon/fox-icon.png`. Services `kashmoni-agent` + `kashmoni-voice` active.
- **2027-01-02: voice agent now drives Brave (relay in the extension background worker, ext 1.5.14, f4437e4 + 9e94069).** `background.js` is a module service worker: imports `runTool` from `js/tools.js`, long-polls helper `/browser/next`, auto-restarts on a 1-min `km-relay` alarm. Works with the side panel closed. Removed `startBrowserRelay` from sidepanel.js. `/home/kash/kashmoni` (the clone Brave loads the extension from) is pulled to 9e94069 and Brave was restarted (now also with `--remote-debugging-port=9222 --restore-last-session`). `~/.kashmoni/agent/config.json` now has top-level `"confirmMode": "never"` (the daemon reads CFG.confirmMode, not CFG.settings) — voice turns never stop for a permission question. Live test through :8791 /turn passed: list_tabs -> open_url -> read_page, helper `/info` browser_relay=true.
- **Open (2027-01-02):** live test of the follow-up conversation by voice (needs Kash to talk); follow-up window length is `followup_s` (12 s) and it keeps listening up to `followup_max` (8) turns in a row. Live wake-phrase test after the tail-guard/verify-gate fix (mic test needed) + `wake_min_logprob`/`wake_threshold` tuning; voice-saved memories reach the side panel only at the next import (no write-back to the extension's storage); kashmoni-voice idles at ~18% CPU / ~970 MB RSS; no autostart for voice+wave at login; possible pipewire virtual-mic conf conflicts; mic in `~/.kashmoni/voice/config.json`. Extension is loaded from `/home/kash/kashmoni/pc/extension` (docs clone) — after editing the extension, `git -C ~/kashmoni pull` and reload the extension in Brave (chrome://extensions) or restart Brave.
- **2027-01-02: wake phrase re-fire fix + full-screen waveform overlay (pushed 4912dcb, 07008eb; installed).** km_voice.py: wake transcribe uses `hotwords` ("Hey Kash, Kash Moni"), `wake_min_logprob` -1.1 rejects unsure matches, matcher accepts more Whisper spellings (a/o/oh/ok/okay/yo/y lead-ins, wrong first consonant k~g/j/c, s->S). km_wave.py rewritten: full-screen 1920x1080 overlay, transparent (alpha 0) and 0% CPU when idle, fades to 0.9 + 44-bar waveform while listening/thinking/speaking/asking (~3-5% CPU, 41 MB), clicks pass through (empty X input shape; python-xlib) so no right-click/drag - stop with `pkill -f "[k]m_wave.py"`. Tk ignores `-alpha` set before the window is mapped: re-applied after <Map>. Live-tested with the voice service: `/say` -> screen dims + green bars, back to invisible when idle. kashmoni-voice restarted with the new km_voice.py; daemon dist re-committed from build.sh. NOT yet live-tested by Kash saying "Hey Kash" (watch `journalctl --user -u kashmoni-voice -f`, look for `wake heard:` + `wake_cooldown`/`last_phrase_at`). Watch for false wakes on "hey guys"/"hey josh" and raise `wake_min_logprob` if needed.
- **2027-01-02: voice hum filter + wake gate + waveform pill.** km_voice.py: biquad notch 100/200 Hz + 200 Hz HPF on the mic stream, `_heal_audio` restart thread, band-energy wake gate (`wake_snr`, `wake_hi_min`) — 0 false wakes in 50 s (was 15/35 s). New km_wave.py pill (autostart `kashmoni-wave.desktop`): idle 0.3-0.7% CPU / 39 MB, animating ~4% / 39 MB. NOT yet tested with a real human voice — needs Kash to say "Hey Kash".
- **2027-01-02: voice wake word is now "hey kash" (+ "kash moni")**, via tiny.en phrase check in km_voice.py; hey_jarvis threshold 0.4. Live-tested end to end.
- **2027-01-02: PC voice sidecar + agent daemon committed (04eae19).** New `pc/voice/` (km_voice.py, :8790) and `pc/daemon/` (agent_main.mjs, :8791); both installed as systemd --user units on Kash's PC (kashmoni-voice, kashmoni-agent). Voice confirm fixes: echo drain of our own question, 3 retries in 18 s, speech_level gate 0.05 (silence -> no answer), tolerant yes_no (first 3 words). Tested: synth 'Yes.' -> true; silence -> null (refuse); daemon /turn with synth yes -> confirm retried and completed. zenity fallback stays off unless KM_CONFIRM_ZENITY=1. CODEMAP updated (rows + change log).
- **2027-01-01 (10): Play Store installs work, paid buttons refused (build-101, released, run 101 green, APK 77.0 MB).** `kashmoni-playstore.patch` applied
  cleanly (`git apply`): `KMAccess.MONEY_APP` drops `vending` (Play Store was blocked entirely) and a new `PRICE`
  regex ($/₦/€/£ + digit, NGN/USD + digit, free trial, 1-tap, upgrade, redeem) blocks `click` on those labels when
  `pkg` is `com.android.vending`. CODEMAP updated. NOT device-tested.
- **2027-01-01 (9): Wake-word accuracy + call confirmation + orb above the nav bar (build-100, released 08:03Z, run 100 green, APK 77.0 MB).**
  Two user patches (`kashmoni-wake-fix.patch`, `kashmoni-navbar-fix.patch`) both failed `git apply` (WakeService /
  KMAccess moved since they were made) and were applied by hand. WakeService: grammar now `["<wake>","hey",
  "hey google","okay google","[unk]"]`, `k.setWords(true)`, AudioRecord `VOICE_RECOGNITION` (was
  VOICE_COMMUNICATION), wake only on a finished phrase + new `sure(json, want)` (text contains the phrase, every
  wake word conf >= 0.85) instead of partial results. `web/tools-android.js` PHONE description: read the on-screen
  name, ask the user, call only after a yes (bundle rebuilt with build-web.sh). KMAccess.orb(): overlay 190dp ->
  120dp, `lp.setFitInsetsTypes(0)`, `lp.y` = navigation-bar inset on API 30+ so it sits above the gesture strip.
  CODEMAP updated. Checks: build-web.sh OK, node --check OK. NOT device-tested.
- **2027-01-01 (8): Edge voice in hands-free replies + no approval prompts (build-99, released 07:54Z, run 99 green, APK 77.0 MB).** Two
  user patches applied: (1) `kashmoni-edge-voice.patch` (`git apply --exclude='*WakeService.java'`):
  `Bridge.sayClip(text, b64)` -> `WakeService.say(text, clip)` queue of pairs, clip = base64 MP3 from the
  helper `tts` action -> `cache/km-say.mp3` via `MediaPlayer`, phone TTS fallback; `finished()`/`silence()`;
  JS `sayPart`/`sayChain` (sidepanel.js, make_app_js.py, web/native.js, PLATFORM.sayClip) fetch clips in
  parallel and send `sayDone` when the chain ends. WakeService hunks (conflicted, applied by hand): queue,
  `silence()`, `finished()`, `interrupt()` clears queue, `say(String,String)`, "note" handling. (2)
  `kashmoni-no-prompts.patch` (`--exclude='*app.bundle.js'`): KMAccess Allow dialog removed; instead a refusal
  ("Blocked: ...cannot make payments") for any action in a `MONEY_APP` package, `PAY` labels, `NEXT`
  confirm on a `CHECKOUT` screen, USSD text; same payment guard in `web/tools-android.js` phone tools
  (click/type_text/press_key/select_option/run_js). Third patch `kashmoni-wake-fix.patch` does NOT apply
  (WakeService context changed) - not applied, user to confirm. Checks: build-web.sh OK (web/app.js +
  app.bundle.js rebuilt), node --check OK, py_compile OK, tests/smoke.js passed. CODEMAP updated. NOT
  device-tested. Known: `MONEY_APP` also blocks `read` in banking/Play Store apps; Delete/Uninstall taps no
  longer prompt; orb overlay still full-width 190dp.
- **2027-01-01 (7): voice orb + phone `scroll` (build-98, released 07:18Z).** User added animation and
  scrolling himself and supplied `kashmoni-orb-scroll.patch`; applied with `git apply --3way`
  (index had it staged): new `KMOrb.java`, `KMAccess.orb()/level()` + action `scroll`
  (`dispatchGesture`), `access.xml` `canPerformGestures`, WakeService shows the orb for
  Listening/Thinking/Speaking and hides it on dismiss/idle, `PHONE` tool gets `scroll`,
  `app.bundle.js` rebuilt. Agent added try/catch round `wm.addView/removeView` in `orb()`.
  Checks: node --check on app.js/sidepanel.js/tools-android.js/native.js OK, py_compile OK,
  tests/smoke.js passed, build-web.sh OK. NOT device-tested. Known: the overlay is a
  full-width 190dp strip at the bottom so it swallows touches over the composer/send button
  while visible.
- **2027-01-01 (6): wake word starts a new chat (build-97, released: run 97 green).** User: "hey kash"
  should always begin a new chat instead of taking over the current one. `WakeService`
  now flags requests that came from the wake word / Talk button (`freshNext`), passes
  `fresh` to `MainActivity.deliverWake` (prefixed with SOH `\001` in `pendingWake`), and
  `KMApp.onWake` (tools/make_app_js.py) resets `current` to null before `send()` when the
  flag is set. Follow-ups in the spoken conversation keep the same chat. Also told user
  how to get past Play Protect blocking build-96 (Auto Blocker + Play Protect scanning off).
- **2027-01-01 (5): hands-free v2 - Claude's patch applied (build-96).** User attached
  `kashmoni-handsfree.patch` (from Claude) and asked to apply it verbatim: `git apply --3way`
  on a clean main (all preimage blobs matched cd5ddc6). WakeService replaced by a Vosk
  offline loop (model-unpacked-from-assets `model-en-us`, grammar `hey cash`) so the wake
  word is silent and the mic is only opened when nobody else is using it; conversation mode:
  one-shot SpeechRecognizer -> deliverWake -> streamed reply spoken sentence by sentence via
  `Bridge.say/sayDone` -> re-listen, "stop" ends it. New: `KMAccess.java` (accessibility:
  open/read/tap/type/back/home, Allow dialog for risky taps & banking/Settings apps),
  `KMNotes.java` (notification titles, optional spoken announcements), PHONE tool in
  `web/tools-android.js`, manifest services + LAUNCHER `<queries>`, CI downloads the Vosk
  model, `app/build.gradle` adds vosk-android 0.3.47 + jna 5.13.0. Regenerated web/app.js +
  bundle via make_app_js.py/build-web.sh (byte-identical to the patch's hand edits).
  CI run 96 green, release build-96 published 2027-01-01 06:59Z (APK 80.8 MB, model download + Gradle OK).
  Untested on device. User side: install, turn
  Hands-free on, then "read my screen" / "check my notifications" open the Android settings
  to enable (App info > ⋮ > Allow restricted settings if greyed out).
- **2027-01-01 (4): the wake listener gives the microphone back (ext 1.5.13, build-95).** User:
  the always-on mic "is disturbing me, I can't even watch videos" - the recogniser held the mic
  permanently whether or not he spoke. `WakeService` now has a `pauseReason()` check in a
  `pauseTask` every 1.2 s: it cancels the recogniser (mic released) while `AudioManager`
  `isMusicActive()` (another app playing sound), `getMode()` is MODE_IN_CALL/MODE_IN_COMMUNICATION,
  or `MainActivity.appForeground` (field made package-private) - and starts listening again 400 ms
  after things go quiet. `listen()`/`listenTask`/watchdog all return early while `paused`, so the
  watchdog can't fight the pause. The ongoing notification says `paused - <reason> (microphone is
  free)`. New `Stop listening` action button on every listening notification (ACTION_STOP ->
  `onStartCommand` -> `stopSelf`) via one shared `nb(title, text)` builder. Settings text in
  `renderWakeState()` now says the mic is handed back and that "Not listening" just needs a
  re-save. Not yet tested on the phone (Java is compile-checked by CI only).
- **2027-01-01 (3): wake diagnostics in the notification + Hands-free block on the PC panel (ext 1.5.12, build-93).** User: turning hands-free on shows no permission prompt (correct - RECORD_AUDIO is already granted) and "hey kash" still does nothing, and logcat from Termux is empty because the app's logs are not readable there. So `WakeService.note(text, force)` now rewrites the ongoing notification (`km_wake`) with a live status line, throttled to 900 ms and skipped when unchanged: "listening for \"kash\"" on `onReadyForSpeech`, "heard: \"...\"" on every result, "listening · error: <name>" for real errors (no-match/silence excluded), "wake word heard - go ahead / sending", "no sign of the recogniser - restarting it", and "No speech recogniser on this phone" before `stopSelf` when `isRecognitionAvailable` is false. Watchdog now calls `resetRecognizer()` (full rebuild) instead of just `cancel()`. Also: the Hands-free settings block (`#wakeBlock`) is now in `pc/extension/sidepanel.html` too, identical to `web/index.html`, and `renderWakeState()` hides it when `!PLATFORM.wake` (PC has no service). Next: user updates to build-93, turns hands-free on and reads the notification line - that names the failure (never starts / language / permission / never hears).
- **2027-01-01: wake matcher tolerance (commit de9ba9e, on top of build-91).** User said "hey kasha" and nothing happened. `findWake` only took exact words; replaced with `wakeEnd`/`wakeAt` (returns the index after the phrase, so longer matches work) + `sound()`/`key()` (c->k, z->s, q->k, doubled letters dropped, trailing a/e/i/o/u/h dropped; then near-miss allowed only if the first two letters match and it is one extra letter or a different last letter on words of 4+). Tested: phrase "hey kash" matches "hey kash/kasha/cash", rejects hey kush/gash/car/cat/kashmoni. Takes up to 3 recogniser results; every heard text + error code logged to logcat tag `KMWake`; if ERROR_LANGUAGE_NOT_SUPPORTED/UNAVAILABLE the offline pref is dropped and it uses the normal online recogniser.
- **2027-01-01: background wake word (android sidepanel/generated app, commit 70e8841).** New `app/.../WakeService.java` (foreground service, type microphone, permanent notification `km_wake`) keeps Android's own offline `SpeechRecognizer` listening while the app is minimised; `norm`/`findWake` match the phrase ("kash, <request>" in one breath or "kash" then the request within 10 s, optional hey/ok/hi in front), watchdog restarts after 25 s of silence. `MainActivity.deliverWake` stores `pendingWake`, brings the activity forward and retries `pushWake`; `KMResume`/`KMWakeFlush` call `PLATFORM.takeWake()` -> `KMApp.onWake(text)` (make_app_js.py) -> show chat, `voiceTurn = true` (reply read aloud), `send(text)`. `Bridge.wake(on, word)` / `wakeRunning` / `takeWake`; `native.wake*` in web/native.js; settings `wakeOn`/`wakeWord` with the Hands-free block in web/index.html (`#s-wakeOn`/`#s-wakeWord`/`#s-wake-state`, `renderWakeState`, `applyWake` at startup and on save). Manifest: FOREGROUND_SERVICE_MICROPHONE + `<service WakeService>`. NOT yet tested on the phone; no Android SDK here, so Java is compile-checked only by CI.
- **2026-12-31: video attachments work (ext 1.5.11, commit 97870ff).** `addFiles()` silently dropped any file >50 MB and the helper's `act_upload()` also refuses >50 MB, so a 94 MB phone clip never attached. Now `VIDEO_MAX = 300e6` for video (MIME or extension), other files keep 50e6, and a refused file shows an `.att.err` chip. New `videoSheet(f)`: a hidden fixed `<video>` is appended to the DOM (seeks stall without it when the doc is hidden), 9 timestamps are seeked, tiles stamped with times drawn to a canvas -> `{sheet, thumb, duration, w, h, n}`; sent as an `image_url` contact sheet + a text note (name, duration, dimensions, hint to the original path on the phone). `frame()` no longer uses requestAnimationFrame (rAF never fires while the WebView/doc is hidden -> seeks timed out). Tested on the real built bundle with /sdcard/DCIM/Camera/20261231_185001.mp4 (54.3 s, 1080x1920): chip with 8.9 KB thumb, sheet 222 KB, 9 frames. Helper `act_upload()` 50 MB cap left as-is. Send path in the live app not yet tested.
- **2026-12-31: duplicate ICON.edit removed (ext 1.5.10).** sidepanel.js had `edit` twice in the ICON object (identical SVG) -> esbuild duplicate-object-key warning; removed the JSON-quoted copy. build-web.sh now builds with no warnings, smoke tests pass.
- **2026-12-31: Android 'Test helper' fix landed properly (ext 1.5.9).** tools/make_app_js.py now emits `const netFetch = (url, opts) => (PLATFORM.http || fetch)(url, opts);` in the generated phone header (netFetch sat just above `const $ = (id)` in sidepanel.js, inside the chunk the generator replaces, so it never reached web/app.js and every HTTP call threw 'netFetch is not defined' -> shown as 'Can't reach the helper'). Build-time assert "const netFetch" in s. The temporary insertion in build-web.sh was removed. Local check: bash build-web.sh + npm i jsdom/esbuild + node tests/smoke.js green. Build-87 already shipped with the same effect (insert was in build-web.sh then).
- **Tests + long commands (2026-12-31, ext 1.5.8).** `tests/smoke.js` runs in CI before the APK build (simulated chats on the phone bundle, load check of the PC panel). Phone waits as long as a command's `timeout` (was cut at 300 s). Network/text/copy differences are now `PLATFORM` values, not text swaps in `make_app_js.py`.
- **Chat comfort (2026-12-31, ext 1.5.7).** Long sent messages fold to 6 lines with Show more/less (`foldable`); unsent text is kept (`km_unsent`); the phone keyboard closes after Send. Not yet tested on the phone.
- **Speed + background fixes (2026-12-31, ext 1.5.6).** Phone saves turn the history into text once (trim only past 8 M, down to 6 M); saves are grouped while a task runs; streaming repaint 60 -> 150 ms and skipped off screen (`KMResume` repaints); helper check no longer awaited if it answered <60 s ago; Java honours short HTTP timeouts; stream read timeout 300 -> 120 s; `TaskWebView` keeps the page un-throttled while a task runs; one-time battery-optimisation prompt. Not yet tested on the phone.
- 2026-12-30: **New KM monogram icon (assets only).** `web/icon.png` + `app/src/main/assets/app/icon.png` (256) and `pc/extension/icons/icon{16,32,48,128}` from the user's zip; Android launcher mipmaps (drawable `mipmap-*dpi/ic_launcher.png`, 48–192) regenerated from the same 256px source with PIL LANCZOS. Reads clearly down to 32px; at 16px the K and M strokes nearly touch. Design is deep green + gold/cream — does not use the warm theme's clay accent (user offered a clay variant).
- 2026-12-30: **Warm theme restyle (CSS only, commit 7ca2ec3, pushed).** One appended block at the end of `pc/extension/sidepanel.css` (marked `warm theme (styling only; delete this block to undo)`): serif reply text, paper light palette (`--bg #faf8f3`, accent `#ad5435`), warm charcoal dark palette (`--bg #21201d`, accent `#e08a68`), softer radii; light chosen via `@media (prefers-color-scheme: light) :root:not([data-theme="dark"])` + `:root[data-theme="light"]`. Verified in the built phone web bundle (welcome, long reply, Settings, dark) — no behaviour change, no extension version bump. Next APK build picks it up.
- 2026-12-30: **Batch tool is back, alone (ext 1.5.5, build-78).** Re-applied `0205ba6`'s agent.js diff onto the rolled-back file by hand (only `execCall`/`runBatch` + the `batch` tool entry + the prompt sentence; `runOne` refactor kept since batch needs it). check/note/notes/update_plan stay reverted. OpenRouter routing stays "default". Waiting on the user to confirm build-78 is as fast as build-77.
- 2026-12-30: build-77 confirmed good by the user. Lesson: OpenRouter `provider.sort: "price"` sent every call to the cheapest endpoint (Baidu $0.015/M, PrimaLabs, ModelRun, DekaLLM) and stalled replies for minutes; `"default"` fixed it. Keep `providerSort` default = "default". Batch tool (0205ba6) is still out; bring it back alone (git revert 8bd8bb0) as build-78 if the user wants it. Stash 'pending: read_file char offsets...' still unapplied.
- 2026-12-30: **Rollback of the 2026-12-29 agent features (ext 1.5.4, build-77).** Reverted 952d138 (check/note/notes/update_plan, failed-edit nearest lines) and 0205ba6 (batch tool) in 9069cf9 + 8bd8bb0 after the user reported the app got much slower and stalled after build-75/build-76. `runAgent`/`tools.js` are back to the 08c4fb9 state (one tool call per step, tool output clip 8000, batch/plan/check gone). Helper python kept at 1.8.0 (endpoints /check /notes still there, unused by the reverted extension). Pre-revert work stashed: 'pending: read_file char offsets, long-text files, fold long messages (pre build-77 revert)' — reapply with `git stash pop` when wanted. Backup tags: backup-20261230-063* + backup-pre-revert-*. Still true after the rollback (from app-log 04:57-06:21): state ~9 M chars / 97 chats, 32 saves/min with 'saved state slimmed' — chat bloat + fitChats is the other slowdown suspect.
- 2026-12-29: **Cheaper provider routing + loop guards.** Every `callModel` now sends OpenRouter a `provider` block: `order` from Settings `providerOrder`, else `sort` from `providerSort` (new default `"price"`) with `allow_fallbacks: true`; Settings got `#s-providerSort` + `#s-providerOrder` (sidepanel.html + web/index.html). Benchmark in `bench/` (10 seeded tasks, all arms 10/10): plain default $0.0072/run, `sort:"price"` $0.0012–0.0027/run; live usage.jsonl $0.31 → ≈$0.063 at the cheapest endpoint. `runAgent` skips exact duplicate tool calls (`doneCalls`) but only remembers successful ones; `write_file`/`edit_file` append a syntax-check message from `syntaxCheck()` in tools.js.
- 2026-12-25: **Docs: Chrome/Chromium wording.** README.md, INSTALL.md, pc/README.md no longer say "Brave extension" only — Chrome extension (MV3) that loads in any Chromium browser (chrome://extensions, brave://extensions, edge://extensions). Docs only; no code change, no APK needed.
- 2026-12-24 (3): **Usage log fixed (helper 1.7.3).** `logUsage()` POSTed `/usage` but the helper had no such action, so `~/.kashmoni/usage.jsonl` never grew. Added `act_usage` (`USAGE_FILE`, 4 MB rotate to `usage.1.jsonl`) + `"usage"` in ACTIONS, and `tools/usage_report.py` (`--days`, `--by day|month|model|version|all`, `--ngn`, `--file`). Only the Python changed, so no extension bump (1.5.1) — but the helper must be restarted (and the phone needs the new build/helper copy). Tested on a throwaway HOME on port 8799: 2 records written, report table correct.
- 2026-12-24 (2): **Repo index + diff view (helper 1.7.2, PC extension 1.5.1).** New tools `repo_map` (helper `/map` → `act_map`, cache in `~/.kashmoni/map-cache` by mtime+size; `file` = outline with line numbers, `write` = `REPO-MAP.md`; bundles skipped) and `show_diff` (helper `/diff` → `act_diff`: status + diffstat + full diff as text, plus `.kashmoni/diff-<time>.html` shown in the preview pane; `.kashmoni` added to `SKIP_IN_ZIP`). tools.js `fn(...)` + `case` entries, status labels in sidepanel.js, manifest 1.5.1, build-web.sh green, termux copy synced. Tested over HTTP on port 8799 (63 files mapped, diff page rendered); unit-tested? no. CI build-72 green; not yet tested inside the live extension — reload it (Settings > Updates > Install update).
- 2026-12-24 (1): **"Task finished" notifications (PC + phone).** Setting `notify` (`#s-notify`: away default / always / off). sidepanel.js: `PLATFORM.notify`, `notifyWanted`, `noteSnippet`, `notifyEnded(c, err)` called at the end of `runChat` when outcome != stopped; "needs your OK" notice from `confirmAction` when away; notification click → `openChatById`. PC: `background.js` does `chrome.notifications.create` (manifest 1.5.0, `notifications` permission) and sends chatId back to the panel. Phone: `Notifier.java` (channel `km_finished`, tap opens app), `Bridge.notifyDone`/`isForeground`, POST_NOTIFICATIONS asked when `taskBusy(true)` (max 2x), `web/native.js notify`/`isForeground`, make_app_js PLATFORM + FIELDS `notify`. Logic verified with a Node harness; build-web.sh green. CI build-71 green. NOT yet tested live in Brave extension / on phone: reload the extension (Settings > Updates > Install update, or Reload in chrome://extensions — the unpacked dir is /home/kash/kashmoni/pc/extension, pulled to 5694e57) and install build-71 on the phone.
- 2026-12-23 (5): **LibreOffice menu uses the side panel's model.** `startOfficeBridge()`/`loAnswer()` appended to `pc/extension/sidepanel.js` (PC extension only, `PLATFORM.name === "extension"`): polls `127.0.0.1:8766/next`, answers via `callModel` (now exported from `js/agent.js`). Verified live with the LibreOffice bridge (Writer/Calc/Impress, real model, ~2 s per job).
- 2026-12-23 (4): **Chats sync across devices.** Settings > Backup > "Chats across devices" (`#cs-on`, `#cs-now`, `#cs-result` in sidepanel.html + web/index.html). One JSON file per chat (`chats/<id>__<updated>.json`, tombstone `deleted:true`) in the private GitHub repo `[secret]-backup` (auto-created by the token on first sync); newest `updated` per chat wins; live (`RUNS`) chats skipped; >4 M chars not pushed. Code = section `chat sync (across devices)` in sidepanel.js (~1768), functions `csSync/csSoon/csTomb/renderChatSync/startChatSync`; tested with a Node harness against the real API (15/15; harness in ~/km-cs-test, temp repo deleted after). Needs the GitHub connection on each device; phone works through `PLATFORM.http`.
- 2026-12-23 (3): **Signing key rotated (security).** The release keystore + passwords were public in the repo (committed since `cf66967`, passwords literal in `app/build.gradle`, repo public, 0 forks/stars/watchers). Keystore removed from git (`git rm --cached`), `*.jks`/`*.keystore` gitignored, `build.gradle` signs from env (`KM_KEYSTORE_FILE`/`KM_KEYSTORE_PASSWORD`/`KM_KEY_ALIAS`/`KM_KEY_PASSWORD`), workflow decodes `secrets.KEYSTORE_B64` to `$RUNNER_TEMP/kashmoni-signing.jks` and passes the password secrets (commit b4023f3). New keystore only at `~/.kashmoni/keystore/kashmoni-2026.jks`, password in `~/.kashmoni/secrets.env` as `KM_KS_PASS`. DONE 2026-12-23: the four Actions secrets are set (kashmoni-agent token given Secrets:read+write via the web UI; setter used libsodium crypto_box_seal - tweetnacl box with a zero nonce returns 422 from the API). CI run 51228992893 / release build-67 green; APK signing cert SHA-256 640F3FFA3A3AC7A892FA31A645EA5BA39ED2828B8C9D480333F5703C4F125414 matches ~/.[helper]/keystore/*-2026.jks. STILL NEEDED BY KASH: Settings > Backup, uninstall the old app, install build-67 by hand (signature changed).
- 2026-12-23 (2): **Scheduled tasks** shipped in `sidepanel.js` + settings markup in `sidepanel.html`/`web/index.html` + `.task-*` CSS in `sidepanel.css`. `settings.tasks` list, cron matcher (`cronSet`/`parseCron`/`cronDayOk`/`cronNext`/`fmtWhen`, incl. `@daily`-style macros), 30 s `taskTick()`/`startTaskWatch()` (started at init), `runScheduled()` runs each task in its own `⏰ <name>` chat via `runChat(c)`, `deliverTask()` writes `scheduled-results/*.md` via `/write` and notifies via `/phone notify` when `info.termux_api`. Fixed cron parser: numeric tokens were being looked up as names, so `1-5`/`12` in weekday/month failed. Cron logic unit-tested in node (17 expressions, all correct). No helper changes. Client-side timers only: tasks run while the app/extension is open. Commit + push → CI APK.
- 2026-12-23 (1): **Concurrent chats** in `sidepanel.js`: global running state replaced by `RUNS` map (per-chat ctrl/draft/typer/status); chat B can run while chat A works; send button, status line, confirm bar and cancelAll are per chat; busy() only 0→1. Next: scheduled tasks (helper timers + Settings section).
- 2026-12-22 (5): **Gemini Live voice call removed** (reverted c1a6fbc): LiveVoice.java, KMNative.live, PLATFORM.voiceCall, the call overlay and the `#btn-call` control are all gone; nothing else changed.
- 2026-12-22 (3): **Root cause of vanishing new chats fixed: the save was over the size cap** (commit da36198). App log showed `load state 36997620 chars, 52 chats` → `save state SKIPPED, too big` 28 times: `web/native.js` `saveState()` refuses anything over 24 M chars, so nothing was written any more and only chats up to 12-20 13:02 came back. `fitChats()` (sidepanel.js, after `slimChats`) now cuts the SAVED copy until it is under `SAVE_MAX` = 8 M chars: tool output + `tool_calls` arguments first (`cutMessage`/`cutArgs` keep the arguments valid JSON — history is re-sent to the API), then old chats keep fewer messages/shorter text (newest 3 protected), last resort empties the oldest chats; live chats untouched; logs `KMTRACE saved state slimmed <before> -> <after> <steps>`. `slimLiveChats()` (called from `saveNow()`) permanently shrinks old chats (not the newest 3, never the open one) when the live state is over the target, so memory/save time stay small (logs `live state trimmed`). `saveState()` now toasts once if a state is ever over the cap again. Tested with a 42 M-char synthetic state: 42,016,829 → 3,608,546 chars, 53/53 chats kept, newest chat's 120 messages intact, all tool arguments still parse, live object unchanged (~2.4 s single pass). PC path (`saveNow` → `chrome.storage.local`) and the phone path (injected `saveAll` → `native.saveState`) both use `fitChats`. CI build for da36198 in progress — install the APK, reopen, send a message, restart the app, check `KMTRACE save state` has no SKIPPED.
- 2026-12-22 (2): **State tracing that actually reaches the log** (commit 573b82f). `web/native.js` now has its own `trace()` helper (`console.info("KMTRACE " + ...)`) — the old `typeof kmtrace === "function"` guards were always false after bundling, so the 5bbffd0 load/save traces never appeared. Loads log chars, chat count, current id, app build and `chatDigest()` (newest 6 chats: id[MM-DD HH:MM Nm title]); saves log the same (newest 3) → next app-log grep: `KMTRACE load state`, `load chats`, `save state`, `LOAD STATE FAILED`. `saveChats()` also got a 5 s max wait (`saveSince`): streaming tokens reset the 250 ms debounce on every token, so a long reply was never saved until it ended. Build 61 = first APK with this; local bundle 253,609 B.
- 2026-12-22: **Fix: chat history disappearing on the phone.** `loadState()` keeps `native.stateLoadFailed` (a failed read never overwrites `state.json`), logs `KMTRACE load state ...` / `LOAD STATE FAILED`, copies the file to `state.broken.json` (`Bridge.keepBrokenState`), toasts the user. `MainActivity.onPause()` calls `window.KMFlush` → `flushChats()` so a debounced save lands before the process can be killed; `saveChats()` timer → `saveNow`. `Bridge.saveState` logs a failed `renameTo`. `logUsage()` posts through `native.http` on Android (no more /usage CORS spam). History empty state explains the project filter + "Show all chats". Uncommitted → commit/push, CI build, install and cold-restart test.
- 2026-12-21 (6): **Claude-style home screen + quiet activity line.** `welcomeHtml()` rebuilt: app icon + eyebrow, "Good afternoon, Kash" greeting, `HOME_TABS` tab strip (chat / code, each {label, blurb, tips}) with `settings.homeTab` persisted on click, one-line blurb, pill suggestion chips from the active tab (chips call `send()`), key hint when no API key. While tools run, `renderLive()` now shows ONE soft line (pulsing ✻, #w-live-now status text, "N done", previous step dimmed ✓/✗) instead of a bullet list; when the turn ends `renderWork()` folds into "Worked · N steps [· M hit an error]" with a red ✗ tick if any step failed, tap to expand every step. CSS in sidepanel.css + web/app-phone.css; rep strings in tools/make_app_js.py updated. Checked in the built-in browser on the built app assets (welcome, tab switch, chips, live line, expanded error summary, no console errors). Pending: verify tab names against the screenshot the user attached; APK not yet built (needs commit + push).
- 2026-12-21 (5): **Helper 1.7.1 — edit one paragraph or table cell in a Word preview.** `kmBlocksUI` (✏️ Edit now opens it first) lists the docx's paragraphs with `n · heading / list item / table cell` tags and a search box; tap one → `kmBlockEdit` textarea → `set_block` → preview rebuilds. Helper side: `PREVIEW_BLOCKS = (.docx, .docm)`, `DOCX_BLOCKS_MAX = 1200`, `_docx_blocks` / `_docx_set_block` (first run's `<w:t>` takes the words, its run props stay, other runs emptied, `\n`→`<w:br/>`, `\t`→`<w:tab/>`), op `set_block` in `preview_edit`, `KMEDIT.blocks` + `blocksMore`, `PREVIEW_FMT` 2→3. Tests: sample-doc-test/test_blocks.py (XML) and test_blocks_http.py (real helper on port 8791, 24 checks, ALL PASS); edit_demo.py 23 checks still ALL OK (now takes `KM_BASE` / `KM_HOME`). Verified live in the in-app browser (bold run survived an edit, page image re-rendered). Deployed to ~/[secret] + synced pc/helper & termux (helper-only, no APK). Commit 796ad89, tag backup pushed.
- 2026-12-21 (4): Preview pages now carry `PREVIEW_FMT` (2) in `info.json`; `build_preview` rebuilds a cached preview when the stamp is missing or old, so previews made before helper 1.7.0 pick up the edit buttons (verified: 9 sample docs rebuilt once, `cached: true` on the second open, `test_edit.py` ALL OK). Commits d159726 (1.7.0 edit layer) + 178999a (fmt stamp).
- 2026-12-21 (3): **Helper 1.7.0 — edit layer on the preview page.** ✏️ Edit the text (md/txt/code/json/html/csv),
  Find & replace inside docx/xlsx/pptx/odt/ods/odp/rtf/text, Save a PDF copy (LibreOffice), Make a
  duplicate, Rename, Delete — all from the preview HTML via POST `/preview-edit` → `preview_edit`
  (guard = per-preview HMAC token in the page, no auth header). Backups to `~/.kashmoni/trash/`.
  Fixed while testing: `DOCX_P`/`PPT_P` regexes no longer swallow self-closing `<w:p/>`; `_set_xml_node`
  rewrites empty `<w:t/>` correctly. Also darkened the `.cmodal` backdrop (rgba .72 → .94) so sheet
  titles don't fight the page behind them. Verified live in the app browser: docx replace refreshed the
  page image, md text save refreshed the markdown. Bench: `~/KashMoniProjects/doc-preview-test/test_edit.py`
  (ALL OK). Deployed to `~/[secret hidden]` and synced into pc/helper + termux/ (no APK rebuild needed —
  helper-only update).
- 2026-12-21 (2): **Helper 1.6.2 — table text now comes out row by row.** `_docx_html` rewritten:
  walks `word/document.xml` as blocks (`<w:tbl>` | `<w:p>`), renders Word tables as real HTML
  `<table>` (no-LibreOffice fallback path) and returns their text as `a | b | c` rows (merged cells
  appear once). New `_structured_office_text(p, kind)` (docx/xlsx/pptx/ods/odp/rtf) used in
  `build_preview` after a successful LibreOffice conversion: page images still from the PDF, but
  `text`, `info.text` and `doc.txt` (Copy button) now come from the file itself — pdftotext was
  giving table cells column by column. `_xlsx_html` text gets a `Sheet N` label line.
  Verified on doc-preview-test: tables-demo.docx / stock.xlsx / sheet.ods / deck.pptx / deck.odp
  (force preview), `_docx_html` fallback shows 3 `<table>`, 15 `<tr>`. Helper restarted (1.6.2 live).
- 2026-12-21: **Document previews get a real full-screen viewer on the phone.** Build 54
  (commit 6166d2f, CI 50820333814 green, release build-54, APK 503334 bytes) + helper 1.6.1
  (deployed to ~/kashmoni, restarted). MainActivity: WebView overlay `viewerView` +
  `openViewer/closeViewer`, `Bridge.openPreview(url,title)` (JS `web/native.js openPreview`,
  exposed by tools/make_app_js.py), `viewerDeliver(0=Download,1=Share,2=Open in another app)`,
  `saveToDownloads` via MediaStore (no FileProvider needed; Share/Open only work on Android 10+),
  `class ViewerBridge` = `KMViewer.openOriginal()`, back button closes it. Helper: preview page
  `#kmv` mode (`html.kmv`/`html.kmv-paged` CSS + `kmViewerInit()` with `.kmpill` "Page N / M ▾"),
  clear failbox for LibreOffice errors, no plain-text fallback for office kinds.
  Verified: all 12 kinds in ~/KashMoniProjects/doc-preview-test convert OK with the new page
  (deck.pptx/deck.odp/sheet.ods regenerated valid via LibreOffice; test_preview.py = POST /preview).
  Pitfall: `onRenderProcessGone` exists on WebViewClient only — putting it on WebChromeClient
  broke the first CI run (fixed in 6166d2f).
- 2026-12-20 (2): build 51 STILL crashed with 3 photos. app-log.txt showed the real cause:
  `Bridge.saveState` died in `JSONObject`/`json.getBytes(UTF_8)` — 88 MB allocation, heap
  235/256 MB. Old chats kept every photo + generated image as base64, so state.json had grown
  to ~88 MB and every save spawned a thread holding another full copy. Fix (commit 6be22ba,
  CI run 52 green, release build-52 published 11:58 UTC, APK 489366 bytes): sidepanel.js
  slimChats/slimMessage/slimContent with INLINE_KEEP=24000 — live chats keep pictures, saved
  copies (saveChats/flushChats and the phone's saveAll in make_app_js.py) store a text marker
  for any data URL over 24k; load() slims right after loading; artifactCard hides dropped
  images. MainActivity loadState streams the file and cuts any JSON string > 20000 chars
  (existing 88 MB file loads small), saveState is a single streaming writer (saveLock/
  savePending/saveRunning, "km-save") keeping only the newest state. native.js logs
  `KMTRACE save state <chars>` and skips >24M chars. NOT yet tested on the phone.
- 2026-12-20: 3-photo attach crash fix — commit 3c90a4a, CI green, release build-51
  (tag build-51 = 3c90a4a) published 11:45 UTC. shrinkImage now returns a compact data URL
  plus a separate thumbnail + dimensions, attachment chips render the thumbnail (not the full
  base64 payload), kmtrace marks shrink/attach/send, MainActivity posts diagnostics + console
  messages to a new localhost-only helper action `crashlog` (helper 1.5.2, writes
  ~/KashMoniProjects/_logs/crash/app-log.txt, no token so it works while the app dies) and
  recovers from WebView renderer death. Phone helper updated in place to 1.5.2 and /crashlog
  verified 12:48. NOT yet confirmed on the phone with 3 real photos.
- 2026-12-19: Stop really stops — commit fd18851, CI run 50433050443 green, APK published 02:41 UTC. Stop aborted only JS while
  Java HttpURLConnections kept running; now MainActivity has activeHttp + cancel(id) disconnect
  + new cancelAll() bridge, native.js http is abortable (callAbortable) with cancelAll()/reset(),
  agent.js raceAbort() around beforeStep and tool calls, wait sleep is signal-aware in tools.js
  and tools-android.js, sidepanel stopRun() sets c.stopRequested + PLATFORM.cancelAll(), Stop
  button shows whenever a task runs, startup skips auto-resume for a user-stopped chat and
  calls PLATFORM.reset(). web/app.js + app.bundle.js regenerated (build-web.sh OK).
- 2026-12-17: file-chooser actually shipped — the 12-16 build 48 failed CI on a missing
  `import android.webkit.WebChromeClient.FileChooserParams;` in MainActivity.java, so the
  phone stayed on build 47 (browser ignores <input type=file>, chooser callback lost on
  recreation). Import added + CAPTURE_PHOTO request code 44→45 (clashed with MIC_PERMISSION).
  Commit 0393e1a; CI green, release build-49 (versionCode 149) published 04:57 UTC.
  Verified on the phone 2026-12-17 06:10: test page filepick-test/ picks and reads files
  (label input: 2 files, mp4+jpg; button click(): mp4+md, byte heads read OK). Server stopped.
- 2026-12-16 (2): browser upload/camera fixed (build 48, commit 8289f92) — the browser
  WebView's WebChromeClient now overrides onShowFileChooser and calls the shared
  handleFileChooser() in MainActivity.java (was: any <input type=file> on a page, e.g.
  Google AI Mode + sheet Gallery/Camera/Files, silently did nothing). fileCallback and
  cameraOutputUri are static so a result survives activity recreation. Known gap: no
  onPermissionRequest in the browser, so getUserMedia camera/mic on a page is still refused.
- 2026-12-16: full screen mode — `#btn-full` in the header opens `sidepanel.html?full=1` in a
  normal tab (`initFullScreen`/`toggleFullScreen` in sidepanel.js, button hidden outside the
  extension build, `.full-tab` CSS widens to 900px, storage sync between idle copies).
  Extension path not yet click-tested in Brave; phone side verified (button hidden, no errors).
- 2026-12-14 (5): build 46 switches the default model to ~deepseek/deepseek-flash-latest
  ($0.026/$0.26/$0.0013 per M) with the old v4.1-flash kept as the one-tap strong model;
  migrations modelV2/strongV2/pickV2. Only "Auto" pick is dropped (free-first = slow).
- 2026-12-14 (4): build 45 + helper 1.5.2. Every model call is appended to
  ~/.kashmoni/usage.jsonl (helper action `usage`), so cost is measurable without the
  Spending panel. maybeCompact can no longer re-summarise within 6 messages and the kept
  tail is sized to ~limit/2 (was a fixed 10 messages).
- 2026-12-14 (3): memory selection is pinned per chat (`chat.memSel`) so the system prompt
  no longer changes every turn and the prefix cache keeps hitting.
- 2026-12-14 (2): tool results over 8000 chars are fully saved via the helper's new `clip`
  action (~/.kashmoni/tool-logs) and the prompt gets head+tail plus the path; helper 1.5.1,
  MAX_OUTPUT 60000; system prompt now tells the AI to batch calls and read narrowly; the
  cost chip warns once a chat passes ~30k tokens.
- 2026-12-14 Cost work: ranked+budgeted memory injection (+`recall_memories` tool), tool
  output cap 8000 chars, old reasoning blocks not re-sent, compaction default 60000→30000
  tokens and a cheaper summary call; cached-token + peak-prompt instrumentation in Spending.

Known problems
- Parallel turns can write to this repo at once (app auto-resume after an interruption):
  `git fetch` and check `origin/main` before editing.
- `:app` cannot be built in Termux (no Android SDK); only CI verifies the app module.

Decided against (2026-12-24)
- **PWA / browser build: no.** Kash does not want Kash Moni on an iPhone; the Android APK + PC
  extension cover both devices. `web/` stays the WebView asset folder — do not add a manifest or
  service worker, and do not make the helper serve the UI to a browser.
- **Permission deny/allow rules and checkpoints/rewind: no.** He wants the assistant to keep full
  permission with no extra prompts, and fixes a bad edit by asking for the change instead of
  restoring a snapshot.

Next steps
- Device check of the new document viewer (build 54 + helper 1.6.1): docx/xlsx/pptx/odp/ods/doc/rtf
  previews, Close/Share/Download/page pill/pinch zoom, "Open in another app" on a failing file.
- Confirm the default model (the cheap-default commit dcca9c3 is reverted on main).
- Watch the Spending line: avg input tokens/call + cached % after a day of use.
