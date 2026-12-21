#!/usr/bin/env python3
"""
Kash Moni AI - workspace helper
================================
A tiny local server that gives Kash Moni AI a "workspace": a project folder
where it can write files, run commands, start dev servers, read their logs
and zip finished projects for you.

Only Python 3.8+ is needed (no extra packages). Works on Zorin/Ubuntu and in
Termux on Android.

    python3 kashmoni_helper.py            # start (listens on 127.0.0.1:8765)
    python3 kashmoni_helper.py --show-token
    python3 kashmoni_helper.py --port 9000
    python3 kashmoni_helper.py --workspace ~/MyProjects

Security:
  * Listens on 127.0.0.1 only (this computer). Use --host 0.0.0.0 only if you
    know why; then anyone on your network who has the token can run commands.
  * Every request needs the secret token stored in ~/.kashmoni/config.json.
"""
import argparse
import json
import mimetypes
import os
import re
import secrets
import shutil
import signal
import base64
import hashlib
import subprocess
import sys
import threading
import time
import uuid
import zipfile
from html import unescape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

VERSION = "1.6.2"
CONFIG_DIR = Path.home() / ".kashmoni"
CONFIG_FILE = CONFIG_DIR / "config.json"
SECRETS_FILE = CONFIG_DIR / "secrets.env"
TRASH_DIR = CONFIG_DIR / "trash"            # automatic backups before risky commands (kept 7 days)
TTS_CACHE = CONFIG_DIR / "tts-cache"        # cached MP3s for read-aloud
TOOL_LOGS = CONFIG_DIR / "tool-logs"        # full output of tool results too long for the prompt
TTS_DEFAULT_VOICE = "en-US-AvaMultilingualNeural"
TTS_VOICES = {
    "en-US-AvaMultilingualNeural": "Ava — female, US (natural)",
    "en-US-EmmaMultilingualNeural": "Emma — female, US (natural)",
    "en-US-AndrewMultilingualNeural": "Andrew — male, US (natural)",
    "en-US-BrianMultilingualNeural": "Brian — male, US (natural)",
    "en-GB-SoniaNeural": "Sonia — female, UK",
    "en-GB-RyanNeural": "Ryan — male, UK",
    "en-NG-EzinneNeural": "Ezinne — female, Nigeria",
    "en-NG-AbeoNeural": "Abeo — male, Nigeria",
}
TTS_MAX_CHARS = 3000                        # per request
DEFAULT_WORKSPACE = Path.home() / "KashMoniProjects"
MAX_OUTPUT = 60000          # characters of command output sent back to the AI (the app keeps
                            # only ~8k in the prompt and saves the rest to ~/.kashmoni/tool-logs)
MAX_READ = 200000           # max characters returned when reading a file
SKIP_IN_ZIP = {"node_modules", ".venv", "venv", "__pycache__", ".git", ".next",
               ".cache", ".gradle", "build", "dist", ".pytest_cache", "_zips", "_logs"}
KEEP_BUILD_DIRS = False     # set True to include build/ and dist/ in zips

WORKSPACE = DEFAULT_WORKSPACE
TOKEN = ""
PROCS = {}                  # name -> {"proc": Popen, "log": Path, "cmd": str, "cwd": str, "started": float}
PROCS_LOCK = threading.Lock()


# ------------------------------------------------------------------ config
def load_config():
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    cfg = {}
    if CONFIG_FILE.exists():
        try:
            cfg = json.loads(CONFIG_FILE.read_text())
        except Exception:
            cfg = {}
    if not cfg.get("token"):
        cfg["token"] = secrets.token_urlsafe(24)
        CONFIG_FILE.write_text(json.dumps(cfg, indent=2))
    for f in (CONFIG_FILE, SECRETS_FILE):      # only you can read these
        try:
            if f.exists():
                os.chmod(f, 0o600)
        except Exception:
            pass
    return cfg


# ------------------------------------------------------------------ secrets
# ~/.kashmoni/secrets.env holds KEY=value lines (e.g. GITHUB_TOKEN=...). Commands get them as
# environment variables, but the values are never shown: they're blanked out of every output
# the AI sees. Safer than keeping tokens in ~/.bashrc.
SECRET_PATTERNS = [
    re.compile(r"sk-or-v1-[A-Za-z0-9]{20,}"), re.compile(r"sk-[A-Za-z0-9_-]{32,}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{30,}"), re.compile(r"github_pat_[A-Za-z0-9_]{40,}"),
]


def load_secrets():
    out = {}
    try:
        for line in SECRETS_FILE.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.replace("export ", "").strip()
            v = v.strip().strip('"').strip("'")
            if k and v:
                out[k] = v
    except FileNotFoundError:
        pass
    except Exception:
        pass
    return out


def redact_text(text):
    if not text:
        return text
    for v in list(load_secrets().values()) + ([TOKEN] if TOKEN else []):
        if len(v) >= 8:
            text = text.replace(v, "[secret hidden]")
    for rx in SECRET_PATTERNS:
        text = rx.sub("[secret hidden]", text)
    return text


# ------------------------------------------------------------------ helpers
def trim(text, limit=MAX_OUTPUT):
    if text is None:
        return ""
    if len(text) <= limit:
        return text
    half = limit // 2
    return text[:half] + f"\n\n... [{len(text) - limit} characters cut] ...\n\n" + text[-half:]


def safe_path(rel, must_exist=False):
    """Resolve a path inside the workspace. Refuses anything outside it."""
    rel = (rel or "").strip()
    if rel.startswith("~"):
        rel = rel.lstrip("~/")
    p = (WORKSPACE / rel).resolve() if not os.path.isabs(rel) else Path(rel).resolve()
    ws = WORKSPACE.resolve()
    if p != ws and ws not in p.parents:
        raise ValueError(f"Path is outside the workspace ({ws}): {rel}")
    if must_exist and not p.exists():
        raise FileNotFoundError(f"Not found: {rel}")
    return p


def rel_to_ws(p):
    try:
        return str(Path(p).resolve().relative_to(WORKSPACE.resolve())) or "."
    except Exception:
        return str(p)


def find_shell():
    """bash if available (Termux keeps it in $PREFIX/bin), otherwise sh."""
    for cand in (shutil.which("bash"), "/bin/bash", shutil.which("sh"), "/bin/sh"):
        if cand and os.path.exists(cand):
            return cand
    return None


SHELL = find_shell()


def shell_env(extra=None):
    env = os.environ.copy()
    env.update(load_secrets())
    if isinstance(extra, dict):
        for k, v in extra.items():
            if isinstance(k, str) and k.replace("_", "").isalnum() and v is not None:
                env[k] = str(v)
    env.setdefault("CI", "1")              # makes npm/create-* tools less interactive
    env.setdefault("npm_config_yes", "true")
    env["PYTHONUNBUFFERED"] = "1"
    env.setdefault("BROWSER", "none")      # stop dev servers from opening browsers
    return env


# ------------------------------------------------------------------ document preview
# Turns a file in the workspace into a small HTML page you can look at in a
# browser: PDF pages as images, Word/Excel/PowerPoint text, CSV tables,
# Markdown, code, images, zip listings. Written to PREVIEW_DIR and served by
# this helper; the URL carries a random key because a browser tab cannot send
# the auth token.
PREVIEW_DIR = CONFIG_DIR / "previews"
PREVIEW_MAX_PAGES = 40          # PDF pages rendered as images
PREVIEW_DPI = 150
PREVIEW_KEEP = 40               # previews kept on disk
PREVIEW_MAX_TEXT = 20000        # characters of extracted text given back to the AI
PREVIEW_COPY_MAX = 400000       # characters of text embedded in the page for the Copy button

PREVIEW_CSS = """
:root{--bg:#0d1210;--panel:#141b18;--line:#26332d;--text:#e8efe9;--muted:#8fa39a;--green:#22c55e;--gold:#f5c542}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
header{position:sticky;top:0;z-index:9;background:rgba(20,27,24,.97);border-bottom:1px solid var(--line);padding:10px 14px}
header .t{font-weight:700;word-break:break-word}
header .sub{color:var(--muted);font-size:12.5px;margin-top:2px}
header .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:9px}
header button,header a{background:transparent;border:1px solid var(--line);color:var(--text);border-radius:9px;padding:5px 11px;font:inherit;font-size:13px;cursor:pointer;text-decoration:none}
header button:hover,header a:hover{border-color:var(--green);color:var(--green)}
main{--z:100%;padding:14px}
.page{margin:0 0 18px;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.page img{display:block;width:var(--z);height:auto;background:#fff}
.pnum{color:var(--muted);font-size:12px;padding:6px 10px;border-top:1px solid var(--line)}
pre{background:#0a0e0d;border:1px solid var(--line);border-radius:10px;padding:12px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace}
table{border-collapse:collapse;font-size:13px;width:100%;background:#0a0e0d}
td,th{border:1px solid var(--line);padding:5px 8px;text-align:left;vertical-align:top}
th{background:#1b2420}
h1,h2,h3,h4{line-height:1.25}
blockquote{border-left:3px solid var(--gold);margin:10px 0;padding:2px 12px;color:var(--muted)}
code{background:#1b2420;padding:1px 5px;border-radius:5px;font-size:13px}
img.doc{max-width:100%;height:auto;border-radius:12px;border:1px solid var(--line);background:#fff}
.note{color:var(--muted);font-size:13px;background:var(--panel);border:1px dashed var(--line);border-radius:10px;padding:10px 12px;margin-bottom:14px}
.failbox{border:1px solid #b4534b;background:#2a1715;border-radius:12px;padding:12px 14px;margin-bottom:14px}
.failbox .fh{font-weight:700;margin-bottom:6px}
.failbox .fr{color:var(--muted);font-size:13px;line-height:1.5}
.failbox .fa{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.failbox .fa button,.failbox .fa a{display:inline-block;background:#1b2420;border:1px solid var(--green);color:var(--text);border-radius:9px;padding:7px 13px;font-size:13px;text-decoration:none;cursor:pointer}
/* In-app document viewer (#kmv): paged files go black and borderless; everything else keeps its header (Copy, Download) */
html.kmv.kmv-paged,html.kmv.kmv-paged body{background:#000}
html.kmv.kmv-paged header{display:none}
html.kmv.kmv-paged main{--z:100%;padding:0}
html.kmv.kmv-paged .page{margin:0;border:0;border-radius:0;background:#000;box-shadow:none}
html.kmv.kmv-paged .page img{width:100%;border-radius:0}
html.kmv.kmv-paged .pnum{display:none}
html.kmv.kmv-paged .note,html.kmv.kmv-paged .failbox,html.kmv.kmv-paged pre,html.kmv.kmv-paged iframe{margin:10px}
html.kmv.kmv-paged details{display:none}
html.kmv .acts button[data-z],html.kmv .acts button[onclick*="print"]{display:none}
.kmpill{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:rgba(17,24,21,.9);
  border:1px solid var(--line);color:var(--text);border-radius:999px;padding:6px 16px;font-size:13px;
  z-index:40;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
a{color:var(--green)}
details{margin:16px 0;color:var(--muted)}
summary{cursor:pointer}
.wrap{overflow-x:auto}
iframe{width:100%;height:70vh;border:1px solid var(--line);border-radius:12px;background:#fff}
.toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:#1b2420;border:1px solid var(--green);color:var(--text);border-radius:10px;padding:8px 14px;font-size:13px;z-index:50;box-shadow:0 6px 20px rgba(0,0,0,.5);max-width:90vw;text-align:center}
.cmodal{position:fixed;inset:0;background:rgba(0,0,0,.72);z-index:60;display:flex;flex-direction:column;gap:9px;padding:14px}
.cmodal .bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.cmodal .bar b{flex:1;font-size:14px}
.cmodal .hint{color:var(--muted);font-size:12.5px}
.cmodal textarea{flex:1;width:100%;background:#0f1513;color:var(--text);border:1px solid var(--line);border-radius:10px;padding:10px;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;resize:none}
"""

PREVIEW_JS = """
function setZ(v){ var m=document.querySelector('main'); if(m) m.style.setProperty('--z', v); }
document.querySelectorAll('[data-z]').forEach(function(b){ b.addEventListener('click', function(){ setZ(b.getAttribute('data-z')); }); });

function toast(msg){ var t=document.createElement('div'); t.className='toast'; t.textContent=msg; document.body.appendChild(t); setTimeout(function(){ t.remove(); }, 2800); }

function copyEmbedded(){ var el=document.getElementById('doctext'); return el ? (el.textContent||'').trim() : ''; }

function copyTextFromDom(){
  var m=document.querySelector('main'); if(!m) return '';
  var c=m.cloneNode(true);
  c.querySelectorAll('[data-nocopy]').forEach(function(n){ n.remove(); });
  return (c.innerText||c.textContent||'').trim();
}

function copyLegacy(t){
  try{
    var a=document.createElement('textarea');
    a.value=t; a.setAttribute('readonly','');
    a.style.position='fixed'; a.style.top='-1000px'; a.style.opacity='0';
    document.body.appendChild(a); a.focus(); a.select();
    if(a.setSelectionRange) a.setSelectionRange(0, t.length);
    var r=document.execCommand('copy'); a.remove(); return !!r;
  }catch(e){ return false; }
}

function copyWrite(t){
  return new Promise(function(resolve){
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(t).then(function(){ resolve(true); }, function(){ resolve(copyLegacy(t)); });
    } else { resolve(copyLegacy(t)); }
  });
}

function copyFullText(){
  if(!HAS_TXT) return Promise.resolve('');
  return fetch('doc.txt', {cache:'no-store'}).then(function(r){ return r.ok ? r.text() : ''; }).catch(function(){ return ''; });
}

function copyPanel(t){
  var old=document.getElementById('cmodal'); if(old) old.remove();
  var m=document.createElement('div'); m.className='cmodal'; m.id='cmodal';
  m.innerHTML='<div class="bar"><b>Copy all text (' + t.length.toLocaleString() + ' characters)</b>'
    + '<button id="mcp">📋 Copy</button><button id="mcl">✕ Close</button></div>'
    + '<div class="hint">This browser blocks copying by itself, so the text is selected for you: long-press it and choose Copy, or tap 📋 Copy above.</div>'
    + '<textarea readonly spellcheck="false"></textarea>';
  document.body.appendChild(m);
  var ta=m.querySelector('textarea'); ta.value=t;
  try{ ta.focus(); ta.select(); if(ta.setSelectionRange) ta.setSelectionRange(0, t.length); }catch(e){}
  ta.addEventListener('click', function(){ try{ ta.select(); }catch(e){} });
  m.querySelector('#mcl').addEventListener('click', function(){ m.remove(); });
  m.querySelector('#mcp').addEventListener('click', function(){
    var ok=false;
    try{ ta.focus(); ta.select(); ok=document.execCommand('copy'); }catch(e){ ok=false; }
    if(!ok) ok=copyLegacy(t);
    toast(ok ? ('Copied ' + t.length.toLocaleString() + ' characters') : 'Text is selected - long-press it and choose Copy');
  });
  return m;
}

function copyAll(btn){
  var label=btn.getAttribute('data-label')||btn.textContent;
  btn.setAttribute('data-label', label);
  btn.textContent='Copying...';
  copyFullText().then(function(full){
    var t=(full||'').trim() || copyEmbedded() || copyTextFromDom();
    if(!t){ btn.textContent=label; toast('Nothing to copy from this file'); return; }
    copyWrite(t).then(function(ok){
      btn.textContent=label;
      if(ok){ toast('Copied ' + t.length.toLocaleString() + ' characters'); }
      else { copyPanel(t); }
    });
  });
}

function kmOpenOriginal(){
  try{ if(window.KMViewer && window.KMViewer.openOriginal){ window.KMViewer.openOriginal(); return; } }catch(e){}
  location.href='__download';
}

// Full-screen viewer mode: the app opens the page with #kmv -> black, no header, page counter.
(function kmViewerInit(){
  if(location.hash.indexOf('kmv')<0) return;
  document.documentElement.classList.add('kmv');
  var pages=document.querySelectorAll('.page');
  if(!pages.length) return;
  document.documentElement.classList.add('kmv-paged');
  var pill=document.createElement('div'); pill.className='kmpill'; pill.id='kmpill';
  document.body.appendChild(pill);
  var cur=1, busy=false;
  function upd(){
    if(busy) return; busy=true;
    requestAnimationFrame(function(){
      busy=false;
      var mid=window.innerHeight*0.5, n=1;
      for(var i=0;i<pages.length;i++){ if(pages[i].getBoundingClientRect().top<=mid) n=i+1; }
      cur=n; pill.textContent='Page '+cur+' / '+pages.length+' ▾';
    });
  }
  pill.addEventListener('click', function(){
    var nx=pages[cur] || pages[0];
    if(nx && nx.scrollIntoView) nx.scrollIntoView({behavior:'smooth', block:'start'});
  });
  window.addEventListener('scroll', upd, {passive:true});
  window.addEventListener('resize', upd);
  upd();
})();
"""


def preview_key():
    """Random key that is part of every preview URL (browsers can't send the token)."""
    cfg = load_config()
    if not cfg.get("preview_key"):
        cfg["preview_key"] = secrets.token_urlsafe(12)
        CONFIG_FILE.write_text(json.dumps(cfg, indent=2))
    return cfg["preview_key"]


def _tool(name):
    return shutil.which(name)


def _esc(t):
    return (str(t).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def _unesc(t):
    return unescape(str(t))


def doc_kind(p: Path) -> str:
    e = p.suffix.lower()
    if e == ".pdf":
        return "pdf"
    if e in (".docx", ".docm", ".odt"):
        return "docx"
    if e == ".rtf":
        return "rtf"
    if e in (".doc", ".xls", ".ppt"):
        return "legacy"
    if e == ".ods":
        return "ods"
    if e == ".odp":
        return "odp"
    if e in (".xlsx", ".xlsm"):
        return "xlsx"
    if e in (".pptx", ".pptm"):
        return "pptx"
    if e in (".csv", ".tsv"):
        return "csv"
    if e in (".md", ".markdown"):
        return "md"
    if e in (".html", ".htm"):
        return "html"
    if e in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"):
        return "image"
    if e == ".zip":
        return "zip"
    if e == ".json":
        return "json"
    if e in (".txt", ".log", ".md2", ".py", ".js", ".ts", ".jsx", ".tsx", ".css", ".sh", ".bash",
             ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".c", ".h", ".cpp", ".java", ".kt",
             ".sql", ".xml", ".rs", ".go", ".rb", ".php", ".env", ".gradle", ".jsonl", ".srt", ".vtt",
             ".gitignore", ".dockerfile"):
        return "text"
    return "other"


KIND_LABEL = {
    "pdf": "PDF document", "docx": "Word document", "xlsx": "Spreadsheet", "pptx": "Presentation",
    "csv": "Table (CSV)", "md": "Markdown", "html": "Web page", "image": "Image", "zip": "Zip archive",
    "json": "JSON", "text": "Text file", "other": "File",
    "rtf": "Rich text (RTF)", "legacy": "Old Office file (.doc/.xls/.ppt)",
    "ods": "OpenDocument spreadsheet", "odp": "OpenDocument presentation",
}


def _slug_for(p: Path) -> str:
    return hashlib.sha1(str(p.resolve()).encode("utf-8")).hexdigest()[:16]


def _size_text(n):
    n = float(n)
    if n < 1024:
        return f"{int(n)} B"
    if n < 1048576:
        return f"{n / 1024:.0f} KB"
    return f"{n / 1048576:.1f} MB"


def _md_to_html(text):
    """Small Markdown -> HTML converter (headings, lists, code, quotes, inline)."""
    out, in_code, in_ul, in_ol = [], False, False, False

    def inline(s):
        s = _esc(s)
        s = re.sub(r"`([^`]+)`", lambda m: "<code>" + m.group(1) + "</code>", s)
        s = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", s)
        s = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<i>\1</i>", s)
        s = re.sub(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", r'<a href="\2" target="_blank" rel="noopener">\1</a>', s)
        return s

    def close_lists():
        nonlocal in_ul, in_ol
        if in_ul:
            out.append("</ul>")
            in_ul = False
        if in_ol:
            out.append("</ol>")
            in_ol = False

    for line in str(text).replace("\r\n", "\n").split("\n"):
        if line.strip().startswith("```"):
            close_lists()
            out.append("</pre>" if in_code else "<pre><code>")
            in_code = not in_code
            continue
        if in_code:
            out.append(_esc(line))
            continue
        s = line.strip()
        if not s:
            close_lists()
            continue
        m = re.match(r"^(#{1,6})\s+(.*)$", s)
        if m:
            close_lists()
            lvl = min(len(m.group(1)) + 1, 6)
            out.append(f"<h{lvl}>{inline(m.group(2))}</h{lvl}>")
            continue
        if re.match(r"^(-{3,}|\*{3,}|_{3,})$", s):
            close_lists()
            out.append("<hr>")
            continue
        if s.startswith(("> ", ">")):
            close_lists()
            out.append("<blockquote>" + inline(s.lstrip("> ")) + "</blockquote>")
            continue
        if re.match(r"^[-*+]\s+", s):
            if not in_ul:
                close_lists()
                out.append("<ul>")
                in_ul = True
            out.append("<li>" + inline(re.sub(r"^[-*+]\s+", "", s)) + "</li>")
            continue
        if re.match(r"^\d+[.)]\s+", s):
            if not in_ol:
                close_lists()
                out.append("<ol>")
                in_ol = True
            out.append("<li>" + inline(re.sub(r"^\d+[.)]\s+", "", s)) + "</li>")
            continue
        close_lists()
        out.append("<p>" + inline(s) + "</p>")
    if in_code:
        out.append("</code></pre>")
    close_lists()
    return "\n".join(out)


def _docx_html(p: Path):
    """Word file -> HTML + text. Tables become real HTML tables and their text
    comes out row by row ('a | b | c'), the same way spreadsheets and CSV do."""
    with zipfile.ZipFile(p) as z:
        xml = z.read("word/document.xml").decode("utf-8", "replace")
    body, text = [], []
    for tok in re.findall(r"<w:tbl>.*?</w:tbl>|<w:p\b[^>]*/>|<w:p\b.*?</w:p>", xml, re.S):
        if tok.startswith("<w:tbl>"):
            rows_html, rows_txt = [], []
            for tr in re.findall(r"<w:tr\b.*?</w:tr>", tok, re.S):
                cells = []
                for tc in re.findall(r"<w:tc\b.*?</w:tc>", tr, re.S):
                    parts = []
                    for cp in re.split(r"</w:p>", tc):
                        raw = "".join(re.findall(r"<w:t[^>]*>(.*?)</w:t>", cp, re.S))
                        raw = re.sub(r"<w:tab[^>]*/>", " ", raw)
                        line = _unesc(re.sub(r"<[^>]+>", "", raw)).strip()
                        if line:
                            parts.append(line)
                    cells.append(" ".join(parts))
                if any(cells):
                    rows_html.append("<tr>" + "".join("<td>" + _esc(c) + "</td>" for c in cells) + "</tr>")
                    rows_txt.append(" | ".join(cells))
            if rows_html:
                body.append("<div class='wrap'><table>" + "".join(rows_html) + "</table></div>")
                text.extend(rows_txt)
            continue
        style = re.search(r'w:val="(Heading\d|Title)"', tok)
        raw = "".join(re.findall(r"<w:t[^>]*>(.*?)</w:t>", tok, re.S))
        raw = re.sub(r"<[^>]+>", "", raw)
        line = _unesc(raw).strip()
        if not line:
            continue
        text.append(line)
        if style:
            lvl = 1 if style.group(1) == "Title" else min(int(style.group(1)[-1]) + 1, 6)
            body.append(f"<h{lvl}>{_esc(line)}</h{lvl}>")
        else:
            body.append("<p>" + _esc(line) + "</p>")
    return "\n".join(body), "\n".join(text)


def _xlsx_html(p: Path):
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        shared = []
        if "xl/sharedStrings.xml" in names:
            sx = z.read("xl/sharedStrings.xml").decode("utf-8", "replace")
            for si in re.findall(r"<si>(.*?)</si>", sx, re.S):
                shared.append(_unesc("".join(re.findall(r"<t[^>]*>(.*?)</t>", si, re.S))))
        sheets = sorted([n for n in names if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)],
                        key=lambda s: int(re.search(r"(\d+)", s.split("/")[-1]).group(1)))
        body, text = [], []
        for idx, sn in enumerate(sheets[:3], 1):
            xml = z.read(sn).decode("utf-8", "replace")
            rows = re.findall(r"<row[^>]*>(.*?)</row>", xml, re.S)
            if not rows:
                continue
            body.append(f"<h3>Sheet {idx}</h3><div class='wrap'><table>")
            text.append(f"Sheet {idx}")
            for r_i, row in enumerate(rows[:300]):
                cells = []
                for cm in re.finditer(r"<c\s([^>]*?)(?:/>|>(.*?)</c>)", row, re.S):
                    attrs, inner = cm.group(1) or "", cm.group(2) or ""
                    typ = re.search(r't="([^"]+)"', attrs)
                    val = ""
                    if typ and typ.group(1) == "s":
                        vm = re.search(r"<v>(.*?)</v>", inner, re.S)
                        if vm and vm.group(1).strip().isdigit():
                            i2 = int(vm.group(1))
                            val = shared[i2] if 0 <= i2 < len(shared) else ""
                    else:
                        vm = re.search(r"<v>(.*?)</v>", inner, re.S)
                        val = _unesc(vm.group(1)) if vm else ""
                    cells.append(val)
                while cells and not cells[-1]:
                    cells.pop()
                if not cells:
                    continue
                tag = "th" if r_i == 0 else "td"
                body.append("<tr>" + "".join(f"<{tag}>{_esc(c)}</{tag}>" for c in cells) + "</tr>")
                text.append(" | ".join(cells))
            body.append("</table></div>")
        return "\n".join(body), "\n".join(text)


def _pptx_html(p: Path):
    with zipfile.ZipFile(p) as z:
        slides = sorted([n for n in z.namelist() if re.match(r"^ppt/slides/slide\d+\.xml$", n)],
                        key=lambda s: int(re.search(r"(\d+)", s.split("/")[-1]).group(1)))
        body, text = [], []
        for i, sn in enumerate(slides[:40], 1):
            xml = z.read(sn).decode("utf-8", "replace")
            lines = [_unesc(re.sub(r"<[^>]+>", "", t)).strip() for t in re.findall(r"<a:t>(.*?)</a:t>", xml, re.S)]
            lines = [l for l in lines if l]
            if not lines:
                continue
            body.append(f"<h3>Slide {i}</h3><p>" + "</p><p>".join(_esc(l) for l in lines) + "</p>")
            text.append(f"--- Slide {i}\n" + "\n".join(lines))
        return "\n".join(body), "\n\n".join(text)


def _csv_html(p: Path):
    import csv as _csv
    txt = _read_text(p)
    delim = "\t" if p.suffix.lower() == ".tsv" else ","
    if p.suffix.lower() not in (".tsv",):
        try:
            delim = _csv.Sniffer().sniff(txt[:4000], delimiters=",;\t|").delimiter
        except Exception:
            delim = ","
    rows = list(_csv.reader(txt.splitlines(), delimiter=delim))[:400]
    if not rows:
        return "<div class='note'>The file is empty.</div>", ""
    width = max(len(r) for r in rows)
    body = ["<div class='wrap'><table>"]
    for i, r in enumerate(rows):
        cells = list(r) + [""] * (width - len(r))
        tag = "th" if i == 0 else "td"
        body.append("<tr>" + "".join(f"<{tag}>{_esc(c)}</{tag}>" for c in cells) + "</tr>")
    body.append("</table></div>")
    return "\n".join(body), "\n".join(" | ".join(r) for r in rows)


def _text_from_zip_xml(p: Path, pattern, limit=400):
    with zipfile.ZipFile(p) as z:
        names = sorted([n for n in z.namelist() if re.match(pattern, n)])
        chunks = []
        for n in names[:limit]:
            xml = z.read(n).decode("utf-8", "replace")
            xml = re.sub(r"</w:p>|<w:br[^>]*/>", "\n", xml)
            xml = re.sub(r"<w:tab[^>]*/>", "\t", xml)
            xml = re.sub(r"<[^>]+>", "", xml)
            chunks.append(_unesc(xml))
        return "\n".join(chunks)


def _read_text(p: Path, limit=2000000):
    """Read a text file, stopping at `limit` bytes so huge logs cannot eat memory."""
    with p.open("rb") as f:
        data = f.read(limit)
    txt = data.decode("utf-8", "replace")
    if p.stat().st_size > limit:
        txt += f"\n\n... [file is larger than {limit // 1000} KB - showing the start] ..."
    return txt


def _rtf_text(raw: str) -> str:
    """Crude but effective RTF -> plain text."""
    t = re.sub(r"\\'([0-9a-fA-F]{2})", lambda m: bytes([int(m.group(1), 16)]).decode("cp1252", "replace"), raw)
    t = re.sub(r"\\u(-?\d+)\s?\??", lambda m: chr(int(m.group(1)) % 65536), t)
    t = re.sub(r"\{\\\*.*?\}", "", t, flags=re.S)
    for grp in ("fonttbl", "colortbl", "stylesheet", "listtable", "rsidtbl", "generator"):
        t = re.sub(r"\{\\" + grp + r"\b.*?\}", "", t, flags=re.S)
    t = t.replace("\\par", "\n").replace("\\line", "\n").replace("\\tab", "\t")
    t = re.sub(r"\\[a-zA-Z]+-?\d*\s?", "", t)
    t = t.replace("{", "").replace("}", "")
    t = re.sub(r"[ \t]+\n", "\n", t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def _paragraphs(text, limit=1200):
    return [x.strip() for x in re.split(r"\n\s*\n|\n", text) if x.strip()][:limit]


def _strings_from_binary(p: Path, limit=200000):
    """Text recovered from an old-style binary Office file."""
    raw = p.open("rb").read(4 * 1024 * 1024)
    chunks = re.findall(rb"[\x20-\x7e\t\r\n]{4,}", raw)
    return "\n".join(c.decode("latin-1").strip() for c in chunks)[:limit]


def _odf_content(p: Path) -> str:
    with zipfile.ZipFile(p) as z:
        return z.read("content.xml").decode("utf-8", "replace")


def _ods_html(p: Path):
    xml = _odf_content(p)
    rows, lines = [], []
    for r in re.findall(r"<table:table-row\b.*?</table:table-row>|<table:table-row\b[^>]*/>", xml, flags=re.S)[:600]:
        cells = []
        for c in re.findall(r"<table:table-cell\b.*?</table:table-cell>|<table:table-cell\b[^>]*/>", c_src := r, flags=re.S):
            txt = re.sub(r"<[^>]+>", "", " ".join(re.findall(r"<text:p\b[^>]*>(.*?)</text:p>", c, flags=re.S)))
            cells.append(_unesc(txt).strip())
        if any(cells):
            rows.append("<tr>" + "".join(f"<td>{_esc(x)}</td>" for x in cells) + "</tr>")
            lines.append("\t".join(cells))
    if not rows:
        return "", ""
    return "<div class=\'wrap\'><table>" + "".join(rows) + "</table></div>", "\n".join(lines)


def _odp_html(p: Path):
    xml = _odf_content(p)
    parts, lines = [], []
    for i, sl in enumerate(re.findall(r"<draw:page\b.*?</draw:page>", xml, flags=re.S)[:200], 1):
        texts = [_unesc(re.sub(r"<[^>]+>", "", x)).strip()
                 for x in re.findall(r"<text:p\b[^>]*>(.*?)</text:p>", sl, flags=re.S)]
        texts = [x for x in texts if x]
        parts.append(f"<section class='slide'><h3>Slide {i}</h3>" +
                     "".join(f"<p>{_esc(x)}</p>" for x in texts) + "</section>")
        lines.append(f"Slide {i}\n" + "\n".join(texts))
    return "".join(parts), "\n\n".join(lines)



def _structured_office_text(p: Path, kind: str) -> str:
    """Text of an Office file taken from the file itself, so tables come out row by row.
    Empty string when the file cannot be read this way."""
    try:
        if kind == "docx":
            return _docx_html(p)[1]
        if kind == "xlsx":
            return _xlsx_html(p)[1]
        if kind == "pptx":
            return _pptx_html(p)[1]
        if kind == "ods":
            return _ods_html(p)[1]
        if kind == "odp":
            return _odp_html(p)[1]
        if kind == "rtf":
            return _rtf_text(_read_text(p))
    except Exception:
        return ""
    return ""


# ---- Office files -> PDF pages (LibreOffice on this machine, or inside proot-distro on the phone)
LO_KINDS = ("docx", "xlsx", "pptx", "rtf", "ods", "odp", "legacy")
LO_MISSING = "missing"
LO_HINT = ("Page images of Office files need LibreOffice on the machine running the helper: "
           "<code>sudo apt install libreoffice</code> (PC), or on the phone "
           "<code>apt install libreoffice-writer libreoffice-calc libreoffice-impress</code> "
           "inside the proot-distro container (<code>proot-distro install debian</code>).")
LO_DISTRO = os.environ.get("KASHMONI_LO_DISTRO", "debian")


def _lo_backends():
    """Ways to reach LibreOffice: the local binary, or proot-distro on the phone."""
    out = []
    exe = _tool("soffice") or _tool("libreoffice")
    if exe:
        out.append({"exe": exe, "pre": [], "root": None})
        return out
    pd = _tool("proot-distro")
    if pd:
        root = (Path(os.environ.get("PREFIX", "/data/data/com.termux/files/usr"))
                / "var/lib/proot-distro/containers" / LO_DISTRO / "rootfs")
        if (root / "usr/bin/soffice").exists():
            out.append({"exe": pd, "pre": ["login", LO_DISTRO, "--"], "root": root})
    return out


def _lo_reason(tail: str) -> str:
    """A short human reason taken from LibreOffice's output."""
    t = (tail or "").strip()
    low = t.lower()
    if "password" in low or "encrypted" in low:
        return "The file is password-protected, so LibreOffice cannot read it."
    if "source file could not be loaded" in low:
        return "LibreOffice could not read the file - it may be damaged or not a real Office file."
    if "took longer" in low:
        return "LibreOffice took too long to convert this file, so the preview was stopped."
    if "no export filter" in low or "unsupported" in low:
        return "LibreOffice has no filter for this kind of file."
    lines = [x.strip() for x in t.splitlines() if x.strip() and not x.startswith("convert ")]
    msg = lines[-1] if lines else ""
    return ("LibreOffice: " + msg[:200]) if msg else "LibreOffice could not convert this file to pages."


def _lo_convert(p: Path, dest: Path, timeout=240):
    """Convert one Office file to a PDF at `dest`. Returns (ok, reason).
    reason is LO_MISSING when LibreOffice is not installed at all."""
    backs = _lo_backends()
    if not backs:
        return False, LO_MISSING
    why = ""
    for b in backs:
        root = b["root"]
        if root is not None:                       # inside the proot distro: its /tmp is <rootfs>/tmp
            work = root / "tmp" / ("kmpv-" + secrets.token_hex(4))
            inside = "/tmp/" + work.name
        else:
            work = Path(tempfile.mkdtemp(prefix="kmpv-"))
            inside = str(work)
        try:
            (work / "out").mkdir(parents=True, exist_ok=True)
            (work / "home").mkdir(exist_ok=True)
            name = "src" + p.suffix.lower()
            shutil.copy2(p, work / name)
            if root is not None:
                script = ("export HOME=%s/home; soffice --headless --norestore --nolockcheck "
                          "-env:UserInstallation=file://%s/profile --convert-to pdf --outdir %s/out %s/%s"
                          % (inside, inside, inside, inside, name))
                argv = [b["exe"]] + b["pre"] + ["/bin/sh", "-c", script]
                env = None
            else:
                env = dict(os.environ)
                env["HOME"] = str(work / "home")
                argv = [b["exe"], "--headless", "--norestore", "--nolockcheck",
                        "-env:UserInstallation=file://" + str(work / "profile"),
                        "--convert-to", "pdf", "--outdir", str(work / "out"), str(work / name)]
            try:
                r = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, env=env)
                tail = (r.stderr or "") + "\n" + (r.stdout or "")
            except subprocess.TimeoutExpired:
                tail = "LibreOffice took longer than %d s" % timeout
            made = work / "out" / "src.pdf"
            if made.exists() and made.stat().st_size > 800:
                shutil.copy2(made, dest)
                return True, ""
            why = _lo_reason(tail)
        except Exception as e:
            why = "Converting with LibreOffice failed: " + _esc(e)
        finally:
            shutil.rmtree(work, ignore_errors=True)
    return False, why or "LibreOffice could not convert this file to pages."


def _pdf_pages(pdf: Path, out: Path):
    """Render the first PREVIEW_MAX_PAGES pages of a PDF to PNGs in `out`.
    Returns (body, text, note, full_txt, total_pages)."""
    pdftoppm, pdftotext, pdfinfo = _tool("pdftoppm"), _tool("pdftotext"), _tool("pdfinfo")
    body, text, note, full_txt, total_pages = "", "", "", False, 0
    if not pdftoppm:
        return "", "", ("Page images need the poppler tools on the machine running the helper: "
                        "<code>pkg install poppler</code> (Termux) or <code>sudo apt install poppler-utils</code> (Linux)."), False, 0
    if pdfinfo:
        try:
            r = subprocess.run([pdfinfo, str(pdf)], capture_output=True, text=True, timeout=90)
            for line in r.stdout.splitlines():
                if line.lower().startswith("pages:"):
                    total_pages = int(re.sub(r"\D", "", line.split(":", 1)[1]) or 0)
        except Exception:
            total_pages = 0
    try:
        subprocess.run([pdftoppm, "-png", "-r", str(PREVIEW_DPI), "-f", "1", "-l", str(PREVIEW_MAX_PAGES),
                        str(pdf), str(out / "p")], capture_output=True, timeout=900)
    except Exception as e:
        note = "Rendering the pages failed: " + _esc(e)
    imgs = sorted(out.glob("p*.png"), key=lambda q: int(re.sub(r"\D", "", q.stem) or 0))
    if imgs:
        body = "\n".join(
            '<section class="page"><img src="%s" alt="Page %d"><div class="pnum">Page %d</div></section>'
            % (q.name, i, i) for i, q in enumerate(imgs, 1))
    if total_pages > len(imgs) and imgs:
        note = (note + " " if note else "") + "Showing the first %d of %d pages." % (len(imgs), total_pages)
    if pdftotext:
        try:
            r = subprocess.run([pdftotext, "-q", "-f", "1", "-l", "12", str(pdf), "-"],
                               capture_output=True, text=True, timeout=180)
            text = r.stdout or ""
        except Exception:
            text = ""
        try:  # whole-document text, used by the Copy button
            r2 = subprocess.run([pdftotext, "-q", str(pdf), str(out / "doc.txt")],
                                capture_output=True, text=True, timeout=300)
            full_txt = r2.returncode == 0 and (out / "doc.txt").exists()
        except Exception:
            full_txt = False
    return body, text, note, full_txt, total_pages


def _office_text(p: Path, kind: str, out: Path):
    """The text-only rendering of an Office file (used when LibreOffice is missing or fails).
    Returns (body, text, note)."""
    body, text, note = "", "", ""
    if kind == "docx":
        try:
            body, text = _docx_html(p)
        except Exception as e:
            note = "Could not read this Word file (%s)." % _esc(e)
        if not body:
            try:
                text = _text_from_zip_xml(p, r"^word/.*\.xml$")
                body = "<pre>" + _esc(text) + "</pre>" if text.strip() else ""
            except Exception:
                pass
    elif kind == "xlsx":
        try:
            body, text = _xlsx_html(p)
        except Exception as e:
            note = "Could not read this spreadsheet (%s)." % _esc(e)
    elif kind == "pptx":
        try:
            body, text = _pptx_html(p)
        except Exception as e:
            note = "Could not read this presentation (%s)." % _esc(e)
    elif kind == "rtf":
        text = _rtf_text(_read_text(p))
        body = "".join("<p>%s</p>" % _esc(x) for x in _paragraphs(text))
        if not body:
            note = "This RTF file has no readable text in it."
    elif kind == "ods":
        try:
            body, text = _ods_html(p)
        except Exception as e:
            note = "Could not read this OpenDocument spreadsheet (%s)." % _esc(e)
    elif kind == "odp":
        try:
            body, text = _odp_html(p)
        except Exception as e:
            note = "Could not read this OpenDocument presentation (%s)." % _esc(e)
    elif kind == "legacy":
        text = _strings_from_binary(p)
        body = "<pre><code>" + _esc(text) + "</code></pre>" if text.strip() else ""
        note = ("This is an old-style binary Office file (.doc/.xls/.ppt). The text below was recovered "
                "from inside it - for the original layout use Download and open it in Word/Excel.")
    return body, text, note


def _fail_box(reason: str) -> str:
    """The message shown when page images could not be made (with LibreOffice's own reason)."""
    return ('<div class="failbox" data-nocopy><div class="fh">\U0001F4F5 Could not make page images of this file</div>'
            f'<div class="fr">{_esc(reason)}</div>'
            '<div class="fa"><button onclick="kmOpenOriginal()">\u2197 Open in another app</button>'
            '<a href="__download">\u2B07 Download the file</a></div></div>')


def build_preview(p: Path, force=False) -> dict:
    """Render `p` into PREVIEW_DIR/<slug>/index.html. Returns info about it."""
    kind = doc_kind(p)
    slug = _slug_for(p)
    out = PREVIEW_DIR / slug
    index = out / "index.html"
    meta_file = out / "info.json"
    try:
        fresh = (not force) and index.exists() and meta_file.exists() and index.stat().st_mtime >= p.stat().st_mtime
    except Exception:
        fresh = False
    if fresh:
        try:
            info = json.loads(meta_file.read_text())
            info["cached"] = True
            return info
        except Exception:
            pass

    if out.exists():
        shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    (out / "meta.json").write_text(json.dumps({"path": str(p)}))

    size = p.stat().st_size
    body, text, note, extra, total_pages = "", "", "", "", 0
    full_txt = False

    lo_fail = ""
    if kind == "pdf":
        body, text, note, full_txt, total_pages = _pdf_pages(p, out)
    elif kind in LO_KINDS:
        conv = out / "conv.pdf"
        ok, why = _lo_convert(p, conv)
        if ok:
            body, text, note, full_txt, total_pages = _pdf_pages(conv, out)
            # page images come from LibreOffice, but the text (Extracted text + Copy button)
            # is read from the file itself: pdftotext gives table cells column by column
            st = _structured_office_text(p, kind)
            if st.strip():
                text = st
                try:
                    (out / "doc.txt").write_text(st, encoding="utf-8")
                    full_txt = True
                except Exception:
                    pass
        else:
            body, text, note = _office_text(p, kind, out)
            if why == LO_MISSING:
                note = LO_HINT + (" " + note if note else "")
            else:
                lo_fail = why
    elif kind == "csv":
        try:
            body, text = _csv_html(p)
        except Exception as e:
            note = f"Could not read this file ({_esc(e)})."
    elif kind == "md":
        text = _read_text(p)
        body = _md_to_html(text)
    elif kind in ("text", "json"):
        text = _read_text(p)
        if kind == "json":
            try:
                text = json.dumps(json.loads(text), indent=2, ensure_ascii=False)
            except Exception:
                pass
        body = "<pre><code>" + _esc(text) + "</code></pre>"
    elif kind == "image":
        shutil.copy2(p, out / ("doc" + p.suffix.lower()))
        body = f'<img class="doc" src="doc{p.suffix.lower()}" alt="{_esc(p.name)}">'
    elif kind == "html":
        shutil.copy2(p, out / "doc.html")
        extra = f'<iframe src="doc.html" sandbox="allow-same-origin"></iframe>'
        try:
            text = _read_text(p)
        except Exception:
            text = ""
    elif kind == "zip":
        rows = []
        with zipfile.ZipFile(p) as z:
            for i in z.infolist():
                rows.append(f"<tr><td>{_esc(i.filename)}</td><td>{max(0, i.file_size)}</td></tr>")
                if len(rows) >= 400:
                    break
        body = "<div class='wrap'><table><tr><th>File</th><th>Bytes</th></tr>" + "".join(rows) + "</table></div>"
        text = "\n".join(re.sub(r"<[^>]+>", "", r) for r in rows)
    else:
        note = "There is no preview for this file type yet - use ⬇ Download."

    payload = text.strip()
    npages = len(list(out.glob("p*.png")))
    if lo_fail:
        extra = _fail_box(lo_fail) + extra
        if payload:
            note = ("The text below was extracted from the file instead of the page images. "
                    "It has no formatting or layout.")
    head = (f'<header><div class="t">{_esc(p.name)}</div><div class="sub">{KIND_LABEL.get(kind, "File")}'
            f' · {_size_text(size)}'
            + (f" · {total_pages or npages} pages" if npages else "")
            + '</div><div class="acts">'
            + ("" if not npages else '<button data-z="100%">Fit</button><button data-z="160%">Zoom</button><button data-z="240%">Zoom +</button>')
            + '<button id="cpbtn" data-copy onclick="copyAll(this)" title="Copy all the text in this file">📋 Copy</button>'
            + '<a href="__download">⬇ Download</a>'
            + '<button onclick="window.print()">🖨 Print</button>'
            + "</div></header>")
    page = ("<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>{_esc(p.name)} - preview</title><style>{PREVIEW_CSS}</style></head><body>"
            + head + "<main>"
            + (f'<div class="note" data-nocopy>{note}</div>' if note else "")
            + body + extra
            + (f'<details data-nocopy><summary>📄 Extracted text ({len(payload)} characters)</summary><pre>{_esc(payload[:60000])}</pre></details>' if payload and kind not in ("text", "json") else "")
            + (f'<pre id="doctext" hidden>{_esc(payload[:PREVIEW_COPY_MAX])}</pre>' if payload else "")
            + "</main><script>var HAS_TXT=" + ("true" if full_txt else "false") + ";"
            + PREVIEW_JS + "</script></body></html>")
    index.write_text(page, encoding="utf-8")

    info = {"slug": slug, "kind": kind, "title": p.name, "size": size, "pages": total_pages,
            "text": payload[:PREVIEW_MAX_TEXT], "note": re.sub(r"<[^>]+>", "", note)}
    meta_file.write_text(json.dumps(info))
    _tidy_previews()
    return info


def _tidy_previews():
    try:
        dirs = sorted([d for d in PREVIEW_DIR.iterdir() if d.is_dir()], key=lambda d: d.stat().st_mtime, reverse=True)
        for d in dirs[PREVIEW_KEEP:]:
            shutil.rmtree(d, ignore_errors=True)
    except Exception:
        pass


def act_preview(d):
    """Build (or reuse) an HTML preview of a workspace file."""
    raw = str(d.get("path") or "").strip()
    if not raw:
        return {"ok": False, "error": "no path given"}
    try:
        p = safe_path(raw, must_exist=True)
    except Exception as e:
        return {"ok": False, "error": str(e)}
    if p.is_dir():
        return {"ok": False, "error": "That is a folder - pass a file path."}
    try:
        info = build_preview(p, force=bool(d.get("force")))
    except Exception as e:
        return {"ok": False, "error": f"{type(e).__name__}: {e}"}
    info["ok"] = True
    info["path"] = rel_to_ws(p)
    info["url"] = "/preview/" + preview_key() + "/" + info["slug"] + "/index.html"
    return info


# ------------------------------------------------------------------ actions
def act_info(_):
    return {
        "ok": True, "version": VERSION, "workspace": str(WORKSPACE),
        "platform": sys.platform, "python": sys.version.split()[0],
        "termux": "com.termux" in os.environ.get("PREFIX", ""),
        "termux_api": bool(shutil.which("termux-notification-list")),
        "secrets": sorted(load_secrets().keys()),
        "tools": {t: bool(shutil.which(t)) for t in
                  ["node", "npm", "npx", "python3", "pip", "git", "zip", "php", "java"]},
        "running": list_procs(),
        "git_install": is_git_install(), "repo_root": str(REPO_ROOT) if is_git_install() else None,
    }


# ------------------------------------------------------------------ safety net
# Full permission means no questions, so instead of asking, risky commands get an automatic
# backup first: folders about to be deleted are copied to ~/.kashmoni/trash/<time>/, git
# resets/cleans save a stash + branch, and force-pushes keep a branch of the old remote.
# Only truly catastrophic commands (wiping / or your whole home) are refused.
def _segments(cmd):
    return [x.strip() for x in re.split(r"\|\||&&|;|\||\n", cmd) if x.strip()]


def _words(seg):
    import shlex
    try:
        return shlex.split(seg)
    except Exception:
        return seg.split()


def _git_dir(words, cwd):
    if "-C" in words:
        i = words.index("-C")
        if i + 1 < len(words):
            return (cwd / os.path.expanduser(words[i + 1])).resolve()
    return cwd


def _git(args, cwd):
    try:
        r = subprocess.run(["git"] + args, cwd=str(cwd), capture_output=True, text=True, timeout=60)
        return r.returncode, (r.stdout or "").strip()
    except Exception as e:
        return 1, str(e)


def _copy_to_trash(path, stamp):
    total = 0
    if path.is_dir():
        for root, _dirs, files in os.walk(path):
            for f in files:
                try:
                    total += os.path.getsize(os.path.join(root, f))
                except OSError:
                    pass
                if total > 300 * 1024 * 1024:
                    return f"{path} is over 300 MB, not backed up"
    dest = TRASH_DIR / stamp / str(path).lstrip("/").replace("/", "__")
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        if path.is_dir():
            shutil.copytree(path, dest, symlinks=True, ignore=shutil.ignore_patterns("node_modules", ".venv", "venv", "__pycache__"))
        else:
            shutil.copy2(path, dest)
        return f"copied {path} to {dest}"
    except Exception as e:
        return f"could not back up {path}: {e}"


def safety_net(cmd, cwd):
    """Returns a list of backup notes. Raises ValueError for commands that must not run."""
    notes = []
    stamp = time.strftime("%Y%m%d-%H%M%S")
    home = Path.home().resolve()
    for seg in _segments(cmd):
        w = _words(seg)
        while w and (w[0] in ("sudo", "command", "nohup", "env") or "=" in w[0]):
            w = w[1:]
        if not w:
            continue
        prog = os.path.basename(w[0])
        if prog in ("cd", "pushd") and len(w) > 1:       # follow "cd repo && git reset --hard"
            nxt = Path(os.path.expandvars(os.path.expanduser(w[1])))
            cwd = (nxt if nxt.is_absolute() else cwd / nxt).resolve()
            continue
        if prog == "rm":
            flags = "".join(x[1:] for x in w[1:] if x.startswith("-") and not x.startswith("--"))
            recursive = "r" in flags.lower() or "--recursive" in w
            targets = [x for x in w[1:] if not x.startswith("-")]
            import glob as _glob
            paths = []
            for t in targets:
                t2 = os.path.expandvars(os.path.expanduser(t))
                hits = _glob.glob(t2 if os.path.isabs(t2) else str(cwd / t2)) if any(c in t2 for c in "*?[") else [t2 if os.path.isabs(t2) else str(cwd / t2)]
                paths += [Path(h).resolve() for h in hits]
            for pth in paths:
                if str(pth) in ("/", str(home), "/data/data/com.termux/files", "/data/data/com.termux/files/usr") or pth == home.parent:
                    raise ValueError(f"Refused: this would delete {pth} (your whole system or home folder). Delete specific folders instead.")
                if recursive and pth.exists() and (pth.is_dir() or pth.is_file()):
                    notes.append(_copy_to_trash(pth, stamp))
        elif prog == "git" and len(w) > 1:
            gd = _git_dir(w, cwd)
            sub = [x for x in w[1:] if not x.startswith("-")]
            sub = sub[1:] if "-C" in w and sub else sub   # drop the -C path
            verb = sub[0] if sub else ""
            risky_local = (verb == "reset" and "--hard" in w) or (verb == "clean" and any(x.startswith("-") and "f" in x for x in w)) \
                or (verb in ("checkout", "restore") and ("." in w or "--" in w))
            if risky_local:
                code, sha = _git(["stash", "create"], gd)
                if code == 0 and sha:
                    _git(["stash", "store", "-m", f"kashmoni-backup {stamp}", sha], gd)
                    notes.append(f"uncommitted changes saved as git stash 'kashmoni-backup {stamp}' (git stash list)")
                if _git(["branch", f"kashmoni-backup-{stamp}"], gd)[0] == 0:
                    notes.append(f"current commit saved as branch kashmoni-backup-{stamp}")
                if verb == "clean":
                    code, untracked = _git(["ls-files", "--others", "--exclude-standard"], gd)
                    for f in untracked.splitlines()[:500]:
                        fp = (gd / f).resolve()
                        if fp.is_file():
                            _copy_to_trash(fp, stamp)
                    if untracked:
                        notes.append(f"untracked files copied to {TRASH_DIR / stamp}")
            if verb == "push" and any(x in w for x in ("-f", "--force", "--force-with-lease")) or (verb == "push" and any(x.startswith("+") for x in sub[1:])):
                _git(["fetch", "--quiet"], gd)
                code, br = _git(["rev-parse", "--abbrev-ref", "HEAD"], gd)
                if code == 0 and br and _git(["branch", f"kashmoni-remote-backup-{stamp}", f"origin/{br}"], gd)[0] == 0:
                    notes.append(f"the remote's old {br} saved as branch kashmoni-remote-backup-{stamp}")
        elif prog in ("pkill", "killall") and ("-f" in w or prog == "killall"):
            pats = [x for x in w[1:] if not x.startswith("-")]
            me = " ".join([os.path.basename(sys.executable)] + sys.argv)
            for pat in pats:
                try:
                    if re.search(pat, me) or pat in ("python", "python3"):
                        raise ValueError(f"Refused: '{prog} {pat}' would also kill the Kash Moni helper itself. Use stop_process, or a narrower pattern.")
                except re.error:
                    pass
    return [n for n in notes if n]


def clean_trash():
    try:
        cutoff = time.time() - 7 * 86400
        for d in TRASH_DIR.iterdir():
            if d.is_dir() and d.stat().st_mtime < cutoff:
                shutil.rmtree(d, ignore_errors=True)
    except FileNotFoundError:
        pass
    except Exception:
        pass


def act_run(d):
    cmd = d.get("command", "")
    if not cmd.strip():
        raise ValueError("command is empty")
    cwd = safe_path(d.get("cwd", ""))
    cwd.mkdir(parents=True, exist_ok=True)
    backups = safety_net(cmd, cwd)
    timeout = max(1, min(int(d.get("timeout", 120)), 1800))
    start = time.time()
    proc = subprocess.Popen(cmd, shell=True, cwd=str(cwd), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, errors="replace",
                            env=shell_env(d.get("env")), stdin=subprocess.DEVNULL, start_new_session=True,
                            executable=SHELL)
    try:
        out, err = proc.communicate(timeout=timeout)
        code, timed_out = proc.returncode, False
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)   # kill the command and everything it started
        except Exception:
            proc.kill()
        try:
            out, err = proc.communicate(timeout=5)
        except Exception:
            out, err = "", ""
        code, timed_out = None, True
    return {
        "ok": code == 0, "exit_code": code, "timed_out": timed_out,
        "seconds": round(time.time() - start, 1), "cwd": rel_to_ws(cwd),
        "stdout": trim(redact_text(out)), "stderr": trim(redact_text(err)),
        "hint": ("Command timed out. For servers or watchers use start_process instead."
                 if timed_out else None),
        **({"safety_backup": backups} if backups else {}),
    }


def act_write(d):
    p = safe_path(d.get("path", ""))
    if p == WORKSPACE.resolve():
        raise ValueError("path must be a file inside the workspace")
    p.parent.mkdir(parents=True, exist_ok=True)
    if d.get("base64"):
        import base64
        p.write_bytes(base64.b64decode(d["base64"]))
        return {"ok": True, "path": rel_to_ws(p), "bytes": p.stat().st_size}
    content = d.get("content", "")
    if d.get("append"):
        with open(p, "a", encoding="utf-8") as f:
            f.write(content)
    else:
        p.write_text(content, encoding="utf-8")
    return {"ok": True, "path": rel_to_ws(p), "bytes": p.stat().st_size}


def act_edit(d):
    p = safe_path(d.get("path", ""), must_exist=True)
    text = p.read_text(encoding="utf-8", errors="replace")
    old, new = d.get("old", ""), d.get("new", "")
    if not old:
        raise ValueError("'old' text is empty")
    count = text.count(old)
    if count == 0:
        raise ValueError("'old' text was not found in the file. Read the file again and copy the exact text.")
    if count > 1 and not d.get("replace_all"):
        raise ValueError(f"'old' text appears {count} times. Add more surrounding text so it is unique, or set replace_all.")
    text = text.replace(old, new) if d.get("replace_all") else text.replace(old, new, 1)
    p.write_text(text, encoding="utf-8")
    return {"ok": True, "path": rel_to_ws(p), "replacements": count if d.get("replace_all") else 1}


def act_read(d):
    p = safe_path(d.get("path", ""), must_exist=True)
    if p.is_dir():
        raise ValueError("That is a folder. Use list_files.")
    data = p.read_text(encoding="utf-8", errors="replace")
    lines = data.splitlines()
    start = max(1, int(d.get("start_line", 1)))
    end = int(d.get("end_line", 0)) or len(lines)
    chunk = lines[start - 1:end]
    numbered = "\n".join(f"{i + start:5}| {l}" for i, l in enumerate(chunk))
    return {"ok": True, "path": rel_to_ws(p), "total_lines": len(lines),
            "content": trim(numbered, MAX_READ)}


def act_list(d):
    root = safe_path(d.get("path", ""))
    if not root.exists():
        return {"ok": True, "path": rel_to_ws(root), "entries": [], "note": "folder does not exist yet"}
    depth = max(1, min(int(d.get("depth", 3)), 8))
    out = []
    base_depth = len(root.parts)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(x for x in dirnames if x not in SKIP_IN_ZIP)
        level = len(Path(dirpath).parts) - base_depth
        if level >= depth:
            dirnames[:] = []
        for name in sorted(filenames):
            fp = Path(dirpath) / name
            try:
                size = fp.stat().st_size
            except OSError:
                size = 0
            out.append(f"{rel_to_ws(fp)}  ({size} B)")
            if len(out) >= 800:
                return {"ok": True, "path": rel_to_ws(root), "entries": out, "note": "truncated at 800 files"}
    return {"ok": True, "path": rel_to_ws(root), "entries": out}


def act_delete(d):
    p = safe_path(d.get("path", ""), must_exist=True)
    if p == WORKSPACE.resolve():
        raise ValueError("Refusing to delete the whole workspace")
    if p.is_dir():
        shutil.rmtree(p)
    else:
        p.unlink()
    return {"ok": True, "deleted": rel_to_ws(p)}


def list_procs():
    res = []
    with PROCS_LOCK:
        for name, info in PROCS.items():
            code = info["proc"].poll()
            res.append({"name": name, "command": info["cmd"], "cwd": info["cwd"],
                        "running": code is None, "exit_code": code,
                        "uptime_s": round(time.time() - info["started"])})
    return res


def stop_proc(name):
    with PROCS_LOCK:
        info = PROCS.get(name)
    if not info:
        return False
    proc = info["proc"]
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except Exception:
            proc.terminate()
        try:
            proc.wait(5)
        except Exception:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except Exception:
                proc.kill()
    return True


def tail(path, chars=8000):
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - chars))
            return f.read().decode(errors="replace")
    except FileNotFoundError:
        return ""


def act_start(d):
    cmd = d.get("command", "")
    name = (d.get("name") or "server").strip().replace("/", "_")
    if not cmd.strip():
        raise ValueError("command is empty")
    cwd = safe_path(d.get("cwd", ""))
    cwd.mkdir(parents=True, exist_ok=True)
    stop_proc(name)
    logdir = WORKSPACE / "_logs"
    logdir.mkdir(parents=True, exist_ok=True)
    log = logdir / f"{name}.log"
    lf = open(log, "w", encoding="utf-8")
    proc = subprocess.Popen(cmd, shell=True, cwd=str(cwd), stdout=lf, stderr=subprocess.STDOUT,
                            stdin=subprocess.DEVNULL, env=shell_env(d.get("env")), start_new_session=True,
                            executable=SHELL)
    with PROCS_LOCK:
        PROCS[name] = {"proc": proc, "log": log, "cmd": cmd, "cwd": rel_to_ws(cwd), "started": time.time()}
    wait = max(0, min(float(d.get("wait_seconds", 4)), 60))
    time.sleep(wait)
    code = proc.poll()
    return {"ok": code is None or code == 0, "name": name, "running": code is None,
            "exit_code": code, "log_tail": trim(tail(log), 6000),
            "hint": "Process exited already - read log_tail for the error." if code not in (None, 0) else None}


def act_clip(d):
    """Stash the full text of a tool result the model only sees a clipped version of.

    Returns the absolute path so the model can grep/head it with run_command. Files are
    capped at 4 MB, named by time + tool name, and only the newest 60 are kept."""
    text = d.get("text") or ""
    if not isinstance(text, str) or not text:
        return {"ok": False, "error": "Nothing to save."}
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", str(d.get("name") or "tool"))[:40].strip("-") or "tool"
    TOOL_LOGS.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    path = TOOL_LOGS / f"{stamp}-{name}-{uuid.uuid4().hex[:4]}.txt"
    body = redact_text(text)
    if len(body) > 4_000_000:
        body = body[:4_000_000] + "\n...[saved copy truncated at 4 MB]\n"
    path.write_text(body)
    try:
        old = sorted(TOOL_LOGS.glob("*.txt"), key=lambda p: p.stat().st_mtime)
        for p in old[:-60]:
            p.unlink(missing_ok=True)
    except Exception:
        pass
    return {"ok": True, "path": str(path), "chars": len(body)}


def act_crashlog(d):
    """Crash / trace log sent by the phone app itself (Java crash handler, WebView renderer
    death, JS console lines). Localhost only and no token: it is only ever diagnostic text,
    and it has to work even when the app has no chance to ask for one."""
    text = d.get("text") or ""
    if not isinstance(text, str) or not text.strip():
        return {"ok": False, "error": "Nothing to log."}
    logdir = WORKSPACE / "_logs" / "crash"
    logdir.mkdir(parents=True, exist_ok=True)
    path = logdir / "app-log.txt"
    stamp = time.strftime("%Y-%m-%d %H:%M:%S")
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(f"--- {stamp} ---\n{redact_text(text).rstrip()}\n")
    try:
        if path.stat().st_size > 400_000:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines(True)
            path.write_text("".join(lines[-1500:]), encoding="utf-8")
    except Exception:
        pass
    return {"ok": True, "path": str(path)}


def act_logs(d):
    name = d.get("name", "server")
    with PROCS_LOCK:
        info = PROCS.get(name)
    if not info:
        return {"ok": False, "error": f"No process named '{name}'", "running": list_procs()}
    code = info["proc"].poll()
    return {"ok": True, "name": name, "running": code is None, "exit_code": code,
            "log_tail": trim(redact_text(tail(info["log"], int(d.get("chars", 8000)))), 12000)}


def act_stop(d):
    name = d.get("name", "server")
    if name == "*":
        names = [p["name"] for p in list_procs()]
        for n in names:
            stop_proc(n)
        return {"ok": True, "stopped": names}
    return {"ok": stop_proc(name), "stopped": [name]}


def act_procs(_):
    return {"ok": True, "processes": list_procs()}


def act_zip(d):
    src = safe_path(d.get("path", ""), must_exist=True)
    if src == WORKSPACE.resolve():
        raise ValueError("Give a project folder, not the whole workspace")
    include_all = bool(d.get("include_dependencies"))
    zips = WORKSPACE / "_zips"
    zips.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out = zips / f"{src.name}-{stamp}.zip"
    count = 0
    skip = set() if include_all else set(SKIP_IN_ZIP)
    if KEEP_BUILD_DIRS:
        skip -= {"build", "dist"}
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        if src.is_file():
            z.write(src, src.name)
            count = 1
        else:
            for dirpath, dirnames, filenames in os.walk(src):
                dirnames[:] = [x for x in dirnames if x not in skip]
                for fn in filenames:
                    fp = Path(dirpath) / fn
                    if fp.suffix in (".log", ".pyc"):
                        continue
                    z.write(fp, str(Path(src.name) / fp.relative_to(src)))
                    count += 1
    return {"ok": True, "zip": rel_to_ws(out), "files": count, "bytes": out.stat().st_size,
            "download_path": f"/download?path={rel_to_ws(out)}"}


def act_upload(d):
    """Save a file the user attached in the chat (base64) into workspace/_uploads/."""
    import base64
    name = os.path.basename(d.get("name") or "file").replace("..", "_") or "file"
    data = base64.b64decode(d.get("base64") or "")
    if len(data) > 50 * 1024 * 1024:
        raise ValueError("File is larger than 50 MB")
    up = WORKSPACE / "_uploads"
    up.mkdir(parents=True, exist_ok=True)
    target = up / name
    stem, ext = os.path.splitext(name)
    n = 1
    while target.exists():
        target = up / f"{stem}-{n}{ext}"
        n += 1
    target.write_bytes(data)
    out = {"ok": True, "path": rel_to_ws(target), "bytes": len(data)}
    try:
        k = doc_kind(target)
        if k != "other":
            info = build_preview(target)
            out["preview"] = {"url": "/preview/" + preview_key() + "/" + info["slug"] + "/index.html",
                              "kind": k, "label": KIND_LABEL.get(k, "File"), "title": target.name,
                              "pages": info.get("pages", 0), "size": len(data)}
    except Exception:
        pass
    return out


# ------------------------------------------------------------------ self-update
HELPER_FILE = Path(__file__).resolve()
REPO_ROOT = HELPER_FILE.parents[2] if len(HELPER_FILE.parents) > 2 else HELPER_FILE.parent
STATE_FILE = CONFIG_DIR / "update_state.json"


def is_git_install():
    return (REPO_ROOT / ".git").exists() and (REPO_ROOT / "pc" / "extension").exists()


def git(*args, timeout=120):
    r = subprocess.run(["git", "-C", str(REPO_ROOT), *args], capture_output=True, text=True, timeout=timeout)
    return r.returncode, (r.stdout + r.stderr).strip()


def remote_helper_version(repo):
    import urllib.request
    url = f"https://raw.githubusercontent.com/{repo}/main/pc/helper/kashmoni_helper.py"
    with urllib.request.urlopen(url, timeout=30) as resp:
        text = resp.read().decode("utf-8", "replace")
    import re as _re
    m = _re.search(r'^VERSION = "([^"]+)"', text, _re.M)
    return (m.group(1) if m else "?"), text


def act_update_check(d):
    if is_git_install():
        code, out = git("fetch", "--quiet", "origin")
        if code != 0:
            return {"ok": False, "error": "git fetch failed: " + out[-400:]}
        branch = git("rev-parse", "--abbrev-ref", "HEAD")[1] or "main"
        code, log = git("log", "--oneline", f"HEAD..origin/{branch}")
        changes = [l for l in log.splitlines() if l.strip()]
        return {"ok": True, "mode": "git", "repo_root": str(REPO_ROOT), "available": len(changes) > 0,
                "changes": changes[:30], "current": git("rev-parse", "--short", "HEAD")[1], "helper_version": VERSION}
    repo = d.get("repo") or ""
    if not repo:
        return {"ok": False, "error": "Not a git install and no repo given."}
    try:
        rv, _ = remote_helper_version(repo)
    except Exception as e:
        return {"ok": False, "error": f"Could not check GitHub: {e}"}
    return {"ok": True, "mode": "helper-only", "available": rv != VERSION, "changes": [f"helper {VERSION} -> {rv}"] if rv != VERSION else [],
            "current": VERSION, "helper_version": VERSION}


def restart_soon():
    def _go():
        time.sleep(1.0)
        act_stop({"name": "*"})
        os.execv(sys.executable, [sys.executable, str(HELPER_FILE)] + sys.argv[1:])
    threading.Thread(target=_go, daemon=True).start()


def act_update_apply(d):
    if is_git_install():
        before = git("rev-parse", "HEAD")[1]
        code, out = git("pull", "--ff-only", timeout=300)
        if code != 0:
            return {"ok": False, "error": "git pull failed (local changes?):\n" + out[-800:]}
        STATE_FILE.write_text(json.dumps({"previous": before, "time": time.time()}))
        after = git("rev-parse", "--short", "HEAD")[1]
        restart_soon()
        return {"ok": True, "mode": "git", "updated_to": after, "output": out[-800:],
                "note": "Helper restarts in a second. The extension should reload itself."}
    repo = d.get("repo") or ""
    try:
        rv, text = remote_helper_version(repo)
    except Exception as e:
        return {"ok": False, "error": f"Download failed: {e}"}
    backup = HELPER_FILE.with_suffix(".py.bak")
    shutil.copy2(HELPER_FILE, backup)
    HELPER_FILE.write_text(text)
    restart_soon()
    return {"ok": True, "mode": "helper-only", "updated_to": rv, "note": "Helper updated and restarting."}


def act_update_rollback(d):
    if is_git_install():
        prev = (json.loads(STATE_FILE.read_text()).get("previous") if STATE_FILE.exists() else None) or "HEAD~1"
        code, out = git("reset", "--hard", prev)
        if code != 0:
            return {"ok": False, "error": out[-600:]}
        restart_soon()
        return {"ok": True, "rolled_back_to": git("rev-parse", "--short", "HEAD")[1],
                "note": "Rolled back. Note: the next 'update' will bring the new version again unless it is fixed on GitHub."}
    backup = HELPER_FILE.with_suffix(".py.bak")
    if not backup.exists():
        return {"ok": False, "error": "No backup to roll back to."}
    shutil.copy2(backup, HELPER_FILE)
    restart_soon()
    return {"ok": True, "rolled_back_to": "previous helper"}


# ------------------------------------------------------------------ read-aloud (Edge neural voices)
def _synth_edge(text, voice):
    """Return MP3 bytes from Microsoft Edge's neural TTS service."""
    import asyncio

    import edge_tts

    async def run():
        comm = edge_tts.Communicate(text, voice)
        buf = bytearray()
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                buf += chunk["data"]
        return bytes(buf)

    return asyncio.run(run())


def _tidy_tts_cache(keep=400):
    try:
        files = sorted(TTS_CACHE.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
        for old in files[:-keep]:
            old.unlink()
    except Exception:
        pass


def act_voices(d):
    return {"ok": True, "default": TTS_DEFAULT_VOICE, "voices": TTS_VOICES}


def act_tts(d):
    """Synthesise speech with Edge voices. Returns base64 MP3 (cached on disk)."""
    text = str(d.get("text") or "").strip()
    voice = str(d.get("voice") or TTS_DEFAULT_VOICE).strip()
    if not text:
        return {"ok": False, "error": "no text to read"}
    if voice not in TTS_VOICES:
        voice = TTS_DEFAULT_VOICE
    text = text[:TTS_MAX_CHARS]
    try:
        import edge_tts  # noqa: F401
    except Exception:
        return {"ok": False,
                "error": "edge-tts is not installed here. On the helper machine run:  pip install edge-tts"}
    TTS_CACHE.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1((voice + "\n" + text).encode("utf-8")).hexdigest()
    cache = TTS_CACHE / f"{key}.mp3"
    was_cached = cache.exists()
    if not was_cached:
        try:
            audio = _synth_edge(text, voice)
        except Exception as e:
            return {"ok": False, "error": f"Edge voice service failed: {e}"}
        if not audio:
            return {"ok": False, "error": "Edge voice service returned no audio"}
        try:
            cache.write_bytes(audio)
            _tidy_tts_cache()
        except Exception:
            pass
    try:
        raw = cache.read_bytes()
    except Exception as e:
        return {"ok": False, "error": f"could not read cached audio: {e}"}
    return {"ok": True, "voice": voice, "mime": "audio/mpeg", "cached": was_cached,
            "audio": base64.b64encode(raw).decode("ascii")}


# ------------------------------------------------------------------ voice typing (free, offline)
_WHISPER = {}
_WHISPER_LOCK = threading.Lock()


def act_stt(d):
    """Speech to text with faster-whisper (runs on this computer, free, works offline)."""
    import base64
    import tempfile
    audio = base64.b64decode(d.get("audio") or "")
    if len(audio) < 500:
        return {"ok": False, "error": "no audio received"}
    size = str(d.get("model") or "base")
    if size not in ("tiny", "base", "small", "tiny.en", "base.en", "small.en"):
        size = "base"
    try:
        from faster_whisper import WhisperModel
    except Exception:
        return {"ok": False, "error": "Free voice typing needs faster-whisper. On this computer run:  pip install faster-whisper"}
    mime = str(d.get("mime") or "audio/webm")
    suffix = ".ogg" if "ogg" in mime else ".wav" if "wav" in mime else ".mp4" if "mp4" in mime else ".webm"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
        f.write(audio)
        path = f.name
    try:
        with _WHISPER_LOCK:
            if size not in _WHISPER:   # first use downloads the model (base is about 150 MB)
                _WHISPER[size] = WhisperModel(size, device="cpu", compute_type="int8")
            model = _WHISPER[size]
            segments, info = model.transcribe(path, beam_size=1, vad_filter=True, language=d.get("language") or None)
            text = " ".join(seg.text.strip() for seg in segments).strip()
        return {"ok": True, "text": text, "language": getattr(info, "language", "")}
    except Exception as e:
        return {"ok": False, "error": f"voice typing failed: {e}"}
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


# ------------------------------------------------------------------ phone (Termux:API)
PHONE_HELP = ("Phone features need the Termux:API app (from F-Droid, same place as Termux) and, in Termux: "
              "pkg install termux-api. For notifications also allow 'Notification access' for Termux:API "
              "in Android Settings.")


def _tapi(args, stdin=None, timeout=20):
    if not shutil.which(args[0]):
        raise ValueError(PHONE_HELP)
    r = subprocess.run(args, input=stdin, capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0 and not r.stdout:
        raise ValueError((r.stderr or "failed").strip()[:500] + " | " + PHONE_HELP)
    return r.stdout


def act_phone(d):
    op = d.get("op", "")
    if op == "notifications":
        items = json.loads(_tapi(["termux-notification-list"]) or "[]")
        keep = []
        for n in items[-int(d.get("limit", 30)):]:
            keep.append({k: n.get(k) for k in ("packageName", "title", "content", "when") if n.get(k)})
        return {"ok": True, "notifications": keep, "count": len(items)}
    if op == "clipboard_get":
        return {"ok": True, "text": redact_text(_tapi(["termux-clipboard-get"]))[:20000]}
    if op == "clipboard_set":
        _tapi(["termux-clipboard-set"], stdin=str(d.get("text", "")))
        return {"ok": True}
    if op == "notify":
        args = ["termux-notification", "--title", str(d.get("title") or "Kash Moni"), "--content", str(d.get("text", ""))]
        if d.get("id"):
            args += ["--id", str(d["id"])]
        _tapi(args)
        return {"ok": True}
    if op == "battery":
        return {"ok": True, "battery": json.loads(_tapi(["termux-battery-status"]) or "{}")}
    if op == "toast":
        _tapi(["termux-toast", str(d.get("text", ""))])
        return {"ok": True}
    raise ValueError("op must be one of: notifications, clipboard_get, clipboard_set, notify, battery, toast")


ACTIONS = {
    "phone": act_phone,
    "info": act_info, "run": act_run, "write": act_write, "edit": act_edit, "read": act_read,
    "list": act_list, "delete": act_delete, "start": act_start, "logs": act_logs,
    "clip": act_clip,
    "stop": act_stop, "procs": act_procs, "zip": act_zip, "upload": act_upload,
    "tts": act_tts, "voices": act_voices, "preview": act_preview,
    "stt": act_stt, "update_check": act_update_check, "update_apply": act_update_apply, "update_rollback": act_update_rollback,
}


# ------------------------------------------------------------------ http
class Handler(BaseHTTPRequestHandler):
    server_version = "KashMoniHelper/" + VERSION

    def log_message(self, fmt, *args):
        sys.stderr.write("[helper] " + (fmt % args) + "\n")

    def _cors(self):
        origin = self.headers.get("Origin", "")
        if origin.startswith(("chrome-extension://", "moz-extension://", "http://localhost", "http://127.0.0.1")):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-KashMoni-Token")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _authed(self, qs=None):
        tok = self.headers.get("X-KashMoni-Token") or ((qs or {}).get("token") or [""])[0]
        return secrets.compare_digest(tok, TOKEN)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def _serve_preview(self, path):
        """Serve /preview/<key>/<slug>/... (no token: a browser tab cannot send one)."""
        parts = [x for x in path.split("/") if x]
        if len(parts) < 3 or parts[0] != "preview" or not re.fullmatch(r"[0-9a-f]{16}", parts[2] or ""):
            return self._send(404, {"ok": False, "error": "not found"})
        if parts[1] != preview_key():
            return self._send(404, {"ok": False, "error": "bad preview key"})
        rest = parts[3:]
        base = (PREVIEW_DIR / parts[2]).resolve()
        try:
            if base.parent != PREVIEW_DIR.resolve() or not base.is_dir():
                return self._send(404, {"ok": False, "error": "preview not found"})
        except Exception:
            return self._send(404, {"ok": False, "error": "preview not found"})
        attach = False
        if rest == ["__download"]:
            try:
                target = Path(json.loads((base / "meta.json").read_text())["path"])
            except Exception:
                return self._send(404, {"ok": False, "error": "the original file is gone"})
            attach = True
        elif not rest:
            target = base / "index.html"
        else:
            target = base / "/".join(rest)
        try:
            target = target.resolve()
        except Exception:
            return self._send(404, {"ok": False, "error": "not found"})
        if not attach and target != base and base not in target.parents:
            return self._send(404, {"ok": False, "error": "not found"})
        if not target.is_file():
            return self._send(404, {"ok": False, "error": "not found"})
        try:
            data = target.read_bytes()
        except Exception as e:
            return self._send(404, {"ok": False, "error": str(e)})
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or target.suffix.lower() in (".html", ".json", ".js", ".css"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        if attach:
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % target.name.replace('"', ""))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path == "/ping":
            return self._send(200, {"ok": True, "app": "kashmoni-helper", "version": VERSION})
        if u.path.startswith("/preview/"):
            return self._serve_preview(u.path)
        if not self._authed(qs):
            return self._send(401, {"ok": False, "error": "Wrong or missing token"})
        if u.path == "/download":
            try:
                p = safe_path((qs.get("path") or [""])[0], must_exist=True)
                data = p.read_bytes()
            except Exception as e:
                return self._send(404, {"ok": False, "error": str(e)})
            self.send_response(200)
            self.send_header("Content-Type", "application/zip" if p.suffix == ".zip" else "application/octet-stream")
            self.send_header("Content-Disposition", f'attachment; filename="{p.name}"')
            self.send_header("Content-Length", str(len(data)))
            self._cors()
            self.end_headers()
            self.wfile.write(data)
            return
        return self._send(404, {"ok": False, "error": "unknown path"})

    def do_POST(self):
        u = urlparse(self.path)
        action = u.path.strip("/")
        # The phone app's own crash / trace log: localhost only, diagnostic text, needs no token
        # (it must work while the app is dying, before any settings are read).
        if action == "crashlog":
            try:
                length = min(int(self.headers.get("Content-Length") or 0), 400000)
                data = json.loads(self.rfile.read(length) or b"{}") if length else {}
                return self._send(200, act_crashlog(data))
            except Exception as e:
                return self._send(200, {"ok": False, "error": f"{type(e).__name__}: {e}"})
        if not self._authed():
            return self._send(401, {"ok": False, "error": "Wrong or missing token"})
        fn = ACTIONS.get(action)
        if not fn:
            return self._send(404, {"ok": False, "error": f"unknown action '{action}'"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(length) or b"{}") if length else {}
            return self._send(200, fn(data))
        except Exception as e:
            return self._send(200, {"ok": False, "error": f"{type(e).__name__}: {e}"})


def main():
    global WORKSPACE, TOKEN
    ap = argparse.ArgumentParser(description="Kash Moni AI workspace helper")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--workspace", default=None)
    ap.add_argument("--show-token", action="store_true", help="print the token and exit")
    ap.add_argument("--new-token", action="store_true", help="make a new token")
    a = ap.parse_args()

    cfg = load_config()
    if a.new_token:
        cfg["token"] = secrets.token_urlsafe(24)
    if a.workspace:
        cfg["workspace"] = str(Path(a.workspace).expanduser())
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2))
    TOKEN = cfg["token"]
    clean_trash()
    WORKSPACE = Path(cfg.get("workspace") or DEFAULT_WORKSPACE).expanduser()
    WORKSPACE.mkdir(parents=True, exist_ok=True)

    if a.show_token:
        print(TOKEN)
        return

    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    print("=" * 60)
    print(f" Kash Moni AI helper {VERSION}")
    print(f" Address  : http://{a.host}:{a.port}")
    print(f" Workspace: {WORKSPACE}")
    print(f" Token    : {TOKEN}")
    print(" Paste the address and token into Kash Moni AI > Settings.")
    print(" Press Ctrl+C to stop.")
    print("=" * 60)
    if a.host not in ("127.0.0.1", "localhost"):
        print(" WARNING: listening on the network. Anyone with the token can run commands.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        act_stop({"name": "*"})
        print("\nHelper stopped.")


if __name__ == "__main__":
    main()
