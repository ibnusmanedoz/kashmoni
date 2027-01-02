#!/usr/bin/env python3
"""Offline test of voice mode (the open session) and the wrong-voice refusal.

No mic, no models, no daemon: VoiceService._serve() is driven with stubbed
record / transcribe / voice_ok / speaker, and we check what it does.

Run:  python3 pc/voice/test_session.py
"""
import importlib.util
import json
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("km_voice", HERE / "km_voice.py")
km = importlib.util.module_from_spec(spec)
spec.loader.exec_module(km)

import numpy as np
# a loud clip (level ~0.25) so the "too quiet" guard does not drop it
AUDIO = (np.sin(np.arange(16000) / 8.0) * 8000).astype(np.int16)

FAILS = []


def check(name, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + name + (f"  {extra}" if extra and not cond else ""))
    if not cond:
        FAILS.append(name)


class FakeSpeaker:
    def __init__(self):
        self.said, self.dings, self.denies = [], 0, 0

    def say(self, text, wait=False, chime_first=False):
        self.said.append(text)
        return {"done": threading.Event(), "secs": 0.0, "error": None}

    def ding(self, wait=True):
        self.dings += 1
        return {"done": threading.Event()}

    def deny(self, text=None):
        self.denies += 1
        return {"done": threading.Event()}


class Engine:
    """A VoiceService with everything except the session logic stubbed out."""

    def __init__(self, cfg=None, said=None, ok=True):
        v = object.__new__(km.VoiceService)
        v.cfg = dict(km.DEFAULTS)
        v.cfg.update(cfg or {})
        v.events = km.Events()
        v.push = lambda kind, **kw: v.events.push(kind, **kw)
        v.set_state = lambda s: setattr(v, "state", s)
        v.speaker = FakeSpeaker()
        v.session = False
        v.session_last = 0.0
        v.session_nudges = 0
        v.session_turns = 0
        v.turn_active = False
        v.stop = threading.Event()
        v.lock = threading.Lock()
        v.requests = []
        v.turns = []
        v.send_turn = lambda text, followup=0, nudge=False: v.turns.append(("nudge" if nudge else text, followup))
        v.drain_mic = lambda *a, **k: None
        v.audio = __import__("numpy").zeros(0, dtype="int16")
        v.record = lambda **k: AUDIO
        v.transcribe = lambda a: (said or {}).pop(0) if said else ""
        v.voice_ok = lambda audio, why="", strict=False: ok
        v.daemon_busy = lambda: False
        v.pkeys = ["hey jarvis"]
        v.vp = type("VP", (), {"ready": True, "score": staticmethod(lambda a: 0.9)})()
        v.cancel_turn = lambda: None
        self.v = v

    def serve(self, kind, **kw):
        req = km.Req(kind, **kw)
        self.v._serve(req, None)
        time.sleep(0.15)
        return req

    def states(self, t):
        return [e for e in self.v.events.since(0) if e.get("type") == t]


def main():
    print("voice mode: 'I am done' ends the session")
    e = Engine(said=["what is the time", "I am done"])
    e.v.session = True
    e.v.session_last = time.time()
    e.v.session_turns = 2
    e.serve("followup", n=1)
    check("first answer answered in-session", e.v.turns and e.v.turns[0][0] == "what is the time", e.v.turns)
    check("answer flags it as a continuing conversation", e.v.turns[0][1] == 1, e.v.turns)
    e.v.requests.clear()
    sent_before = len(e.v.turns)
    e.serve("followup", n=2)
    check("session closed", e.v.session is False)
    check("sign-off spoken", any("I am done for now" in s for s in e.v.speaker.said), e.v.speaker.said)
    check("no agent turn for the sign-off", len(e.v.turns) == sent_before, e.v.turns)
    check("went idle", e.v.state == "idle", e.v.state)

    print("voice mode: a normal follow-up keeps the session open")
    e = Engine(said=["and tomorrow"])
    e.v.session = True
    e.v.session_last = time.time()
    e.serve("followup", n=1)
    check("session still open", e.v.session is True)
    check("turn sent to the agent", e.v.turns and e.v.turns[0][0] == "and tomorrow", e.v.turns)
    check("turn counted", e.v.session_turns == 1, e.v.session_turns)

    print("voice mode: quiet -> first nudge asks the agent for a suggested next step")
    e = Engine(said=[""])
    e.v.session = True
    e.v.session_last = time.time()
    e.v.session_last = time.time()
    e.serve("followup", n=1)
    check("agent asked for a suggestion", e.v.turns == [("nudge", 0)], e.v.turns)
    check("session still open", e.v.session is True)

    print("voice mode: quiet again -> spoken check-in, then it closes")
    e = Engine(said=["", "", ""])
    e.v.session = True
    e.v.session_last = time.time()
    e.v.session_last = time.time()
    e.v.session_nudges = 1
    e.serve("followup", n=1)
    check("check-in spoken", any("Are you still there" in s for s in e.v.speaker.said), e.v.speaker.said)
    check("follow-up re-armed", any(r.kind == "followup" for r in e.v.requests), e.v.requests)
    e.v.session_nudges = int(e.v.cfg["session_nudges"])
    e.serve("followup", n=1)
    check("closed after the last nudge", e.v.session is False)
    check("sign-off spoken", any("I am done for now" in s for s in e.v.speaker.said), e.v.speaker.said)

    print("voice mode: a long silence closes the session")
    e = Engine(said=[""])
    e.v.session = True
    e.v.session_last = time.time()
    e.v.session_last = time.time() - 1000
    e.serve("followup", n=1)
    check("closed on silence", e.v.session is False)
    check("no agent turn", e.v.turns == [], e.v.turns)

    print("wrong voice: the session ends right there")
    e = Engine(said=["open my bank account"])
    e.v.session = True
    e.v.session_last = time.time()
    e.v.vp = type("VP", (), {"ready": True, "score": staticmethod(lambda a: 0.18)})()   # a stranger
    e.v.voice_ok = lambda audio, why="", strict=False: km.VoiceService.voice_ok(e.v, audio, why, strict)
    e.serve("followup", n=1)
    check("refused, no turn sent", e.v.turns == [], e.v.turns)
    check("session closed", e.v.session is False)
    check("deny cue requested once", e.v.speaker.denies == 1, e.v.speaker.denies)
    check("no sign-off for a stranger", not any("I am done for now" in x for x in e.v.speaker.said), e.v.speaker.said)

    print("wrong voice: deny cue is requested (beep + 'You are an intruder.')")
    v = object.__new__(km.VoiceService)
    v.cfg = dict(km.DEFAULTS)
    v.speaker = FakeSpeaker()
    v.push = lambda *a, **k: None
    v.vp_score = None
    v.vp = type("VP", (), {"ready": False, "score": staticmethod(lambda a: None)})()
    check("no voiceprint yet: clip allowed through (not strict)", v.voice_ok(None, "wake") is True)
    check("no voiceprint yet: approval still refused (strict)", v.voice_ok(None, "approve", strict=True) is False)
    v.vp = type("VP", (), {"ready": True, "score": staticmethod(lambda a: 0.21)})()
    check("wrong voice refused", v.voice_ok(None, "wake") is False)
    check("deny called once", v.speaker.denies == 1, v.speaker.denies)
    v.vp = type("VP", (), {"ready": True, "score": staticmethod(lambda a: 0.81)})()
    check("Kash's voice allowed", v.voice_ok(None, "wake") is True)
    check("still only one deny", v.speaker.denies == 1, v.speaker.denies)

    print("the deny sentence")
    check("default sentence", km.DEFAULTS["deny_say"] == "You are an intruder.")
    sp = km.Speaker(dict(km.DEFAULTS))
    job = sp.deny()
    check("deny job carries the sentence", job["text"] == "You are an intruder.", job)
    check("deny job plays one beep", job.get("deny") == 1, job)

    print()
    if FAILS:
        print(f"{len(FAILS)} FAILED: " + ", ".join(FAILS))
        return 1
    print("all session tests passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
