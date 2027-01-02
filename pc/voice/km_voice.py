#!/usr/bin/env python3
"""Kash Moni voice service - local ears and mouth for the PC assistant.

The service owns the microphone and the speaker.  It waits for the wake word
(openWakeWord, "hey jarvis" out of the box), records the request with simple
energy end-pointing, transcribes it locally with faster-whisper and POSTs the
text to the agent daemon (pc/daemon, 127.0.0.1:8791).  Speech output is a free
Microsoft Edge neural voice (edge-tts, no key, streamed mp3 -> ffmpeg -> paplay) with
the local Piper voice as the offline fallback.  Saying the wake word while it talks
cuts the answer off (barge-in), and an enrolled voiceprint keeps other voices out.

HTTP (127.0.0.1:<port>, header X-KM-Token or ?token=):
  GET  /status                     state + config summary
  POST /say      {text, wait}      speak text (wait=1 blocks until played)
  POST /listen   {max_s, ...}      record one utterance and transcribe it
  POST /approve  {question, code}  the ONLY approval: held push-to-talk key + "approve <code>"
  POST /confirm  (retired, always 410: spoken yes/no is not accepted)
  POST /wake                       trigger a turn without the wake word (hotkey)
  POST /stop                       cut the answer off (barge-in / mute)
  GET  /events?since=N             recent events (wake, transcript, ...)

Config: ~/.kashmoni/voice/config.json (created on first run).
"""
import ctypes
import json
import math
import os
import re
import secrets
import select
import subprocess
import sys
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib import error as urlerror
from urllib import request as urlrequest

import numpy as np

SR = 16000
EDGE_SR = 24000      # what edge-tts / ffmpeg give us
FRAME = 1280  # 80 ms at 16 kHz - the openWakeWord frame size
STATE = Path.home() / ".kashmoni" / "voice"
CONFIG_PATH = STATE / "config.json"
TOKEN_PATH = STATE / "token"
DAEMON_TOKEN = Path.home() / ".kashmoni" / "agent" / "token"
VOICE_ROOT = Path.home() / ".local/share/kashmoni-voice"

DEFAULTS = {
    "port": 8790,
    "wake_models": ["hey_jarvis_v0.1"],
    "wake_threshold": 0.4,
    "wake_phrases": ["hey kash", "kash moni"],   # spoken wake phrases, matched by sound not spelling
    "wake_hotwords": True,                        # bias the wake transcribe towards the phrases ("Hey Kash" not "Hey gosh")
    "wake_min_logprob": -1.1,                     # a matching phrase this unsure is ignored (stops hotword false wakes)
    "wake_whisper_model": "",                    # "" = reuse the main whisper model (better on accents)
    "wake_window_s": 2.6,
    "wake_loud_rms": 200,
    "hum_remove": True,                           # notch out mains hum (100 Hz + 200 Hz) and rumble
    "hum_hz": 100.0,
    "wake_hi_min": 200,                          # quietest 900-3400 Hz rms that can be a wake phrase
    "wake_cooldown": 2.5,                        # min seconds between wake whisper runs (window is 2.6 s)
    "wake_verify": True,                          # oww wake must also be heard as a name ("jarvis"/"kash") by whisper
    "wake_verify_above": 0.92,                    # ... unless oww is this sure of itself
    "wake_snr": 2.5,                             # window peak must beat ambient noise by this factor                        # a window counts as speech when enough frames exceed it
    "awake_seconds": 8,          # after the hotkey, no wake word needed for a moment
    "followup": True,            # after an answer keep listening: just carry on talking, no "hey jarvis" again
    "followup_s": 12,            # how long to wait for the next sentence before it goes back to sleep
    "followup_max": 8,           # most follow-up turns in a row without the wake word
    "followup_min_level": 0.010,  # follow-up speech quieter than this is treated as silence/noise
    "followup_guard_s": 1.5,     # only this long after the answer can a short blip be our own echo tail
    "followup_guard_max_s": 0.7,     # ... and only blips this short: a real reply ("yes", 1 s) is never dropped
    "followup_guard_voiced_s": 0.25,  # ... that hold less than this much voiced audio (clicks, chime echo)
    "followup_noise_voiced_s": 0.15,  # ANY capture with less voiced audio than this is noise, not a reply
    "followup_chime": True,       # short chime when the mic goes live again after an answer ("your turn")
    "followup_chime_gap_s": 0.2,  # mic audio dropped after the chime so it is not heard as speech
    # voice mode = an open conversation, like chatting with the assistant in the side panel: it keeps the
    # thread, suggests what could come next, and only goes away when Kash says "I am done"
    "session": True,
    "session_wait_s": 20,        # quiet seconds after an answer before it nudges Kash for the next sentence
    "session_nudges": 3,         # most nudges in one session (1st asks the agent for a suggested next step)
    "session_idle_s": 300,       # a session with no words at all for this long closes itself
    "session_max_turns": 0,      # safety cap on turns in one session (0 = no cap)
    "session_close_say": "Alright boss. I am done for now. Just call me when you need me.",
    "session_nudge_say": "Are you still there, boss? Anything else you would like me to do?",
    "session_close": ["i am done", "i'm done", "im done", "i am finished", "i'm finished",
                      "that's all", "thats all", "that is all", "that's everything", "that is everything",
                      "nothing else", "we are done", "we're done", "goodbye", "good bye", "bye", "bye bye",
                      "end session", "stop the session"],
    "deny_say": "You are an intruder.",   # spoken right after the deny beep when a wrong voice gives an order
    "tail_guard_window_s": 1.5,  # after the wake word too: a short blip later than this is real speech ("stop", "yes")
    "whisper_model": "base.en",
    "whisper_dir": str(VOICE_ROOT / "models"),
    "voice_model": str(VOICE_ROOT / "voices" / "en_GB-alan-medium.onnx"),
    "vad_min_rms": 240,          # a quiet talker peaks around 500-600 rms: 520 meant only his loudest
                                 # frames counted, so his reply was thrown away as a blip (2027-01-02)
    "vad_factor": 2.0,
    "silence_s": 0.8,
    "max_s": 15,
    "wait_start_s": 5.0,
    "daemon_url": "http://127.0.0.1:8791/turn",
    "mic": "",
    "say_clip_ms": 250,
    "tts_engine": "edge",              # "edge" = free Microsoft neural female voice, "piper" = local
    "edge_voice": "en-GB-HollieNeural",
    "edge_rate": "+8%",
    "edge_pitch": "+0Hz",
    "edge_fallback_piper": True,       # no internet? fall back to the local Piper voice
    "barge_in": True,                  # wake word while it is talking cuts the answer off
    "barge_in_score": 0.8,             # wake score sure enough to interrupt mid-sentence
    "barge_in_min_ms": 700,            # ignore a hit in the first moments of an answer
    "voiceprint_enforce": True,        # only answer the enrolled voice (km_enroll.py --off disables it for turns; approvals always check)
    "voiceprint_path": str(STATE / "voiceprint.npz"),
    "voiceprint_model": str(VOICE_ROOT / "models" / "campplus_sv_en.onnx"),
    "voiceprint_threshold": 0.55,      # cosine similarity needed to count as the enrolled voice
    "approve_min_score": 0.65,         # voiceprint score required for an approval (never below the above)
    "approve_wait_key_s": 25,          # how long /approve waits for the push-to-talk key to go down
    "approve_max_s": 8,                # longest approval utterance
    "ptt_binding": "<Super>k",         # must match the desktop hotkey that runs km-talk
}



def _now():
    return time.strftime("%H:%M:%S")


def log(*a):
    print(_now(), *a, flush=True)


def load_config():
    STATE.mkdir(parents=True, exist_ok=True)
    cfg = dict(DEFAULTS)
    if CONFIG_PATH.exists():
        try:
            cfg.update(json.loads(CONFIG_PATH.read_text()))
        except Exception as e:
            log("bad config, using defaults:", e)
    else:
        CONFIG_PATH.write_text(json.dumps(cfg, indent=2) + "\n")
        os.chmod(CONFIG_PATH, 0o600)
    if not TOKEN_PATH.exists():
        TOKEN_PATH.write_text(secrets.token_hex(24) + "\n")
        os.chmod(TOKEN_PATH, 0o600)
    return cfg


def speakable(text):
    """Strip things a voice should not read out loud (markdown, code, urls)."""
    t = str(text or "")
    t = re.sub(r"```.*?```", " ", t, flags=re.S)
    t = re.sub(r"`([^`]*)`", r"\1", t)
    t = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", t)
    t = re.sub(r"https?://\S+", " ", t)
    t = re.sub(r"[*_#>|]+", " ", t)
    t = re.sub(r"^\s*[-•]\s*", "", t, flags=re.M)
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\n+", ". ", t)
    t = re.sub(r"\.\s*\.", ".", t)
    t = t.strip(" .")
    return t[:6000]


def chime(sr=22050):
    """Two short notes as raw s16le bytes: the 'I am listening' cue."""
    out = b""
    for freq, ms in ((740, 90), (1110, 110)):
        n = int(sr * ms / 1000)
        t = np.arange(n) / sr
        tone = 0.22 * np.sin(2 * np.pi * freq * t)
        fade = np.minimum(1.0, np.minimum(t, t[::-1]) * sr / 220)
        out += (tone * fade * 32767).astype(np.int16).tobytes()
    return out


def deny_beep(sr=22050):
    """One simple flat 'no' buzz (raw s16le bytes): two quick low notes, nothing musical.
    Played once when a wrong voice tries to give orders, right before "You are an intruder." """
    out = b""
    for freq, ms in ((310.0, 120), (215.0, 150)):
        n = int(sr * ms / 1000)
        t = np.arange(n) / sr
        w = np.sin(2 * np.pi * freq * t)
        tone = 0.5 * w + 0.4 * np.sin(3 * np.pi * freq * t)   # low, flat and a bit buzzy
        fade = np.minimum(1.0, np.minimum(t, t[::-1]) * sr / 120)
        out += (tone * fade * 0.25 * 32767).astype(np.int16).tobytes()
        out += np.zeros(int(sr * 0.03), dtype=np.int16).tobytes()
    return out


# --------------------------------------------------------------------- events
class Events:
    def __init__(self, keep=200):
        self.items = deque(maxlen=keep)
        self.n = 0
        self.lock = threading.Lock()

    def push(self, kind, **kw):
        with self.lock:
            self.n += 1
            kw.update(n=self.n, t=_now(), type=kind)
            self.items.append(kw)
            return self.n

    def since(self, n):
        with self.lock:
            return [e for e in self.items if e["n"] > n]


# -------------------------------------------------------------------- speaker
class Speaker:
    """Serialised Piper synthesis + paplay playback."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.proc = None      # the paplay of the answer being spoken
        self.enc = None       # ffmpeg decoding the edge-tts mp3
        self.spoke_at = 0.0   # when the current answer started
        self.voice = None
        self.rate = 22050
        self.q = []
        self.cv = threading.Condition()
        self.speaking = False
        self.quiet_until = 0.0
        self.load_error = None
        threading.Thread(target=self._loader, daemon=True).start()
        threading.Thread(target=self._worker, daemon=True).start()

    def _loader(self):
        try:
            from piper_tts import PiperVoice
            self.voice = PiperVoice.load(self.cfg["voice_model"])
            self.rate = self.voice.config.sample_rate
            log("piper voice ready:", Path(self.cfg["voice_model"]).name, self.rate, "Hz")
        except Exception as e:  # noqa: BLE001
            self.load_error = str(e)
            log("piper load failed:", e)

    def say(self, text, wait=False, chime_first=False):
        job = {"text": text, "done": threading.Event(), "secs": 0.0, "error": None, "chime": chime_first}
        with self.cv:
            self.q.append(job)
            self.cv.notify()
        if wait:
            job["done"].wait(180)
            return job
        return job

    def ding(self, wait=True):
        job = {"text": "", "done": threading.Event(), "secs": 0.0, "error": None, "chime": True}
        with self.cv:
            self.q.append(job)
            self.cv.notify()
        if wait:
            job["done"].wait(5)
        return job

    def deny(self, text=None):
        """Wrong voice refused: a simple deny beep, then the words "You are an intruder." (non-blocking)."""
        say = text if text is not None else str(self.cfg.get("deny_say") or "You are an intruder.")
        job = {"text": say, "done": threading.Event(), "secs": 0.0, "error": None,
               "chime": False, "deny": 1}
        log(f"deny: wrong voice refused (deny beep, then say {say!r})")
        with self.cv:
            self.q.append(job)
            self.cv.notify()
        return job

    def _play_raw(self, data, rate):
        p = self._player(rate)
        try:
            p.stdin.write(data)
            p.stdin.close()
        except (BrokenPipeError, OSError):
            pass
        p.wait()

    def _player(self, rate):
        return subprocess.Popen(
            ["paplay", "--raw", "--format=s16le", f"--rate={rate}", "--channels=1",
             "--client-name=kashmoni-voice"],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def stop(self):
        """Cut the answer off right now (barge-in) and drop anything still queued."""
        with self.cv:
            for j in self.q:
                j["error"] = "interrupted"
                j["done"].set()
            self.q.clear()
        self.kill_proc()

    def kill_proc(self):
        for p in (self.proc, self.enc):
            try:
                if p is not None and p.poll() is None:
                    p.kill()
            except Exception:  # noqa: BLE001
                pass

    def _say_piper(self, clean):
        if self.voice is None:
            deadline = time.time() + 20
            while self.voice is None and time.time() < deadline and not self.load_error:
                time.sleep(0.1)
        if self.voice is None:
            raise RuntimeError(self.load_error or "piper voice not loaded")
        p = self._player(self.rate)
        self.proc = p
        try:
            for chunk in self.voice.synthesize(clean):
                p.stdin.write(chunk.audio_int16_bytes)
        except (BrokenPipeError, OSError):
            pass
        finally:
            try:
                p.stdin.close()
            except Exception:  # noqa: BLE001
                pass
        p.wait()

    def _say_edge(self, clean):
        """Free Microsoft Edge neural voice (no key): stream mp3 -> ffmpeg -> paplay, so the
        first words come out after the first chunk instead of after the whole clip."""
        import asyncio
        import edge_tts
        comm = edge_tts.Communicate(
            clean, str(self.cfg.get("edge_voice") or "en-GB-HollieNeural"),
            rate=str(self.cfg.get("edge_rate") or "+0%"),
            pitch=str(self.cfg.get("edge_pitch") or "+0Hz"))
        enc = subprocess.Popen(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le",
             "-ac", "1", "-ar", str(EDGE_SR), "pipe:1"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.enc = enc
        player = subprocess.Popen(
            ["paplay", "--raw", "--format=s16le", f"--rate={EDGE_SR}", "--channels=1",
             "--client-name=kashmoni-voice"],
            stdin=enc.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.proc = player
        try:
            enc.stdout.close()      # paplay owns the read end now
        except Exception:  # noqa: BLE001
            pass

        async def feed():
            async for ch in comm.stream():
                if ch.get("type") == "audio" and ch.get("data"):
                    enc.stdin.write(ch["data"])

        try:
            asyncio.run(feed())
        except (BrokenPipeError, OSError):
            pass
        finally:
            try:
                enc.stdin.close()
            except Exception:  # noqa: BLE001
                pass
        enc.wait()
        player.wait()

    def _worker(self):
        while True:
            with self.cv:
                while not self.q:
                    self.cv.wait()
                job = self.q.pop(0)
            self.speaking = True
            self.spoke_at = time.time()
            t0 = time.time()
            try:
                if job["chime"]:
                    self._play_raw(chime(), 22050)
                for _ in range(int(job.get("deny") or 0)):
                    self._play_raw(deny_beep(), 22050)
                if job["text"]:
                    clean = speakable(job["text"])
                    if clean:
                        self.spoke_at = time.time()
                        eng = str(self.cfg.get("tts_engine") or "piper").lower()
                        done = False
                        if eng == "edge":
                            try:
                                self._say_edge(clean)
                                done = True
                            except Exception as e:  # noqa: BLE001
                                log("edge tts failed:", e)
                                self.kill_proc()
                                if not self.cfg.get("edge_fallback_piper", True):
                                    raise
                                log("falling back to the local piper voice")
                        if not done:
                            self._say_piper(clean)
                job["secs"] = time.time() - t0
            except Exception as e:  # noqa: BLE001
                job["error"] = str(e)
                log("say failed:", e)
            finally:
                self.proc = None
                self.enc = None
                self.speaking = False
                # keep the mic muted a little after playback (room echo tails)
                self.quiet_until = time.time() + float(self.cfg.get("say_clip_ms", 250)) / 1000.0
                job["done"].set()


class VoicePrint:
    """Speaker check: a 30 MB sherpa-onnx embedding model (CAM++), enrolled by km_enroll.py.
    Nobody's voice but the enrolled one should be allowed to give orders."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.ex = None
        self.centroid = None
        self.error = None
        try:
            path = Path(str(cfg.get("voiceprint_path")))
            model = Path(str(cfg.get("voiceprint_model")))
            if not path.exists():
                log("voiceprint: not enrolled yet (", path.name, ")")
                return
            if not model.exists():
                self.error = f"voiceprint model missing: {model}"
                log(self.error)
                return
            d = np.load(path)
            c = np.asarray(d["centroid"], dtype=np.float32)
            self.centroid = c / (float(np.linalg.norm(c)) + 1e-9)
            import sherpa_onnx
            self.ex = sherpa_onnx.SpeakerEmbeddingExtractor(
                sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                    model=str(model), num_threads=1, debug=False, provider="cpu"))
            log("voiceprint ready, dim", len(self.centroid))
        except Exception as e:  # noqa: BLE001
            self.error = str(e)
            log("voiceprint load failed:", e)

    @property
    def ready(self):
        return self.ex is not None and self.centroid is not None

    def score(self, audio):
        """Cosine similarity of a clip (int16, SR) with the enrolled voice, or None."""
        if not self.ready or audio is None or len(audio) < SR // 2:
            return None
        try:
            st = self.ex.create_stream()
            st.accept_waveform(SR, audio.astype(np.float32) / 32768.0)
            st.input_finished()
            e = np.asarray(self.ex.compute(st), dtype=np.float32)
            return float(e @ self.centroid / (float(np.linalg.norm(e)) + 1e-9))
        except Exception as e:  # noqa: BLE001
            log("voiceprint score failed:", e)
            return None


class PttKey:
    """Is the push-to-talk key held down right now?

    Reads the X11 keyboard map with XQueryKeymap (libX11 through ctypes).  down() returns
    True (held), False (up) or None when it cannot tell at all (no libX11 / no X display,
    e.g. a Wayland session).  Approval code treats None as "not verified" and refuses.
    """

    MODS = {
        "super": ("Super_L", "Super_R"), "mod4": ("Super_L", "Super_R"),
        "ctrl": ("Control_L", "Control_R"), "control": ("Control_L", "Control_R"),
        "alt": ("Alt_L", "Alt_R"), "shift": ("Shift_L", "Shift_R"),
    }

    def __init__(self, binding):
        self.ok = False
        self.error = None
        self.x11 = None
        self.dpy = None
        self.key = 0
        self.mods = []
        try:
            mods = [m.lower() for m in re.findall(r"<([^>]+)>", binding or "")]
            key = re.sub(r"<[^>]+>", "", binding or "").strip().lower()
            if not key:
                raise ValueError(f"no key in binding {binding!r}")
            x11 = ctypes.CDLL("libX11.so.6")
            x11.XOpenDisplay.restype = ctypes.c_void_p
            x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
            x11.XStringToKeysym.restype = ctypes.c_ulong
            x11.XStringToKeysym.argtypes = [ctypes.c_char_p]
            x11.XKeysymToKeycode.restype = ctypes.c_uint
            x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
            x11.XQueryKeymap.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ubyte)]
            # the service has no terminal of its own: fall back to the usual X11 display
            disp = (os.environ.get("DISPLAY") or ":0").encode()
            dpy = x11.XOpenDisplay(disp)
            if not dpy:
                raise RuntimeError("cannot open the X display")

            def kc(name):
                return int(x11.XKeysymToKeycode(dpy, x11.XStringToKeysym(name.encode())))

            self.key = kc(key)
            if not self.key:
                raise ValueError(f"unknown key {key!r}")
            for m in mods:
                if m not in self.MODS:
                    raise ValueError(f"unknown modifier {m!r}")
                self.mods.extend(c for c in (kc(n) for n in self.MODS[m]) if c)
            self.x11, self.dpy, self.ok = x11, dpy, True
            log(f"push-to-talk key: {binding} (keycode {self.key}, mods {self.mods})")
        except Exception as e:  # noqa: BLE001
            self.error = str(e)
            log("push-to-talk key check unavailable:", e)

    def down(self):
        """True = held down, False = up, None = cannot tell."""
        if not self.ok:
            return None
        try:
            buf = (ctypes.c_ubyte * 32)()
            self.x11.XQueryKeymap(self.dpy, buf)
            b = bytes(buf)
            held = bool(b[self.key >> 3] & (1 << (self.key & 7)))
            if not held:
                return False
            if not self.mods:
                return True
            return any(bool(b[c >> 3] & (1 << (c & 7))) for c in self.mods)
        except Exception as e:  # noqa: BLE001
            log("push-to-talk poll failed:", e)
            return None


# ------------------------------------------------------------------------ mic
class Biquad:
    """One 2nd-order IIR section, run sample by sample (keeps its state between frames)."""

    def __init__(self, b, a):
        self.b0, self.b1, self.b2 = b
        self.a1, self.a2 = a
        self.z1 = self.z2 = 0.0

    def run(self, x):
        b0, b1, b2, a1, a2 = self.b0, self.b1, self.b2, self.a1, self.a2
        z1, z2 = self.z1, self.z2
        out = np.empty(len(x), dtype=np.float32)
        for i in range(len(x)):
            v = float(x[i])
            o = b0 * v + z1
            z1 = b1 * v - a1 * o + z2
            z2 = b2 * v - a2 * o
            out[i] = o
        self.z1, self.z2 = z1, z2
        return out


def hp_sec(f, fs, Q=0.707):
    w0 = 2 * math.pi * f / fs
    al = math.sin(w0) / (2 * Q)
    c = math.cos(w0)
    a0 = 1 + al
    return Biquad(((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0), (-2 * c / a0, (1 - al) / a0))


def lp_sec(f, fs, Q=0.707):
    w0 = 2 * math.pi * f / fs
    al = math.sin(w0) / (2 * Q)
    c = math.cos(w0)
    a0 = 1 + al
    return Biquad(((1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0), (-2 * c / a0, (1 - al) / a0))


def notch_sec(f, fs, Q=5.0):
    w0 = 2 * math.pi * f / fs
    al = math.sin(w0) / (2 * Q)
    a0 = 1 + al
    return Biquad((1 / a0, -2 * math.cos(w0) / a0, 1 / a0), (-2 * math.cos(w0) / a0, (1 - al) / a0))


def hum_filter(fs, f0=100.0, hpf=200.0):
    """Sections that remove mains hum (f0 and its 2nd harmonic) and rumble below the speech band."""
    return [notch_sec(f0, fs), notch_sec(2 * f0, fs), hp_sec(hpf, fs), hp_sec(hpf, fs)]


class Mic:
    def __init__(self, cfg):
        self.cfg = cfg
        self.proc = None
        self.filters = (hum_filter(SR, float(cfg.get("hum_hz", 100.0)))
                        if cfg.get("hum_remove", True) else [])
        # 900-3400 Hz band: where speech is and where mic hum/noise is weakest (wake gate only)
        self.hi_filters = [hp_sec(900.0, SR), lp_sec(3400.0, SR)]
        self.hi_rms = 0.0

    def open(self):
        cmd = ["parec", "--raw", "--format=s16le", f"--rate={SR}", "--channels=1", "--latency-msec=40"]
        if self.cfg.get("mic"):
            cmd += ["--device", self.cfg["mic"]]
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)

    def read_frame(self):
        """One 80 ms frame as int16, or None if the stream died."""
        if self.proc is None:
            self.open()
        need = FRAME * 2
        buf = b""
        while len(buf) < need:
            chunk = self.proc.stdout.read(need - len(buf))
            if not chunk:
                return None
            buf += chunk
        x = np.frombuffer(buf, dtype=np.int16)
        if self.filters:
            y = x.astype(np.float32)
            for sec in self.filters:
                y = sec.run(y)
            x = np.clip(y, -32768, 32767).astype(np.int16)
        h = x.astype(np.float32)
        for sec in self.hi_filters:
            h = sec.run(h)
        self.hi_rms = float(np.sqrt(np.mean(h ** 2)))
        return x

    def close(self):
        if self.proc:
            try:
                self.proc.kill()
            except Exception:  # noqa: BLE001
                pass
            self.proc = None


# ----------------------------------------------------------------------- main
class Req:
    def __init__(self, kind, **kw):
        self.kind = kind
        self.kw = kw
        self.ev = threading.Event()
        self.result = None


class VoiceService:
    def __init__(self, cfg):
        self.cfg = cfg
        self.token = TOKEN_PATH.read_text().strip()
        self.events = Events()
        self.speaker = Speaker(cfg)
        self.mic = Mic(cfg)
        self.requests = deque()
        self.lock = threading.Lock()
        self.state = "starting"
        self.awake_until = 0.0
        self.floor = 260.0
        self.floor_hist = deque(maxlen=250)   # ~20 s of idle-loop frame rms, for the ambient floor
        self.wake_score = 0.0
        self.wake_best = 0.0
        self.wake_best_at = 0.0
        self.stop = threading.Event()
        self.whisper = None
        self.whisper_ready = threading.Event()
        self.whisper_error = None
        self.oww = None
        self.wake_whisper = None
        self.wake_buf = deque(maxlen=max(4, int(float(self.cfg["wake_window_s"]) * SR / FRAME)))
        self.wake_loud = deque(maxlen=self.wake_buf.maxlen)
        self.wake_rms = deque(maxlen=self.wake_buf.maxlen)
        self.mic_clipped_at = 0.0
        self.mic_clipped_log = 0.0
        self.mic_heal_at = 0.0
        self.pkeys = phrase_keys(self.cfg.get("wake_phrases") or [])
        # names that count as a wake when the oww model fires (it also fires on "hey jonny", "hey travis"...)
        self.vkeys = phrase_keys(list(self.cfg.get("wake_phrases") or []) + ["jarvis", "hey jarvis", "hey kash", "kash"])
        # whisper spells "hey kash" as "hey gosh" / "hey gus" / "hey john": nudge it with the phrases
        self.wake_hot = ""
        if self.cfg.get("wake_hotwords", True):
            self.wake_hot = ", ".join(" ".join(w.capitalize() for w in str(p).split())
                                      for p in (self.cfg.get("wake_phrases") or []) if str(p).strip())
        self.wake_logprob = 0.0
        self.last_phrase_at = 0.0
        self.mic_rms = 0.0
        self.rms_hist = deque(maxlen=48)
        self.amb_hist = deque(maxlen=250)   # ~20 s of frame rms, for the ambient noise level
        self.amb_hi = deque(maxlen=250)     # same, for the 900-3400 Hz speech band
        self.hi_win = deque(maxlen=self.wake_buf.maxlen)
        self.recent = deque(maxlen=self.wake_buf.maxlen)   # raw mic frames, for the wake verify
        self.wake_gate = 0.0
        self.wake_heard = ""
        self.wake_heard_at = 0.0
        self.barge = threading.Event()          # set when Kash interrupts an answer
        self.turn_active = False                # a /turn request to the daemon is in flight
        self.session = False                    # voice mode: open conversation until "I am done"
        self.session_last = 0.0                 # when Kash last spoke in this session
        self.session_nudges = 0                 # quiet rounds so far in this session
        self.session_turns = 0                  # turns so far in this session
        self.vp = VoicePrint(cfg)
        self.vp_score = None
        self.ptt = PttKey(cfg.get("ptt_binding", "<Super>k"))
        self.in_confirm = False                 # an /approve is running: the mic belongs to it
        threading.Thread(target=self._load_whisper, daemon=True).start()
        threading.Thread(target=self._load_wake, daemon=True).start()
        if self.pkeys:
            threading.Thread(target=self._load_wake_whisper, daemon=True).start()

    # ---- models
    def _load_whisper(self):
        try:
            from faster_whisper import WhisperModel
            t0 = time.time()
            self.whisper = WhisperModel(self.cfg["whisper_model"], device="cpu", compute_type="int8",
                                        download_root=self.cfg["whisper_dir"])
            self.whisper_ready.set()
            log(f"whisper {self.cfg['whisper_model']} ready in {time.time() - t0:.1f}s")
        except Exception as e:  # noqa: BLE001
            self.whisper_error = str(e)
            log("whisper load failed:", e)

    def _load_wake(self):
        try:
            import openwakeword
            from openwakeword.model import Model
            # openwakeword 0.4 wants .onnx paths, not short names like "hey_jarvis_v0.1"
            paths = []
            for name in self.cfg["wake_models"]:
                name = str(name)
                if name.endswith(".onnx"):
                    paths.append(str(Path(name).expanduser()))
                    continue
                cand = Path(openwakeword.__file__).parent / "resources" / "models" / f"{name}.onnx"
                if cand.exists():
                    paths.append(str(cand))
                else:
                    log("wake model not found:", name)
            if not paths:
                return
            self.oww = Model(wakeword_model_paths=paths)
            log("wake models:", ", ".join(Path(p).name for p in paths))
        except Exception as e:  # noqa: BLE001
            log("wake model load failed:", e)

    def _load_wake_whisper(self):
        name = str(self.cfg.get("wake_whisper_model") or "").strip()
        if not name:                     # share the main model: no extra RAM, better on accents
            self.whisper_ready.wait(180)
            self.wake_whisper = self.whisper
            log("wake phrases use the main whisper model" if self.wake_whisper else "wake whisper unavailable")
            return
        try:
            from faster_whisper import WhisperModel
            t0 = time.time()
            self.wake_whisper = WhisperModel(self.cfg["wake_whisper_model"], device="cpu", compute_type="int8",
                                             download_root=self.cfg["whisper_dir"])
            log(f"wake whisper {self.cfg['wake_whisper_model']} ready in {time.time() - t0:.1f}s")
        except Exception as e:  # noqa: BLE001
            log("wake whisper load failed:", e)

    def _phrase_wake_feed(self, frame, rms=None):
        """Watch the last few seconds of mic audio for a spoken wake phrase ("hey kash")."""
        if self.wake_whisper is None or not self.pkeys:
            return False
        rms = self.mic_rms if rms is None else rms
        self.wake_buf.append(frame)
        self.wake_loud.append(rms > max(float(self.cfg["wake_loud_rms"]), self.floor * 2.0))
        self.wake_rms.append(rms)
        self.amb_hist.append(rms)
        hi = self.mic.hi_rms
        self.amb_hi.append(hi)
        self.hi_win.append(hi)
        now = time.time()
        if now - self.last_phrase_at < float(self.cfg.get("wake_cooldown", 2.5)) or len(self.wake_buf) < self.wake_buf.maxlen:
            return False
        med = sorted(self.wake_rms)[len(self.wake_rms) // 2]
        if med > 12000:          # mic is saturating (stuck gain / loud hum): nothing to hear in here
            self.mic_clipped_at = now
            if now - self.mic_clipped_log > 60:
                self.mic_clipped_log = now
                log(f"mic is clipped (rms ~{int(med)}): skipping wake check - "
                    "restart audio with: systemctl --user restart pipewire wireplumber")
            if now - self.mic_heal_at > 300 and sum(1 for v in self.wake_rms if v > 12000) == len(self.wake_rms):
                self.mic_heal_at = now
                threading.Thread(target=_heal_audio, daemon=True).start()
            return False
        # hum, rumble and fan noise sit below ~900 Hz: gate whisper on the speech band only,
        # and only when it is clearly above the ambient level of the last ~20 s
        amb = sorted(self.amb_hi)[len(self.amb_hi) // 2] if len(self.amb_hi) >= 25 else 0.0
        self.wake_gate = max(float(self.cfg.get("wake_hi_min", 200)), amb * float(self.cfg.get("wake_snr", 2.5)))
        win = list(self.hi_win)
        loud = [i for i, v in enumerate(win) if v >= self.wake_gate]
        if len(loud) < 3:                              # under ~0.25 s above the noise: not a spoken phrase
            return False
        quiet = len(win) - 1 - loud[-1]                # frames since the speech dropped back to noise
        if quiet < 2 or quiet > 8:                     # transcribe right after the phrase ends (not mid-word)
            return False
        self.last_phrase_at = now
        try:
            x = np.concatenate(list(self.wake_buf)).astype(np.float32) / 32768.0
            kw = {"hotwords": self.wake_hot} if self.wake_hot else {}
            segs, _ = self.wake_whisper.transcribe(x, language="en", beam_size=1, vad_filter=False,
                                                   condition_on_previous_text=False, without_timestamps=True, **kw)
            segs = list(segs)
            text = " ".join(sg.text.strip() for sg in segs).strip()
            lp = [getattr(sg, "avg_logprob", 0.0) for sg in segs]
            self.wake_logprob = round(min(lp), 3) if lp else 0.0
        except Exception as e:  # noqa: BLE001
            log("wake whisper failed:", e)
            return False
        if text:
            self.wake_heard, self.wake_heard_at = text[:80], time.time()
            if wake_match(text, self.pkeys):
                if self.wake_logprob < float(self.cfg.get("wake_min_logprob", -1.1)):
                    log("phrase wake rejected (unsure):", repr(text), self.wake_logprob)
                    return False
                log("phrase wake:", repr(text), self.wake_logprob)
                return True
            log("wake heard:", repr(text), self.wake_logprob)
        return False

    def _wake_verify(self, score=0.0):
        """Did the last ~2.6 s really contain a wake name? Stops oww firing on ordinary speech."""
        w = self.wake_whisper
        if w is None or len(self.recent) < 10:
            return True
        try:
            x = np.concatenate(list(self.recent)).astype(np.float32) / 32768.0
        except Exception:  # noqa: BLE001
            return True
        t0 = time.time()
        try:
            segs, _ = w.transcribe(x, language="en", beam_size=1, vad_filter=False,
                                   condition_on_previous_text=False, without_timestamps=True)
            text = " ".join(sg.text.strip() for sg in segs).strip()
        except Exception as e:  # noqa: BLE001
            log("wake verify failed:", e)
            return True
        ok = wake_match(text, self.vkeys)
        log(f"{'wake verified' if ok else 'wake rejected'}: score {score:.2f} heard {text!r} in {time.time() - t0:.2f}s")
        if not ok:
            self.last_phrase_at = time.time()
            self.push("wake_rejected", score=float(score), text=text[:80])
        return ok

    def set_state(self, s):
        self.state = s
        log("state ->", s)

    def push(self, kind, **kw):
        self.events.push(kind, **kw)

    # ---- recording
    def drain_mic(self, settle_s=0.4):
        """Discard audio already sitting in the mic pipe (our own speech echo)."""
        end = time.time() + max(0.0, settle_s)
        while True:
            left = end - time.time()
            if left <= 0:
                break
            p = self.mic.proc
            if p is not None and p.stdout:
                try:
                    r, _, _ = select.select([p.stdout], [], [], min(left, 0.05))
                    if r:
                        fd = p.stdout.fileno()
                        try:
                            if not p.stdout.read1(FRAME * 2 * 3):
                                break
                        except BlockingIOError:
                            pass
                except Exception:  # noqa: BLE001
                    break
            else:
                time.sleep(min(left, 0.05))

    def _floor_update(self, rms):
        """Ambient noise floor = a low percentile of the last ~20 s of frame rms.
        It used to be an EWMA that only moved inside record(): it sat at its 260 start value, and once
        it did move it drifted up with every loud moment (our own voice, a door, the fan), so the speech
        threshold floor*vad_factor ended up above Kash's quiet voice and his replies were ignored."""
        self.floor_hist.append(rms)
        if len(self.floor_hist) >= 25:
            self.floor = max(80.0, min(1500.0, float(np.percentile(self.floor_hist, 20))))

    def record(self, first=None, max_s=None, silence_s=None, wait_start_s=None, min_speech_s=0.25, tail_guard=False,
               tail_guard_for=None, guard_s=None, guard_voiced_s=None, noise_voiced_s=0.0):
        # tail_guard: right after the wake word the mic still holds the tail of "hey jarvis". A short blip that
        # ends in silence within the first moments is that tail, not the command: drop it and keep listening
        # instead of closing the capture (that was why "hey jarvis" chimed and then went straight back to sleep).
        # guard_s / guard_voiced_s override how short and how quiet such a blip must be (follow-up replies are
        # real speech even when they are short: see the followup branch of _serve).
        # noise_voiced_s: any capture holding less voiced audio than this is noise (clicks, our own chime echo)
        # no matter when it happened - drop it and keep listening.
        max_s = max_s or self.cfg["max_s"]
        silence_s = silence_s or self.cfg["silence_s"]
        wait_start_s = wait_start_s or self.cfg["wait_start_s"]
        if guard_s is None:
            guard_s = float(self.cfg.get("tail_guard_s", 1.8))
        if guard_voiced_s is None:
            guard_voiced_s = float(self.cfg.get("tail_min_voiced_s", 0.6))
        noise_voiced_s = float(noise_voiced_s or 0.0)
        blips = 0
        t_call = time.time()  # tail_guard_for counts from here (a blip later on is real speech: "stop", "yes")
        if tail_guard and tail_guard_for is None:
            tail_guard_for = float(self.cfg.get("tail_guard_window_s", 1.5))
        f = first
        prev = deque(maxlen=4)
        frames = []
        started = False
        silent = 0.0
        voiced = 0.0
        thr = 0.0
        t0 = time.time()
        while True:
            if f is None:
                f = self.mic.read_frame()
                if f is None:
                    break
            rms = float(np.sqrt(np.mean(f.astype(np.float32) ** 2)))
            now = time.time()
            if not started:
                thr = max(float(self.cfg["vad_min_rms"]), self.floor * float(self.cfg["vad_factor"]))
                if rms > thr:
                    started = True
                    frames = list(prev)
                    frames.append(f)
                    silent = 0.0
                    voiced = FRAME / SR
                    prev.clear()
                else:
                    self._floor_update(rms)
                    prev.append(f)
                    if now - t0 > wait_start_s:
                        return np.zeros(0, dtype=np.int16)
            else:
                frames.append(f)
                if rms < thr:
                    silent = silent + FRAME / SR
                else:
                    silent = 0.0
                    voiced = voiced + FRAME / SR
                dur = len(frames) * FRAME / SR
                if dur >= max_s:
                    break
                if silent >= silence_s:
                    if noise_voiced_s > 0.0 and voiced < noise_voiced_s:
                        # too little voice in it to be a reply: a click, a bump, our own chime echo.
                        # drop it and keep listening (t0 and the blip count stay, so the wait still times out)
                        log(f"noise blip {dur:.2f}s (voiced {voiced:.2f}s) - still listening")
                        frames = []
                        started = False
                        silent = 0.0
                        voiced = 0.0
                        prev.clear()
                        f = None
                        continue
                    if (tail_guard and blips < 3 and dur <= guard_s and voiced < guard_voiced_s
                            and (tail_guard_for is None or time.time() - t_call <= tail_guard_for)):
                        blips += 1
                        log(f"tail blip {dur:.2f}s (voiced {voiced:.2f}s) - still listening")
                        frames = []
                        started = False
                        silent = 0.0
                        voiced = 0.0
                        prev.clear()
                        t0 = time.time()
                        f = None
                        continue
                    break
            f = None
        if not frames:
            return np.zeros(0, dtype=np.int16)
        audio = np.concatenate(frames)
        if len(audio) / SR < min_speech_s:
            return np.zeros(0, dtype=np.int16)
        return audio

    def transcribe(self, audio):
        if len(audio) == 0:
            return ""
        if not self.whisper_ready.wait(30):
            log("whisper not ready:", self.whisper_error or "still loading")
            return ""
        x = audio.astype(np.float32) / 32768.0
        t0 = time.time()
        segs, _info = self.whisper.transcribe(x, language="en", beam_size=1, vad_filter=False,
                                             condition_on_previous_text=False, without_timestamps=True)
        text = " ".join(s.text.strip() for s in segs).strip()
        log(f"stt {len(audio) / SR:.1f}s in {time.time() - t0:.2f}s: {text!r}")
        return text

    # ---- the mic loop (single reader)
    def _loop(self):
        self.set_state("idle")
        while not self.stop.is_set():
            frame = self.mic.read_frame()
            if frame is None:
                log("mic stream closed, reopening")
                self.mic.close()
                time.sleep(1.0)
                continue
            busy = self.speaker.speaking or time.time() < self.speaker.quiet_until
            req = None
            with self.lock:
                if self.requests and not busy:
                    req = self.requests.popleft()
            if req is not None:
                self._serve(req, frame)
                continue
            rms = float(np.sqrt(np.mean(frame.astype(np.float32) ** 2)))
            self.mic_rms = rms
            self.rms_hist.append(round(rms))
            if busy:
                self._barge_check(frame, rms)
                continue
            # Track the room's ambient level all the time, not only inside record().
            self._floor_update(rms)
            self.recent.append(frame)
            score = 0.0
            if self.oww is not None:
                try:
                    preds = self.oww.predict(frame)
                except Exception as e:  # noqa: BLE001
                    log("wake predict failed:", e)
                    self.oww = None
                    preds = None
                if preds:
                    score = max(preds.values())
            self.wake_score = float(score)
            if score > self.wake_best:
                self.wake_best = float(score)
                self.wake_best_at = time.time()
            phrase = self._phrase_wake_feed(frame, rms)
            hotkey = time.time() < self.awake_until and score < float(self.cfg["wake_threshold"]) and not phrase
            oww_hit = score >= float(self.cfg["wake_threshold"])
            if oww_hit and not phrase and not hotkey and float(self.cfg.get("wake_verify_above", 0.92)) > score:
                if not self._wake_verify(score):
                    oww_hit = False
            if oww_hit or phrase or hotkey:
                self.wake_buf.clear()
                self.wake_loud.clear()
                self.last_phrase_at = time.time() + 1.0
                self.awake_until = 0.0
                try:
                    self.oww.reset()
                except Exception:  # noqa: BLE001
                    pass
                with self.lock:
                    self.requests.appendleft(Req("wake", score=float(score), hotkey=hotkey))

    def _barge_check(self, frame, rms):
        """While the answer is playing: keep one ear open for the wake word so Kash can
        cut in ("hey jarvis, no, I meant Tuesday") instead of waiting for it to finish."""
        if (not self.cfg.get("barge_in", True) or not self.speaker.speaking
                or time.time() - self.speaker.spoke_at < float(self.cfg.get("barge_in_min_ms", 700)) / 1000.0):
            self.wake_buf.clear()
            self.wake_loud.clear()
            self.recent.clear()
            return
        score = 0.0
        if self.oww is not None:
            try:
                preds = self.oww.predict(frame)
                if preds:
                    score = max(preds.values())
            except Exception:  # noqa: BLE001
                pass
        # our own voice is in the mic while the answer plays: keep it out of the ambient /
        # noise-floor statistics so the wake word still works right after an answer
        k_amb, k_hi, k_rms = list(self.amb_hi), list(self.hi_win), list(self.wake_rms)
        phrase = self._phrase_wake_feed(frame, rms)
        for d, k in ((self.amb_hi, k_amb), (self.hi_win, k_hi), (self.wake_rms, k_rms)):
            d.clear()
            d.extend(k)
        if not phrase and score < float(self.cfg.get("barge_in_score", 0.8)):
            return
        log(f"barge-in: cutting the answer off (score {score:.2f}{', phrase' if phrase else ''})")
        self.push("barge", score=round(float(score), 3), phrase=bool(phrase))
        self.barge.set()
        self.speaker.stop()
        threading.Thread(target=self.cancel_turn, daemon=True).start()
        self.wake_buf.clear()
        self.wake_loud.clear()
        self.recent.clear()
        self.last_phrase_at = time.time() + 1.0
        self.awake_until = 0.0
        try:
            self.oww.reset()
        except Exception:  # noqa: BLE001
            pass
        with self.lock:
            self.requests.appendleft(Req("wake", score=float(score), barge=True))

    def cancel_turn(self):
        """Tell the agent daemon to drop the turn we just interrupted."""
        try:
            url = str(self.cfg["daemon_url"]).rsplit("/turn", 1)[0] + "/cancel"
            req = urlrequest.Request(url, data=b"{}", method="POST", headers={
                "Content-Type": "application/json", "X-KM-Agent-Token": DAEMON_TOKEN.read_text().strip()})
            with urlrequest.urlopen(req, timeout=5) as r:
                log("cancel turn:", r.status)
        except Exception as e:  # noqa: BLE001
            log("cancel turn failed:", e)

    def daemon_busy(self):
        """True while the agent daemon is still working on a turn."""
        try:
            url = str(self.cfg["daemon_url"]).rsplit("/turn", 1)[0] + "/health"
            req = urlrequest.Request(url, headers={"X-KM-Agent-Token": DAEMON_TOKEN.read_text().strip()})
            with urlrequest.urlopen(req, timeout=3) as r:
                return bool(json.loads(r.read().decode()).get("busy"))
        except Exception:  # noqa: BLE001
            return False

    def voice_ok(self, audio, why="", strict=False):
        """True if this clip is (or is allowed to be) the enrolled voice.

        strict=True is used for approvals and fails closed: no voiceprint enrolled, no score
        (clip too short) or a score below approve_min_score all mean False.
        """
        if not strict and not self.cfg.get("voiceprint_enforce", True):
            return True
        thr = float(self.cfg.get("voiceprint_threshold", 0.55))
        if strict:
            thr = max(thr, float(self.cfg.get("approve_min_score", 0.65)))
        if not self.vp.ready:
            if strict:
                log(f"voiceprint: refused {why} - not enrolled")
                return False
            log("voiceprint: not ready, clip not checked")
            return True
        sc = self.vp.score(audio)
        if sc is None:
            if strict:
                log(f"voiceprint: refused {why} - no score")
                self.push("voiceprint", ok=False, score=None)
                return False
            return True
        self.vp_score = sc
        if sc < thr:
            log(f"voiceprint: rejected {why} (score {sc:.2f} < {thr})")
            self.push("voiceprint", score=round(sc, 3), ok=False)
            try:
                self.speaker.deny()
            except Exception as e:  # noqa: BLE001
                log("deny cue failed:", e)
            return False
        log(f"voiceprint: ok {why} (score {sc:.2f} >= {thr})")
        return True

    def _watch_ptt(self):
        """Background watcher: while the approval clip is being recorded, note if the
        push-to-talk key is let go.  Returns a dict with run/at/thread."""
        rel = {"run": True, "at": None}

        def run():
            while rel["run"]:
                if self.ptt.down() is not True:
                    rel["at"] = time.time()
                    return
                time.sleep(0.02)

        rel["thread"] = threading.Thread(target=run, daemon=True)
        rel["thread"].start()
        return rel

    # ---- voice mode: one open conversation until "I am done"
    def open_session(self):
        """Voice mode: keep the conversation open (like a chat in the side panel). It lasts until
        Kash says he is done - no time window, no turn cap (unless session_max_turns is set)."""
        if not self.cfg.get("session", True):
            return
        if not self.session:
            log("session: opened - the conversation holds until 'I am done'")
            self.push("session", open=True)
        self.session = True
        self.session_last = time.time()
        self.session_nudges = 0
        self.session_turns = 0

    def close_session(self, say=None):
        """End the voice conversation. The chat history itself is kept by the agent daemon."""
        if self.session:
            self.session = False
            self.session_nudges = 0
            turns, self.session_turns = self.session_turns, 0
            log(f"session: closed after {turns} turns")
            self.push("session", open=False, turns=turns)
        if say:
            try:
                self.speaker.say(str(say))
            except Exception as e:  # noqa: BLE001
                log("session close say failed:", e)

    def is_done(self, text):
        """True when Kash ends the voice conversation: "I am done", "that's all", "goodbye" ..."""
        return done_match(text, self.cfg.get("session_close") or [])

    def session_quiet(self):
        """An open session with no answer: nudge, ask the agent for a suggested next step,
        and only close it after session_nudges quiet rounds or a long silence."""
        if not self.session:
            return
        idle = time.time() - self.session_last
        if idle >= float(self.cfg.get("session_idle_s", 300)):
            log(f"session: silent for {idle:.0f}s, closing")
            self.close_session(say=self.cfg.get("session_close_say"))
            self.set_state("idle")
            return
        if self.session_nudges >= int(self.cfg.get("session_nudges", 3)):
            log("session: no answer after the nudges, closing")
            self.close_session(say=self.cfg.get("session_close_say"))
            self.set_state("idle")
            return
        self.session_nudges += 1
        if self.session_nudges == 1:
            # like the assistant in the side panel: it offers what could come next, unprompted
            log("session: quiet - asking the agent for a suggested next step")
            threading.Thread(target=self.send_turn, args=("",), kwargs={"nudge": True}, daemon=True).start()
        else:
            log(f"session: quiet nudge {self.session_nudges}")
            self.speaker.say(str(self.cfg.get("session_nudge_say") or "Are you still there, boss?"))
            with self.lock:
                self.requests.append(Req("followup", n=1))
            self.set_state("listening")

    def _serve(self, req, first_frame):
        try:
            if req.kind in ("wake", "listen"):
                wake = req.kind == "wake"
                if wake:
                    self.push("wake", score=req.kw.get("score"), hotkey=req.kw.get("hotkey"))
                    self.speaker.ding()
                    # flush the tail of "hey jarvis" and the ding before listening (shorter after a barge-in,
                    # so "hey jarvis, no, I meant..." keeps the rest of the sentence)
                    self.drain_mic(0.12 if req.kw.get("barge") else 0.35)
                self.set_state("listening")
                kw = {} if wake else {k: req.kw[k] for k in ("max_s", "silence_s", "wait_start_s") if k in req.kw}
                audio, text = np.zeros(0, dtype=np.int16), ""
                tries = 3 if wake else 1
                for i in range(tries):
                    kw2 = dict(kw)
                    if i:
                        kw2["wait_start_s"] = 3.0   # after a missed first try don't hang around for long
                    a = self.record(first=first_frame if i == 0 else None, **kw2)
                    t = self.transcribe(a) if len(a) else ""
                    if wake:
                        t = strip_wake(t)
                    audio, text = a, t
                    self.push("transcript", text=t, secs=round(len(a) / SR, 2))
                    if t:
                        break
                    if i + 1 < tries:
                        log("no command yet - still listening" if wake else "no speech")
                        if wake:
                            self.set_state("listening")
                if wake and text and not self.voice_ok(audio, "wake"):
                    text = ""
                    self.close_session()             # a wrong voice does not get the conversation either
                if wake:
                    req.result = text
                    if text and self.is_done(text):
                        # "I am done" right after the wake word: no answer needed, just sign off
                        log("session: Kash said he is done:", text[:60])
                        self.close_session(say=self.cfg.get("session_close_say"))
                        req.result = ""
                        self.set_state("idle")
                    elif text:
                        self.open_session()
                        self.set_state("thinking")
                        if self.turn_active:
                            # Kash spoke while the last request was still being worked out:
                            # drop that turn and take this one instead
                            log("interrupting the turn in progress:", text[:80])
                            self.barge.set()
                            self.cancel_turn()
                            for _ in range(20):
                                time.sleep(0.1)
                                if not self.daemon_busy():
                                    break
                        threading.Thread(target=self.send_turn, args=(text,), daemon=True).start()
                    else:
                        self.set_state("idle")
                else:
                    req.result = {"text": text, "secs": round(len(audio) / SR, 2)}
            elif req.kind == "followup":
                n = int(req.kw.get("n", 1))
                sess = bool(self.session and self.cfg.get("session", True))
                self.set_state("listening")
                self.push("followup", n=n)
                if self.cfg.get("followup_chime", True):
                    # the answer has been read out and the mic is live again: a short chime so Kash knows
                    # it is his turn. Drain the mic afterwards so the chime itself is not taken for speech.
                    log("your-turn chime (followup): mic is live again")
                    self.speaker.ding()
                    self.drain_mic(float(self.cfg.get("followup_chime_gap_s", 0.2)))
                audio = self.record(max_s=self.cfg["max_s"], silence_s=self.cfg["silence_s"],
                                    wait_start_s=float(self.cfg.get("session_wait_s" if sess else "followup_s", 20)),
                                    # short quiet blips right after the chime are its echo, not a reply;
                                    # a real answer ("yes", a full sentence) is kept (2027-01-02)
                                    tail_guard=True,
                                    tail_guard_for=float(self.cfg.get("followup_guard_s", 1.5)),
                                    guard_s=float(self.cfg.get("followup_guard_max_s", 0.7)),
                                    guard_voiced_s=float(self.cfg.get("followup_guard_voiced_s", 0.25)),
                                    noise_voiced_s=float(self.cfg.get("followup_noise_voiced_s", 0.15)))
                raw = self.transcribe(audio) if len(audio) else ""
                if raw and speech_level(audio) < float(self.cfg.get("followup_min_level", 0.010)):
                    log(f"followup: too quiet (level {speech_level(audio):.3f}), ignoring {raw!r}")
                    raw = ""
                text = strip_wake(raw) if raw else ""
                if text and not self.voice_ok(audio, "followup"):
                    text = ""
                    self.close_session()          # a wrong voice ends the conversation right there
                if raw and not text and wake_match(raw, self.pkeys):
                    # "Hey Jarvis" on its own again - chime and listen for the command
                    self.push("wake", score=None, hotkey=True)
                    self.speaker.ding()
                    self.drain_mic(0.35)
                    audio = self.record(tail_guard=True)
                    text = strip_wake(self.transcribe(audio) if len(audio) else "")
                    if text and not self.voice_ok(audio, "followup"):
                        text = ""
                        self.close_session()
                self.push("transcript", text=text, secs=round(len(audio) / SR, 2))
                if text and self.is_done(text):
                    # "I am done": sign off and go back to sleep. The chat history is kept.
                    log("session: Kash said he is done:", text[:60])
                    self.close_session(say=self.cfg.get("session_close_say"))
                    self.set_state("idle")
                elif text:
                    self.session_turns += 1
                    self.session_last = time.time()
                    self.session_nudges = 0
                    self.set_state("thinking")
                    threading.Thread(target=self.send_turn, args=(text,),
                                     kwargs={"followup": n}, daemon=True).start()
                elif sess and self.session:
                    self.session_quiet()
                else:
                    self.set_state("idle")
                req.result = text
            elif req.kind == "ask":
                wake = True
                text = str(req.kw.get("text") or "").strip()
                self.push("transcript", text=text, secs=0, typed=True)
                if text:
                    self.set_state("thinking")
                    threading.Thread(target=self.send_turn, args=(text,), daemon=True).start()
                req.result = ""
            elif req.kind == "approve":
                # The only accepted approval: the push-to-talk key physically held down for the
                # whole answer, the enrolled voice, and exactly the words "approve <code>".
                # The code word is spoken by Kash from the screen - it is never read out loud by
                # us, so the microphone cannot pick it up from the prompt.
                q = str(req.kw.get("question") or "Kash needs your approval.")
                code = re.findall(r"[a-z]+", str(req.kw.get("code") or "").lower())
                want = ["approve"] + code
                ans, text, why = False, "", ""
                self.in_confirm = True
                try:
                    self.set_state("confirm")
                    self.push("approve", question=q, code=" ".join(code), stage="ask")
                    self.speaker.say(
                        q + " To approve, hold the push-to-talk key down and say: approve, "
                        "then the code word shown on your screen.", wait=True)
                    self.drain_mic(0.45)
                    if not code:
                        why = "no code word given"
                    elif not self.ptt.ok:
                        why = "push-to-talk key cannot be checked on this display (X11 needed)"
                    elif not self.vp.ready:
                        why = "voiceprint is not enrolled yet (run km_enroll.py)"
                    if why:
                        log("approve: refused -", why)
                        self.speaker.say("Approval refused. " + why, wait=True)
                    else:
                        self.set_state("listening")
                        t_end = time.time() + float(
                            req.kw.get("wait_key_s") or self.cfg.get("approve_wait_key_s", 25))
                        while time.time() < t_end:
                            if self.ptt.down():
                                break
                            time.sleep(0.02)
                        if self.ptt.down() is not True:
                            why = "push-to-talk key was never held down"
                        else:
                            rel = self._watch_ptt()
                            try:
                                audio = self.record(
                                    max_s=float(req.kw.get("max_s") or self.cfg.get("approve_max_s", 8)),
                                    silence_s=0.6, wait_start_s=req.kw.get("wait_start_s", 3.0))
                            finally:
                                rel["run"] = False
                                rel["thread"].join(1.0)
                            still = self.ptt.down() is True
                            text = self.transcribe(audio) if audio is not None and len(audio) else ""
                            lvl = speech_level(audio)
                            if not still or rel["at"] is not None:
                                why = "push-to-talk key was released before the answer finished"
                            elif lvl < float(req.kw.get("min_level", 0.05)):
                                why = f"no clear voice (level {lvl:.3f})"
                            elif not text:
                                why = "nothing heard"
                            elif looks_like_echo(text, q):
                                why = "only the echo of the prompt"
                            elif not self.voice_ok(audio, "approve", strict=True):
                                why = "voice does not match the enrolled voiceprint"
                            elif re.findall(r"[a-z0-9']+", text.lower()) != want:
                                why = f"heard {text!r}, needed 'approve {' '.join(code)}'"
                            else:
                                ans, why = True, "ok"
                finally:
                    self.in_confirm = False
                if not why:
                    why = "no answer"
                log(f"approve: {q[:70]!r} code={' '.join(code)} heard {text!r} -> {ans} ({why})")
                req.result = {"answer": ans, "text": text, "reason": why}
                self.push("approve", question=q, heard=text, answer=ans, reason=why)
                if ans:
                    self.speaker.say("Approved.", wait=True)
                else:
                    self.speaker.say("Not approved.", wait=True)
                self.set_state("idle")
        except Exception as e:  # noqa: BLE001
            log("serve failed:", repr(e))
            req.result = req.result or ("" if req.kind == "wake" else {"text": "", "error": str(e)})
        finally:
            req.ev.set()

    def ask_mic(self, kind, timeout, **kw):
        req = Req(kind, **kw)
        with self.lock:
            self.requests.append(req)
        if not req.ev.wait(timeout):
            return {"error": "timeout waiting for the microphone", "text": ""}
        return req.result

    def wake_now(self):
        if self.in_confirm:
            # the press that answers an approval is not a wake request
            return {"ok": True, "ignored": "approval in progress"}
        if self.speaker.speaking or self.speaker.q:
            # the hotkey also works as "shut up, listen to me"
            self.barge.set()
            self.speaker.stop()
            threading.Thread(target=self.cancel_turn, daemon=True).start()
        self.awake_until = time.time() + float(self.cfg.get("awake_seconds", 8))
        req = Req("wake", score=1.0, hotkey=True)
        with self.lock:
            self.requests.appendleft(req)
        req.ev.wait(3)
        return {"ok": True}

    # ---- to the daemon
    def send_turn(self, text, followup=0, nudge=False):
        tok = ""
        try:
            tok = DAEMON_TOKEN.read_text().strip()
        except Exception:  # noqa: BLE001
            pass
        self.barge.clear()
        self.turn_active = True
        body = json.dumps({"nudge": True, "source": "voice"} if nudge
                          else {"text": text, "source": "voice"}).encode()
        r = urlrequest.Request(self.cfg["daemon_url"], data=body, method="POST",
                               headers={"Content-Type": "application/json",
                                        "X-KM-Agent-Token": tok})
        reply, last_status, err = "", "", None
        last_status_prev = [""]
        try:
            with urlrequest.urlopen(r, timeout=900) as resp:
                for raw in resp:  # NDJSON: one event per line
                    if self.barge.is_set():
                        break           # Kash cut in: stop reading the answer
                    raw = raw.decode("utf-8", "replace").strip()
                    if not raw:
                        continue
                    try:
                        ev = json.loads(raw)
                    except Exception:  # noqa: BLE001
                        continue
                    t = ev.get("t")
                    if t == "say":
                        part = (ev.get("text") or "").strip()
                        if part:
                            reply += (" " if reply else "") + part
                            self.speaker.say(part)
                    elif t == "status":
                        last_status = ev.get("text") or ""
                        if last_status != last_status_prev[0]:
                            last_status_prev[0] = last_status
                            self.push("status", text=last_status)
                    elif t == "done":
                        if ev.get("error"):
                            err = str(ev.get("error"))
                    elif t == "error":
                        err = str(ev.get("text") or ev.get("error") or "unknown error")
        except urlerror.HTTPError as e:
            if e.code == 409:
                err = "busy"
            else:
                err = f"HTTP {e.code}"
        except Exception as e:  # noqa: BLE001
            log("daemon turn failed:", e)
            err = str(e)
        if self.barge.is_set():
            # interrupted mid-answer: no error, no follow-up window - the queued barge-in wake
            # request takes the correction straight away
            log("turn interrupted by Kash:", (reply or "")[:80])
            self.push("turn", text=text, reply=reply[:500], error="")
            self.turn_active = False
            return
        if err and not reply:
            log("daemon turn error:", err)
            self.push("error", text=err[:300])
            if err == "busy":
                self.speaker.say("One moment boss, I am still working on the last request.")
            else:
                self.speaker.say("Sorry boss, the agent daemon did not answer.")
        self.push("turn", text=text, reply=reply[:500], error=err)
        self.turn_active = False
        sess = bool(self.session and self.cfg.get("session", True))
        fu = int(self.cfg.get("followup_max", 0) or 0) if self.cfg.get("followup", True) else 0
        cap = int(self.cfg.get("session_max_turns", 0) or 0)
        if sess and cap and self.session_turns >= cap:
            log(f"session: turn cap {cap} reached, closing")
            self.close_session(say=self.cfg.get("session_close_say"))
            sess = False
        if (sess or (not err and followup < fu)) and not self.stop.is_set():
            # voice mode / continuous conversation: stay awake and wait for the next sentence without
            # the wake word. the mic loop only serves this once the speaker has finished, so nothing
            # of the answer is heard.
            with self.lock:
                self.requests.append(Req("followup", n=followup + 1))
            self.set_state("listening")
        else:
            self.set_state("idle")


ECHO_STOP = {"the", "a", "an", "to", "of", "from", "in", "on", "your", "you", "my", "is", "it",
             "and", "or", "please", "this", "that", "for", "with", "do", "wants", "want", "yes", "no"}


def looks_like_echo(text, question):
    """True when the transcript is mostly words from the question we just spoke."""
    tw = set(re.findall(r"[a-z0-9]+", (text or "").lower())) - ECHO_STOP
    qw = set(re.findall(r"[a-z0-9]+", (question or "").lower()))
    if len(tw) < 2:
        return False
    return len(tw & qw) / len(tw) >= 0.6


def speech_level(audio):
    """Peak frame loudness (0..1) - used to ignore silence and whisper hallucinations."""
    if audio is None or len(audio) < 1280:
        return 0.0
    x = np.asarray(audio, dtype=np.float32) / 32768.0
    n = len(x) // 1280 * 1280
    if not n:
        return 0.0
    return float(np.sqrt((x[:n].reshape(-1, 1280) ** 2).mean(axis=1)).max())



# --- wake phrase matching by sound, not spelling -------------------------
# Whisper writes "Hey Kash" as "Hey cash", "hey catch", "Hey coach", "hey kosh" ... so
# phrases are compared as consonant skeletons ("kash"/"cash"/"catch"/"coach" -> "ksh").
_VOWELS = set("aeiouy")
_LEAD_ALIASES = {"h": {"h", "he", "hi", "ho", "ha", "hey", "hay", "a", "o", "oh", "ok", "okay", "yo", "y"}}
# which consonant Whisper may hear instead of the first sound of the name ("hey gosh" for "hey kash")
_FIRST_CONFUSE = {"k": {"g", "j"}, "g": {"k", "j"}, "j": {"k", "g"}, "t": {"k", "d"}, "d": {"t", "g"}, "p": {"b"}, "b": {"p"}}


def _heal_audio():
    """A stuck, saturating mic path is fixed by restarting the audio server."""
    log("mic clipped for a while: restarting pipewire + wireplumber")
    try:
        subprocess.run(["systemctl", "--user", "restart", "pipewire", "wireplumber"],
                       timeout=40, capture_output=True)
    except Exception as e:  # noqa: BLE001
        log("audio restart failed:", e)


def wake_key(word):
    w = re.sub(r"[^a-z]", "", str(word).lower())
    if not w:
        return ""
    w = (w.replace("tch", "S").replace("ch", "S").replace("sh", "S")   # S = the "sh" sound
          .replace("ph", "f").replace("ck", "k").replace("qu", "k")
          .replace("th", "t").replace("dg", "j").replace("c", "k").replace("q", "k")
          .replace("z", "s").replace("x", "ks").replace("v", "f"))
    out = ""
    for ch in w:
        if ch in _VOWELS:
            if not out:
                out += ch
            continue
        if out[-1:] != ch:
            out += ch
    return out


def phrase_keys(phrases):
    keys = []
    for ph in phrases or []:
        ws = [wake_key(w) for w in re.findall(r"[a-z']+", str(ph).lower())]
        ws = [w for w in ws if w]
        if ws:
            keys.append(ws)
    return keys


_WAKE_HEAD = re.compile(
    r"^(?:(?:hey|hay|hi|ok|okay|yo|so)\s+"
    r"(?:jarvis|jervis|javis|kash|kashmoni|kash\s+moni|cash|gosh|cache)"
    r"|(?:jarvis|jervis|javis|kashmoni|kash\s+moni|kash))"
    r"\b[\s,.!?:;-]*", re.I)


def strip_wake(text):
    """'Hey Jarvis, what is the time' -> 'what is the time' ('' when the wake word was all that was said)."""
    t = str(text or "").strip()
    prev = None
    while t and t != prev:
        prev = t
        t = _WAKE_HEAD.sub("", t, count=1).strip()
    return t


def done_match(text, phrases):
    """True when the words are only a sign-off: "I am done", "that's all, thank you", "goodbye"."""
    filler = {"ok", "okay", "alright", "alrighty", "so", "then", "well", "yes", "yeah", "hey", "kash",
              "jarvis", "thank", "thanks", "you", "for", "now", "boss", "sir", "please", "and", "very", "much"}

    def norm(s):
        return re.sub(r"\s+", " ", re.sub(r"[^a-z' ]+", " ", str(s or "").lower())).strip()

    core = " ".join(w for w in norm(text).split() if w not in filler)
    if not core:
        return False
    for p in phrases or []:
        pn = norm(p)
        if not pn:
            continue
        if core == pn:
            return True
        if core.startswith(pn + " "):
            rest = core[len(pn) + 1:].split()
        elif core.endswith(" " + pn):
            rest = core[:-(len(pn) + 1)].split()
        else:
            continue
        if len(rest) <= 2:          # "I am done with that" yes, "tell me when I am done" no
            return True
    return False


def wake_match(text, pkeys):
    """True when the transcript contains one of the wake phrases (sound-alike words allowed)."""
    keys = [wake_key(w) for w in re.findall(r"[a-z']+", str(text or "").lower())]
    keys = [k for k in keys if k]
    for ph in pkeys:
        n = len(ph)
        for i in range(0, len(keys) - n + 1):
            lead = keys[i]
            alts = _LEAD_ALIASES.get(ph[0], {ph[0]}) | {ph[0]}
            if lead in alts and keys[i + 1:i + n] == ph[1:]:
                return True
            # the name is heard with the wrong first sound now and then ("hey gosh", "hey gus", "hey josh")
            if lead in alts and n >= 2 and _skel_near(keys[i + 1:i + n], ph[1:]):
                return True
    return False


def _skel_near(got, want):
    """Same consonant skeleton except the first sound of the last word (kash <-> gosh/gus/josh)."""
    if len(got) != len(want) or not got:
        return False
    if got[:-1] != want[:-1]:
        return False
    a, b = got[-1], want[-1]
    if not a or not b or a == b:
        return False
    if a[1:].replace("s", "S") != b[1:].replace("s", "S"):   # the rest of the word must still sound the same (sh -> S)
        return False
    return a[0] in _FIRST_CONFUSE.get(b[0], set())


# ----------------------------------------------------------------------- http
class Handler(BaseHTTPRequestHandler):
    svc = None  # set at startup
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):  # quiet
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authed(self):
        tok = self.headers.get("X-KM-Token") or ""
        q = self.path.split("token=", 1)[1].split("&")[0] if "token=" in self.path else ""
        return (tok or q) == self.svc.token

    def do_GET(self):  # noqa: N802
        if not self._authed():
            return self._json({"ok": False, "error": "unauthorized"}, 401)
        path, _, qs = self.path.partition("?")
        if path == "/status":
            s = self.svc
            return self._json({"ok": True, "state": s.state, "whisper": s.whisper_ready.is_set(),
                               "whisper_model": s.cfg["whisper_model"], "wake": s.oww is not None,
                               "wake_models": s.cfg["wake_models"], "speaking": s.speaker.speaking,
                               "voice": Path(s.cfg["voice_model"]).name, "floor": round(s.floor),
                               "vad_thr": round(max(float(s.cfg["vad_min_rms"]),
                                                    s.floor * float(s.cfg["vad_factor"]))),
                               "wake_score": round(s.wake_score, 3), "wake_best": round(s.wake_best, 3),
                               "mic_rms": round(s.mic_rms), "levels": list(s.rms_hist),
                               "wake_heard": s.wake_heard, "wake_gate": round(s.wake_gate),
                               "mic_clipped": bool(s.mic_clipped_at and time.time() - s.mic_clipped_at < 30),
                               "wake_heard_age": round(time.time() - s.wake_heard_at, 1) if s.wake_heard_at else None,
                               "wake_best_age": round(time.time() - s.wake_best_at, 1) if s.wake_best_at else None,
                               "piper_error": s.speaker.load_error,
                               "tts": s.cfg.get("tts_engine"), "edge_voice": s.cfg.get("edge_voice"),
                               "voiceprint": {"ready": s.vp.ready, "error": s.vp.error,
                                              "enforce": bool(s.cfg.get("voiceprint_enforce")),
                                              "threshold": s.cfg.get("voiceprint_threshold"),
                                              "last_score": None if s.vp_score is None else round(s.vp_score, 3)},
                               "approve": {"ptt_checkable": s.ptt.ok, "ptt_error": s.ptt.error,
                                           "ptt_binding": s.cfg.get("ptt_binding"),
                                           "in_confirm": s.in_confirm,
                                           "min_score": max(float(s.cfg.get("voiceprint_threshold", 0.55)),
                                                            float(s.cfg.get("approve_min_score", 0.65)))}})
        if path == "/events":
            n = 0
            for part in qs.split("&"):
                if part.startswith("since="):
                    try:
                        n = int(part[6:])
                    except ValueError:
                        n = 0
            return self._json({"ok": True, "events": self.svc.events.since(n), "last": self.svc.events.n})
        return self._json({"ok": False, "error": "not found"}, 404)

    def do_POST(self):  # noqa: N802
        if not self._authed():
            return self._json({"ok": False, "error": "unauthorized"}, 401)
        n = int(self.headers.get("Content-Length") or 0)
        try:
            d = json.loads(self.rfile.read(n).decode() or "{}")
        except Exception:  # noqa: BLE001
            d = {}
        path = self.path.split("?")[0]
        s = self.svc
        if path == "/say":
            text = d.get("text", "")
            if d.get("wait"):
                job = s.speaker.say(text, wait=True)
                return self._json({"ok": not job["error"], "secs": round(job["secs"], 2), "error": job["error"]})
            s.speaker.say(text)
            return self._json({"ok": True})
        if path == "/listen":
            kw = {k: d[k] for k in ("max_s", "silence_s", "wait_start_s") if k in d}
            res = s.ask_mic("listen", timeout=float(d.get("max_s", 15)) + 40, **kw)
            return self._json({"ok": True, **(res or {})})
        if path == "/confirm":
            # retired on purpose: a spoken "yes" is not proof of anything. Approvals need
            # /approve (held push-to-talk key + "approve <code word>" + enrolled voice).
            return self._json({"ok": False, "answer": False, "text": "", "error":
                               "voice confirmations are disabled - use /approve"}, 410)
        if path == "/approve":
            q = str(d.get("question") or "Kash needs your approval.")
            code = " ".join(re.findall(r"[a-z]+", str(d.get("code") or "").lower()))
            if not code or len(code.split()) > 3:
                return self._json({"ok": False, "answer": False, "error":
                                   "code must be 1-3 plain lowercase words"}, 400)
            wait_key = float(d.get("wait_key_s") or s.cfg.get("approve_wait_key_s", 25))
            res = s.ask_mic("approve", timeout=float(d.get("timeout_s") or wait_key + 45),
                            question=q, code=code, wait_key_s=wait_key,
                            max_s=d.get("max_s", s.cfg.get("approve_max_s", 8)))
            res = res or {}
            if "error" in res and "answer" not in res:
                return self._json({"ok": False, "answer": False, "text": "", **res}, 504)
            return self._json({"ok": True, "answer": res.get("answer") is True,
                               "text": res.get("text") or "", "reason": res.get("reason") or "",
                               "code": code})
        if path == "/wake":
            return self._json(s.wake_now())
        if path == "/stop":
            s.barge.set()
            s.speaker.stop()
            threading.Thread(target=s.cancel_turn, daemon=True).start()
            return self._json({"ok": True})
        if path == "/ask":
            text = (d.get("text") or "").strip()
            if not text:
                return self._json({"ok": False, "error": "text required"}, 400)
            with s.lock:
                s.requests.append(Req("ask", text=text))
            return self._json({"ok": True, "queued": True})
        if path == "/state":
            if d.get("state"):
                s.set_state(str(d["state"]))
            return self._json({"ok": True, "state": s.state})
        return self._json({"ok": False, "error": "not found"}, 404)


def main():
    cfg = load_config()
    svc = VoiceService(cfg)
    Handler.svc = svc
    srv = ThreadingHTTPServer(("127.0.0.1", int(cfg["port"])), Handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    log(f"kashmoni voice service on 127.0.0.1:{cfg['port']} (token in {TOKEN_PATH})")
    try:
        svc._loop()
    except KeyboardInterrupt:
        pass
    finally:
        svc.stop.set()
        svc.mic.close()


if __name__ == "__main__":
    main()
