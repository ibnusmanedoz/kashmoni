# Kash Moni AI (v1.4)

Your own AI agent for your PC (a Chrome extension — works in any Chromium browser: Chrome, Brave, Edge, Opera) and your phone (an Android app). Both run on your OpenRouter key.

**What it does**
- Chat with streaming replies, using DeepSeek V4.1 Flash by default, with ⚡ Strong for hard jobs and an automatic fallback model.
- **Browser:** reads, clicks and types on pages, and debugs console errors and network requests. It uses your real browser on the PC (Chrome, Brave, Edge or Opera) and a built-in browser on the phone.
- **Workspace:** builds apps on your computer (files, terminal, dev servers, testing), then zips them with run instructions.
- Images (generate and edit), **3D models** (three.js, with GLB export), and web search (DuckDuckGo, Brave or Tavily).
- Attachments (images, PDFs, code, any file), voice 🎤 / 🔊, memory between chats, and projects.
- Connections (GitHub, Vercel, Netlify, Supabase, Cloudflare, Telegram, any API), spending limits, backups, and long chats that get summarized automatically.
- **Self-update:** ask Kash Moni to change itself. It edits this repo, GitHub builds the new version, and you install it with one tap.

```
pc/extension/   Chrome extension (Manifest V3, any Chromium browser) + the shared brain (js/agent.js, js/tools.js)
pc/helper/      Workspace helper (Python) - also updates the PC install
app/            Android app (native part: MainActivity.java)
web/            Android UI - generated from pc/extension by build-web.sh
termux/         Phone workspace helper setup
tools/          Build helpers
.github/        GitHub Actions: builds the APK on every push
```

---

## Install on the PC (Zorin / Ubuntu)

```bash
sudo apt install -y git python3 nodejs npm poppler-utils
cd ~ && git clone https://github.com/ibnusmanedoz/kashmoni.git kashmoni
```

1. In your browser, go to **chrome://extensions** (in Brave: **brave://extensions**, Edge: **edge://extensions**), turn on **Developer mode**, click **Load unpacked**, and choose `~/kashmoni/pc/extension`.
2. Start the workspace helper and keep this terminal open:
   ```bash
   cd ~/kashmoni/pc/helper && python3 kashmoni_helper.py
   ```
3. Open Kash Moni (KM icon or **Alt+K**), go to ⚙ Settings, paste your OpenRouter key and the helper token, then click **Save**.

**Start the helper automatically:** open Zorin **Startup Applications**, click **Add**, and enter the command `python3 /home/YOUR_NAME/kashmoni/pc/helper/kashmoni_helper.py`.

## Install on the phone (Android 10+)

1. Download **KashMoniAI.apk** from this repo's **Releases** page, open it and tap **Install**.
2. Open the app, go to ⚙ Settings, and paste your OpenRouter key.
3. **Optional, to build apps on the phone:** install **Termux** from F-Droid, then run:
   ```bash
   pkg update -y && mkdir -p ~/kashmoni-setup && cd ~/kashmoni-setup
   curl -LO https://raw.githubusercontent.com/ibnusmanedoz/kashmoni/main/termux/kashmoni_helper.py
   curl -LO https://raw.githubusercontent.com/ibnusmanedoz/kashmoni/main/termux/setup.sh
   bash setup.sh
   kashmoni
   ```
   Paste the token it prints into ⚙ Settings → Workspace helper.
4. **Or use the PC's helper over your hotspot:** on the PC, run `python3 kashmoni_helper.py --host 0.0.0.0`. In the app, set the address to `http://PC-IP:8765`. Find the PC's IP with `hostname -I`.

## Document previews
Documents the user attaches in the chat are saved to the workspace and get the same preview card, so you can open your own PDF/Word/Excel file in the reader. The AI is told to read attachments with the `preview_document` tool instead of writing a script.


Attach a document — or let Kash Moni create one — and a **preview card** appears in the chat with an **👁 Open preview** button. Tapping it renders the document as a real, readable page (in the app's own browser on the phone, or a new tab on the PC):

| File type | What you see |
| --- | --- |
| PDF | Every page as an image, with Fit / Zoom / Download / Print |
| Word **.docx** (and .odt/.rtf) | Headings and paragraphs as styled text |
| Excel **.xlsx**, **.csv** / .tsv | Real scrollable tables |
| PowerPoint **.pptx** | Slide-by-slide text |
| Markdown, code, JSON, logs, .txt | Formatted text / monospaced code |
| Images | The full-size picture |
| .zip | List of the files inside |

Kash Moni can also *read* the document, because the preview extracts its text — so "summarise this PDF" or "check the totals in this spreadsheet" works on the actual content. Previews are built by the workspace helper, so nothing is uploaded anywhere.

PDF pages need the poppler tools (installed once):

```bash
pkg install poppler              # Termux on the phone
sudo apt install poppler-utils   # Zorin / Ubuntu
```

`termux/setup.sh` does it for you. Every other format works with plain Python — no extra packages.

### Editing from the preview page

The preview page has its own small **✏️ Edit** button and a **⋯ More** menu, so you can fix a file without going back to the chat. Every change keeps a backup copy in `~/.kashmoni/trash/` for 7 days.

| What | Which files |
| --- | --- |
| **Edit the text** (full editor, saved straight into the file) | Markdown, .txt, code, JSON, .html, .csv |
| **Find & replace** — every occurrence, styles and layout untouched | .docx / .xlsx / .pptx, .odt / .ods / .odp, .rtf, plus all the text kinds |
| **Save a PDF copy** next to it | office documents (needs LibreOffice: `sudo apt install libreoffice`, or on the phone `apt install libreoffice-writer libreoffice-calc libreoffice-impress`) |
| **Make a duplicate**, **Rename**, **Delete** | any previewed file |

Replace in Office files edits the XML inside the zip, so the file keeps its fonts, tables and images (text split across runs is matched per paragraph). Plain-text kinds including CSV are replaced as raw text, so a replacement containing commas or quotes can change how a CSV parses. The preview refreshes itself after each change. PDFs are not editable — their pages are just images — but they can be copied, renamed or downloaded.

## Read aloud

Tap the 🔇 button in the chat header to make Kash Moni read its replies out loud. Every message also has its own **🔊 Read** and **📋 Copy** buttons underneath it — including messages from earlier chats, so you can scroll back and have any old reply read out or copied without starting a new one. The voice is Microsoft Edge's *natural* neural voice (Ava — female, or Andrew — male); pick one in ⚙ Settings → **Read aloud** → **Reader voice** and tap **▶ Preview voice** to hear it first.

The voices are made by the **workspace helper**, which needs the TTS engine installed once:

```bash
pip install edge-tts
```

`termux/setup.sh` installs it for you on the phone. If the helper is not running (or `edge-tts` is missing), read-aloud automatically falls back to the phone's built-in voice. Generated clips are cached in `~/.kashmoni/tts-cache`, so reading the same reply again is instant.

---

## Updating (no Claude needed)

**Getting updates**
- **PC:** ⚙ Settings → **Updates** → **Check for updates** → **Install update**. The helper downloads the new code and Kash Moni reloads itself. **Undo last update** rolls back.
- **Phone:** a green **"update available"** banner appears. Tap **Install**, wait for the download, and tap the APK to install it. Your chats and settings stay. Termux helper updates install from the same button.

**Changing Kash Moni**
1. Add a **GitHub connection** (⚙ Settings → Connections → GitHub; the token needs **repo** and **workflow** permissions).
2. Make sure the workspace helper is running.
3. Ask it in chat, for example *"Kash Moni, add a button that exports a chat as a PDF"*. Switch on ⚡ Strong (Kimi) for bigger changes.
4. It clones this repo into its workspace, saves a backup tag, makes the change, checks that it builds, and pushes. GitHub then builds the new APK in about 8 minutes.
5. Install the update as described above. If something breaks, tell it *"undo your last change"*, or use **Undo last update** on the PC.

## Features at a glance

| Where | What |
|---|---|
| 📁 chip | Projects: separate chats, instructions and workspace folder for each project |
| 📎 / 🎤 | Attach files or images / speak your message |
| 📄 preview card | Open any document (PDF, Word, Excel, CSV, Markdown, images) in a readable preview |
| 🔊 / 🔇 chip | Read replies aloud |
| ⚡ Strong | Use your strong model for this message |
| Settings → Spending | Daily/monthly budgets, "ask me every $X", and a usage table |
| Settings → Backup | Backup file or private GitHub repo `kashmoni-backup`, and restore |
| Settings → Reliability | Fallback model, and when to summarize long chats |
| Settings → Web search | DuckDuckGo (free), or Brave/Tavily (free API keys, more reliable) |
| Settings → Connections | GitHub, Vercel, Netlify, Supabase, Cloudflare, Telegram, custom APIs |
| Settings → Memory | What it remembers about you; add or delete entries |

More details about every feature are in `pc/README.md`.

## Troubleshooting

| Problem | Fix |
|---|---|
| ○ Workspace off | Start the helper, then check the address and token in Settings |
| "Update failed (local changes?)" | Run `cd ~/kashmoni && git stash`, then try again |
| Phone update won't install | Uninstall only if Android says the signature differs (it shouldn't). Back up first |
| 🎤 does nothing on PC | A tab opens asking for the microphone. Click **Allow**, then try again |
| A GitHub build fails | Open Actions → the failed run → the red step. Paste the error to Kash Moni (⚡ Strong) and ask it to fix it |
| Budget reached | Raise it in Settings → Spending |
