#!/usr/bin/env python3
"""Kash Moni voice waveform - a small always-on-top pill that shows what the voice
service (km_voice.py on :8790) is doing.

  idle                          -> a still, dim line (NO redraws, ~0% CPU)
  listening / thinking / speaking / asking permission -> animated waveform, max 30 fps

It also prints its own + the voice service's CPU and RAM in the corner, so the
cost of the animation is visible. Stdlib only (tkinter + urllib): run it with the
system python3, not the whisper venv.

Usage:  python3 km_wave.py [--stats-file PATH] [--no-window]
"""
import json
import math
import os
import sys
import time
import tkinter as tk
import urllib.request
from pathlib import Path

HOME = Path.home()
STATE = HOME / ".kashmoni" / "voice"
URL = "http://127.0.0.1:8790"
TOKEN = (STATE / "token").read_text().strip() if (STATE / "token").exists() else ""

FPS = 30                      # hard cap
FRAME_MS = 1000 // FPS        # 33 ms
POLL_ANIM_MS = 150            # how often /status is read while animating
POLL_IDLE_MS = 600            # ... and while idle (just to notice the next wake)
IDLE_HIDE_S = 4.0             # fade to the still frame after this long in idle

W, H = 340, 78                # pill size
BARS = 30
COLS = {                      # bar colour per state
    "idle": "#3a4a5c", "starting": "#3a4a5c",
    "listening": "#3fd0c9", "thinking": "#7b8cff",
    "speaking": "#5be07a", "confirm": "#ffb454", "asking": "#ffb454",
}
BG = "#0d1117"
TEXT = "#7b8794"

CLK = os.sysconf("SC_CLK_TCK")
PAGE = os.sysconf("SC_PAGE_SIZE")


def proc_usage(pid, prev=None, now=None):
    """CPU% and RSS (MB) of a pid, or (0.0, 0.0) when it is gone."""
    try:
        f = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        cpu_s = (int(f[11]) + int(f[12])) / CLK
        rss = int(f[21]) * PAGE / 1048576.0
    except Exception:
        return 0.0, 0.0, None
    pct = 0.0
    if prev is not None and now is not None:
        dt = max(0.05, now - prev[0])
        pct = max(0.0, (cpu_s - prev[1]) / dt * 100.0)
    return pct, rss, (now or time.time(), cpu_s)


def find_voice_pid():
    for p in Path("/proc").iterdir():
        if not p.name.isdigit():
            continue
        try:
            cmd = (p / "cmdline").read_bytes().decode("utf-8", "replace")
        except Exception:
            continue
        if "km_voice.py" in cmd:
            return int(p.name)
    return None


def fetch_status(timeout=0.8):
    try:
        req = urllib.request.Request(URL + "/status", headers={"X-KM-Token": TOKEN})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except Exception:
        return None


class Wave:
    def __init__(self, root, stats_file=None):
        self.root = root
        self.stats_file = stats_file
        self.state = "idle"
        self.status = {}
        self.level = 0.0            # 0..1 smoothed mic level
        self.energy = 0.0           # 0..1 smoothed animation energy
        self.bars = [0.0] * BARS
        self.phase = 0.0
        self.t0 = time.time()
        self.last_frame = 0.0
        self.last_anim = 0.0
        self.next_poll = 0.0
        self.animating = False
        self.pid = os.getpid()
        self.voice_pid = find_voice_pid()
        self.me_prev = None
        self.voice_prev = None
        self.me = (0.0, 0.0)
        self.voice = (0.0, 0.0)
        self.next_stats = 0.0
        self.prev_state_for_stats = None

        root.title("Kash Moni voice")
        root.overrideredirect(True)
        root.attributes("-topmost", True)
        try:
            root.attributes("-alpha", 0.93)
        except Exception:
            pass
        sw = root.winfo_screenwidth()
        sh = root.winfo_screenheight()
        x, y = sw - W - 24, sh - H - 56
        root.geometry(f"{W}x{H}+{x}+{y}")
        root.configure(bg=BG)
        self.cv = tk.Canvas(root, width=W, height=H, bg=BG, highlightthickness=0)
        self.cv.pack()
        self.bar_ids = [self.cv.create_rectangle(0, 0, 0, 0, fill=COLS["idle"], width=0) for _ in range(BARS)]
        self.txt = self.cv.create_text(10, H - 12, anchor="w", fill=TEXT,
                                       font=("DejaVu Sans Mono", 8), text="")
        self.state_txt = self.cv.create_text(W - 10, 12, anchor="e", fill=TEXT,
                                             font=("DejaVu Sans Mono", 8), text="idle")
        for w in (self.cv,):
            w.bind("<ButtonPress-1>", self.drag_start)
            w.bind("<B1-Motion>", self.drag_move)
            w.bind("<Button-3>", lambda e: self.root.destroy())
        self.drag = (0, 0)
        self.draw(force=True)
        self.root.after(50, self.tick)

    # -- window drag
    def drag_start(self, e):
        self.drag = (e.x_root - self.root.winfo_x(), e.y_root - self.root.winfo_y())

    def drag_move(self, e):
        self.root.geometry(f"+{e.x_root - self.drag[0]}+{e.y_root - self.drag[1]}")

    # -- data
    def poll(self, now):
        self.next_poll = now + POLL_ANIM_MS / 1000.0
        st = fetch_status()
        if st:
            self.status = st
            s = str(st.get("state") or "idle")
            if st.get("speaking") and s in ("thinking", "listening", "idle"):
                s = "speaking"
            self.state = s
            lv = float(st.get("mic_rms") or 0)
            # mic rms ~250 in a quiet room, >1500 for speech near the laptop
            self.level = max(self.level * 0.5, min(1.0, max(0.0, (lv - 250.0) / 1800.0)))

    def stats(self, now):
        """CPU and RAM of this widget and of the voice service."""
        if now < self.next_stats:
            return
        self.next_stats = now + 1.0
        pct, rss, self.me_prev = proc_usage(self.pid, self.me_prev, now)
        self.me = (pct, rss)
        if self.voice_pid is None:
            self.voice_pid = find_voice_pid()
        if self.voice_pid:
            pct, rss, self.voice_prev = proc_usage(self.voice_pid, self.voice_prev, now)
            self.voice = (pct, rss)
        if self.stats_file:
            try:
                with open(self.stats_file, "a") as fh:
                    fh.write(json.dumps({
                        "t": round(now, 2), "state": self.state, "animating": self.animating,
                        "wave_cpu_pct": round(self.me[0], 2), "wave_rss_mb": round(self.me[1], 1),
                        "voice_cpu_pct": round(self.voice[0], 2), "voice_rss_mb": round(self.voice[1], 1),
                    }) + "\n")
            except Exception:
                pass

    def active(self):
        return self.state in ("listening", "thinking", "speaking", "confirm", "asking")

    # -- animation
    def step(self, dt):
        """Advance the bars one frame. Returns True when something moved."""
        if not self.active():
            self.energy = max(0.0, self.energy - dt * 4.0)
            self.level = max(0.0, self.level - dt * 5.0)
            if self.energy < 0.01 and any(b > 0.01 for b in self.bars):
                self.bars = [0.0] * BARS
                return True
            return False
        self.energy = min(1.0, self.energy + dt * 6.0)
        self.phase += dt * (5.0 if self.state == "thinking" else 9.0)
        if self.state == "listening":
            target = self.level
            self.bars = self.bars[1:] + [target]
        else:
            # thinking: slow travelling swell; speaking / asking: lively speech-like wobble
            amp = 1.0 if self.state == "speaking" else 0.75
            speeds = (2.6, 4.3, 6.1) if self.state == "speaking" else (1.4, 2.3)
            new = []
            for i in range(BARS):
                v = 0.0
                for k, sp in enumerate(speeds):
                    v += (0.5 + 0.5 * math.sin(self.phase * sp * (1 + 0.13 * k) - i * 0.55 + k))
                v = v / len(speeds)
                # taper the ends so it looks like a waveform, not a block
                edge = 1.0 - abs((i - (BARS - 1) / 2) / ((BARS - 1) / 2)) ** 2
                new.append(max(0.05, amp * self.energy * (0.12 + 0.88 * v) * (0.35 + 0.65 * edge)))
            self.bars = new
        return True

    def draw(self, force=False):
        col = COLS.get(self.state, COLS["idle"])
        cy = 34
        maxh = 24
        gap = (W - 30) / BARS
        bw = max(2.0, gap * 0.55)
        for i, b in enumerate(self.bars):
            h = 1.5 + maxh * min(1.0, b)
            x0 = 15 + i * gap
            self.cv.coords(self.bar_ids[i], x0, cy - h, x0 + bw, cy + h)
            self.cv.itemconfig(self.bar_ids[i], fill=col)
        self.cv.itemconfig(self.state_txt, text=self.state, fill=col if self.state != "idle" else TEXT)
        self.cv.itemconfig(self.txt, text=f"wave {self.me[0]:.1f}% {self.me[1]:.0f}MB | voice {self.voice[0]:.1f}% {self.voice[1]:.0f}MB")

    # -- loop
    def tick(self):
        now = time.time()
        if now >= self.next_poll:
            self.poll(now)
        if self.active():
            if now - self.last_frame >= 1.0 / FPS - 0.002:      # the 30 fps cap
                dt = min(0.2, now - (self.last_anim or now))
                self.last_anim = now
                self.step(dt)
                self.stats(now)
                self.draw()
                self.last_frame = now
            delay = FRAME_MS
        else:
            if self.animating or self.energy > 0.01:            # settle to the still frame, then stop
                self.step(0.05)
                self.draw(force=True)
            self.stats(now)
            delay = POLL_IDLE_MS
        self.animating = self.active()
        self.root.after(delay, self.tick)


def main():
    args = sys.argv[1:]
    stats_file = None
    if "--stats-file" in args:
        stats_file = args[args.index("--stats-file") + 1]
    root = tk.Tk()
    Wave(root, stats_file)
    root.mainloop()


if __name__ == "__main__":
    main()
