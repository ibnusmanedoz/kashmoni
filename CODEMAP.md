# Kash Moni AI – code map

**Read this file first when changing the app. It is kept up to date with every change.**
It tells you where things are, so you don't need to explore the repo. To jump to code, use
`grep -n "<name>" <file>`. Then read only those lines with read_file start_line/end_line.
Never read a whole big file.

## Where things live

| What | File | Key functions / ids |
|---|---|---|
| Chat UI, settings, history, voice, + menu, projects, spending (SHARED by PC and phone) | `pc/extension/sidepanel.js` (~1600 lines) | `wire()` hooks up all buttons; `render()` draws messages; `send()` → `runChat()` runs a task; `openSettings`/`saveSettings` + `FIELDS` list; `DEFAULTS` at the top; `ICON` = SVG icons; `wirePlusMenu`/`updatePills` (+ menu); thinking-effort pill `EFFORTS`/`effortId`/`renderEffort`/`cycleEffort`/`applySavedEffort` (per-model memory in `settings.effortMap`); `compactCurrentChat` (🧹 chip); per-chat cost `recordCost`/`spendTotals` + `updateChips` shows ₦ via `settings.ngnRate`; `startVoice` → `recordWhisper`/`browserVoice`/`PLATFORM.voiceLive`; `speak*` (read aloud); `renderHistory` (sidebar); `localTool` (memory, 3D, images) |
| Markup | `pc/extension/sidepanel.html` (PC) **and** `web/index.html` (phone): keep both in sync | header `#btn-history #btn-voice #btn-new #btn-settings`; composer `#btn-plus #plus-menu #btn-mic #btn-send`; settings `#view-settings` (`s-<field>` ids) |
| Look and feel | `pc/extension/sidepanel.css` (shared design tokens, dark/light) + `web/app-phone.css` (phone-only tweaks) | |
| Brain: system prompt, model calls, agent loop, retries, compaction | `pc/extension/js/agent.js` | `systemPrompt` (must stay identical between calls so the cache works: no times or random values), `callModel` (OpenRouter streaming, retries, `waitForNetwork`), `runAgent` (loop), `maybeCompact(…, force)`, exported `compactChat` (the 🧹 button forces it), `selfUpdatePrompt` |
| Tools the AI can call (browser via CDP, workspace, web, connections) | `pc/extension/js/tools.js` | `preview_document`; tool list `fn(...)` definitions; `runTool` executor (switch on name); confirm logic at top of `runTool` (`confirmMode`) |
| Markdown renderer | `pc/extension/js/markdown.js` | `renderMarkdown` |
| PC workspace helper (Python, runs commands/files/TTS/STT/updates) | `pc/helper/kashmoni_helper.py` (copy kept at `termux/kashmoni_helper.py`) | `act_<name>` per action, registered in the ACTIONS dict; `VERSION` |
| Phone: UI glue | `tools/make_app_js.py` turns sidepanel.js into `web/app.js` with exact string replacements. If you edit a line it matches, update the matching string too, or the build fails with `NOT FOUND`. The Android `PLATFORM` object is defined here. | |
| Phone: built-in browser tools | `web/tools-android.js` | |
| Phone: JS ↔ Java bridge | `web/native.js` (JS side) and `app/src/main/java/ai/kashmoni/app/MainActivity.java` (`class Bridge`, `@JavascriptInterface` methods) | |
| Phone: background keep-alive | `app/.../KeepAliveService.java` (foreground service while a task runs; `native.taskBusy`) | |
| Build | `build-web.sh` (generates web/app.js, web/app.css, bundles into the APK assets). `.github/workflows/main.yml` builds the APK and publishes release `build-N` | |

**Generated files: never edit them.** `web/app.js`, `web/app.css`, `web/shared/*`, `app/src/main/assets/app/*`.

## How to add common things
- **New setting:** add a default to `DEFAULTS`, add the name to `FIELDS` (or `NUM_FIELDS`) in sidepanel.js, and add an `<input id="s-<name>">` in **both** HTML files.
- **New tool for the AI:** add an `fn(...)` definition and a `case` in `runTool` in tools.js. If the phone browser needs it, also add it to tools-android.js.
- **New button:** markup in both HTML files, then wire it in `wire()` in sidepanel.js.
- **New helper action:** write `def act_x(args)` and register it in ACTIONS. Bump `VERSION`. Copy the file to termux/.
- **Android-only native feature:** add a Bridge method in MainActivity.java, a wrapper in native.js, and a hook on `PLATFORM` in make_app_js.py.

## Rules
- Keep `systemPrompt` output stable within a day. Anything that changes per call breaks prompt caching, and that costs money.
- Check before pushing: `node --check` on changed .js files, `python3 -m py_compile` on the helper, then `bash build-web.sh` (it must succeed).
- After your change, update this file if you added or moved something, and add a line to the change log below.

## Change log (newest first)
- Compact is now resilient and tells you why: `compactChat` (agent.js) retries the summary once on another model (`settings.fallbackModel`, else `settings.model`) when the chosen one fails — a provider being rate-limited or down no longer kills the whole compaction — and the thrown error names both models with both provider messages. If no second model is configured it retries the same one once after 2 s (candidates: `settings.fallbackModel`, `settings.model`, `settings.strongModel`). `compactCurrentChat` (sidepanel.js) pushes the full failure into the chat as a `role: "error"` bubble (rendered by `.err-box`) instead of only a truncated status line.
- **Compact bug fixed** (`maybeCompact` in agent.js): the cut search started at `chat.messages.length - 10`, so in any chat shorter than ~11 messages (or one whose last 10 messages hold no plain user turn, e.g. a long tool-call tail) no cut was found, `null` came back and Compact looked like it failed. Now `keep = Math.min(10, Math.max(2, len - 2))`, and if there is still no user message to cut at it cuts just before the kept tail. Status texts in `compactCurrentChat` name the model on error and no longer claim "still short" when it is not. (Tested with a stubbed fetch: 4/6/8/30-message chats, before vs after.)
- **Tokens per month + "what it would have cost elsewhere"** (`recordCost(amount, model, usage)`, `spendTotals`, `cmpHtml` in sidepanel.js): `settings.usage.days[key]` now also stores `in`, `out`, `calls` (free calls with 0 cost are recorded too, so `addCost` in agent.js no longer drops them); `hooks.onCost(cost, model, usage)` carries `res.usage`. Spending shows "1.24M in + 86k out tokens over 612 calls" and a table of what the same tokens cost on other list prices — `settings.comparePrices`, editable in Settings › Spending as `Name | $ per 1M in | $ per 1M out` (defaults: Claude Opus 5.5 4/20, Claude Sonnet 5.5 2/10, GPT-5 1.25/10, from Anthropic's Nov 2026 rate card). New helpers `toks()`, `comparePrices()`, `priceOf()`. Textarea `#s-comparePrices` added to both sidepanel.html and web/index.html (remember: the FIELDS line is also matched in tools/make_app_js.py).
- Dollars and naira side by side: helpers `ngnRate()`/`naira()`/`moneyBoth()` sit next to `money()` in sidepanel.js (rate = `settings.ngnRate`, default 1400). The per-chat chip `#chip-cost` reads `$0.041 · ₦56 · 23` (tooltip: exact `$` = `₦` @ rate, calls, tokens); the Spending box shows both in the totals (`$0.188 / ₦257 · this month`) and every table now has a muted `₦` column; budget/warning messages use `moneyBoth()`. CSS: `.usage .ngn`.
- Update check no longer lies (`checkUpdates` in sidepanel.js, Android branch): the anonymous GitHub API is limited to 60 requests/hour **per IP**, so on a shared carrier IP (Nigeria) it returns 403 and the app used to read that as "App is up to date". Now a failed/limited API call falls back to the release **atom feed** (`https://github.com/<repo>/releases.atom`, no API, no token, tag parsed from `Repository/<id>/<tag>`), both requests time out after 12 s (`soon()`), and if neither works the user is told "Could not check for app updates" instead of "up to date". APK download falls back to `releases/latest/download/KashMoniAI.apk`.
- Cost control: thinking-effort pill in the composer (`#pill-effort`, `EFFORTS`/`renderEffort`/`cycleEffort`/`applySavedEffort`; cycles Default→Quick→Deep, writes `settings.reasoning` as `reasoning.effort` and remembers the choice per model in `settings.effortMap`); 🧹 Compact chip (`#btn-compact`, `compactCurrentChat` → exported `compactChat` in agent.js forces `maybeCompact(..., force)`); the per-chat cost chip now shows **₦ and model calls** (`updateChips` + `settings.ngnRate`, default 1400, field `#s-ngnRate`) instead of just dollars.
- Model picker (`#pill-model`, `#model-menu`; `currentModel`/`renderModelMenu`/`pickModel` in sidepanel.js; choice saved as `settings.pick`). "Auto" = `tryFree` in agent.js: the free model (`settings.freeModel`, default openrouter/free) answers plain chat; if it calls a tool, only promises to act, fails or hits its limit (30-min cooldown), the main model takes over. Quick models list: `settings.quickModels`.
- Retry button after Stop/errors (`data-retry` in `render()` + handler in `wire()`); this CODEMAP.
- Live OpenRouter credit pill in the header (`#pill-credit` + `refreshCredit`/`startCreditWatch` in sidepanel.js, `.pill.credit` in sidepanel.css): shows the balance left, refreshes every 60 s, after each reply and on tap; hidden when no API key.
- Enter in the composer makes a new line (never sends) in both apps: `$("input").keydown` in `wire()` only sends on Ctrl/Cmd+Enter; `enterkeyhint="enter"` in web/index.html; send button titles say just "Send".
- Preview pages have a 📋 Copy button (`copyAll`/`copyEmbedded`/`copyTextFromDom`/`copyWrite` in `PREVIEW_JS`, `.toast` in `PREVIEW_CSS`, hidden `#doctext` + `doc.txt` for PDFs): copies the whole extracted text, falls back to the visible text. helper 1.4.7.
- Document previews (made by Kash Moni itself): `preview_document` tool in tools.js, `openDocument()` + `[data-preview]` cards in sidepanel.js, helper 1.4.6 converts RTF/ODS/ODP/old Office files.
- build-13: full permission by default (`confirmMode: "never"`, migration flag `permV2`); Android KeepAliveService; `waitForNetwork` retries in `callModel`.
- build-12: everything under the + menu; in-app Android voice (SpeechRecognizer); PC Whisper voice via helper `act_stt`; overlays offset beside the docked sidebar.
- build-11: prompt-caching fixes (date only in the prompt, block-wise truncation); sidebar history; voice menu; premium redesign.
