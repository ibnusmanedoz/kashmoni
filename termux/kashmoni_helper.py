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
import os
import secrets
import shutil
import signal
import base64
import hashlib
import subprocess
import sys
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

VERSION = "1.4.3"
CONFIG_DIR = Path.home() / ".kashmoni"
CONFIG_FILE = CONFIG_DIR / "config.json"
TTS_CACHE = CONFIG_DIR / "tts-cache"        # cached MP3s for read-aloud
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
MAX_OUTPUT = 20000          # characters of command output sent back to the AI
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
        try:
            os.chmod(CONFIG_FILE, 0o600)
        except Exception:
            pass
    return cfg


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
    if isinstance(extra, dict):
        for k, v in extra.items():
            if isinstance(k, str) and k.replace("_", "").isalnum() and v is not None:
                env[k] = str(v)
    env.setdefault("CI", "1")              # makes npm/create-* tools less interactive
    env.setdefault("npm_config_yes", "true")
    env["PYTHONUNBUFFERED"] = "1"
    env.setdefault("BROWSER", "none")      # stop dev servers from opening browsers
    return env


# ------------------------------------------------------------------ actions
def act_info(_):
    return {
        "ok": True, "version": VERSION, "workspace": str(WORKSPACE),
        "platform": sys.platform, "python": sys.version.split()[0],
        "termux": "com.termux" in os.environ.get("PREFIX", ""),
        "tools": {t: bool(shutil.which(t)) for t in
                  ["node", "npm", "npx", "python3", "pip", "git", "zip", "php", "java"]},
        "running": list_procs(),
        "git_install": is_git_install(), "repo_root": str(REPO_ROOT) if is_git_install() else None,
    }


def act_run(d):
    cmd = d.get("command", "")
    if not cmd.strip():
        raise ValueError("command is empty")
    cwd = safe_path(d.get("cwd", ""))
    cwd.mkdir(parents=True, exist_ok=True)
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
        "stdout": trim(out), "stderr": trim(err),
        "hint": ("Command timed out. For servers or watchers use start_process instead."
                 if timed_out else None),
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


def act_logs(d):
    name = d.get("name", "server")
    with PROCS_LOCK:
        info = PROCS.get(name)
    if not info:
        return {"ok": False, "error": f"No process named '{name}'", "running": list_procs()}
    code = info["proc"].poll()
    return {"ok": True, "name": name, "running": code is None, "exit_code": code,
            "log_tail": trim(tail(info["log"], int(d.get("chars", 8000))), 12000)}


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
    return {"ok": True, "path": rel_to_ws(target), "bytes": len(data)}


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


ACTIONS = {
    "info": act_info, "run": act_run, "write": act_write, "edit": act_edit, "read": act_read,
    "list": act_list, "delete": act_delete, "start": act_start, "logs": act_logs,
    "stop": act_stop, "procs": act_procs, "zip": act_zip, "upload": act_upload,
    "tts": act_tts, "voices": act_voices,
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

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path == "/ping":
            return self._send(200, {"ok": True, "app": "kashmoni-helper", "version": VERSION})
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
        if not self._authed():
            return self._send(401, {"ok": False, "error": "Wrong or missing token"})
        action = u.path.strip("/")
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
