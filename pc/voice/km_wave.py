#!/usr/bin/env python3
"""Kash Moni voice waveform - a full-screen overlay (click-through) that shows what the
voice service (km_voice.py on :8790) is doing.

  idle                          -> fully transparent (alpha 0) and no redraws, ~0% CPU
  listening / thinking / speaking / asking permission -> the screen dims and a wide
                                   waveform draws across the middle, max 30 fps

Mouse clicks pass straight through it (empty X input shape), so the desktop and other
windows stay usable while it is up. It also prints its own + the voice service's CPU
and RAM in the bottom-left corner, so the cost of the animation is visible.
Stdlib + python-xlib (optional, for click-through): run it with the system python3,
not the whisper venv.

Usage:  python3 km_wave.py [--stats-file PATH]
Stop:   helper Settings > Voice overlay off, or: pkill -f km_wave.py
Exit:   right-click / drag no longer work on purpose (the overlay is click-through), so
        it is dismissed by stopping it or turning off its autostart entry.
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

W, H = 340, 78                # (kept for the no-window fallback) pill size
BARS = 44
ALPHA = 0.90                  # overlay opacity while the voice is busy (0 = invisible)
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


def click_through(*win_ids):
    """Give the X windows an empty input shape so the mouse clicks pass through them."""
    ok = False
    try:
        from Xlib import display
        from Xlib.ext import shape
        d = display.Display()
        screen_root = d.screen().root.id
        for wid in win_ids:
            if not wid:
                continue
            try:
                # Tk's winfo_id is the inner window; the real top-level frame is its parent,
                # so clear the input shape on the whole chain up to (not incl.) the X root.
                w = d.create_resource_object("window", wid)
                for _ in range(6):
                    w.shape_rectangles(shape.SO.Set, shape.SK.Input, 0, 0, 0, [])
                    ok = True
                    tree = w.query_tree()
                    p = tree.parent if tree else None
                    if p is None or p.id == screen_root or p.id == w.id:
                        break
                    w = p
            except Exception:
                pass
        d.sync()
        d.close()
    except Exception:
        ok = False
    return ok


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
        self.click_tried = False
        self.alpha = 0.0

        root.title("Kash Moni voice")
        root.overrideredirect(True)
        root.attributes("-topmost", True)
        sw = root.winfo_screenwidth()
        sh = root.winfo_screenheight()
        self.sw, self.sh = sw, sh
        self.alpha = 0.0
        try:
            root.attributes("-alpha", 0.0)          # hidden until the voice is busy
        except Exception:
            pass
        root.geometry(f"{sw}x{sh}+0+0")             # the whole screen
        root.configure(bg=BG)
        self.cv = tk.Canvas(root, width=sw, height=sh, bg=BG, highlightthickness=0)
        self.cv.pack()
        self.bar_ids = [self.cv.create_rectangle(0, 0, 0, 0, fill=COLS["idle"], width=0) for _ in range(BARS)]
        self.txt = self.cv.create_text(28, sh - 26, anchor="w", fill=TEXT,
                                       font=("DejaVu Sans Mono", 11), text="")
        self.state_txt = self.cv.create_text(sw // 2, int(sh * 0.5 - sh * 0.17 - 54), anchor="center", fill=TEXT,
                                             font=("DejaVu Sans Mono", 18, "bold"), text="idle")
        self.cv.bind("<ButtonPress-1>", self.drag_start)
        self.cv.bind("<B1-Motion>", self.drag_move)
        self.drag = (0, 0)
        self.draw(force=True)
        root.update_idletasks()
        root.after(150, self.apply_click_through)
        root.bind("<Map>", lambda e: root.after(60, self.apply_click_through))
        self.root.after(50, self.tick)

    def set_alpha(self, v):
        """Tk only honours -alpha once the window is mapped, so call this after Map."""
        self.alpha = max(0.0, min(1.0, v))
        try:
            self.root.attributes("-alpha", round(self.alpha, 3))
        except Exception:
            pass

    def apply_click_through(self):
        """Let every click fall through to the window underneath (the overlay takes no input)."""
        if self.click_tried:
            return
        self.click_tried = True
        try:
            ids = [self.root.winfo_id()] + [c.winfo_id() for c in self.root.winfo_children()]
            click_through(*ids)
        except Exception:
            pass
        self.set_alpha(self.alpha)          # re-apply: the initial pre-map value is ignored by Tk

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
            if rss <= 0.0:                  # the voice service was restarted: look it up again
                self.voice_pid = find_voice_pid()
                self.voice_prev = None
                pct, rss = 0.0, 0.0
                if self.voice_pid:
                    pct, rss, self.voice_prev = proc_usage(self.voice_pid, None, now)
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
        sw, sh = self.sw, self.sh
        cy = sh // 2
        maxh = sh * 0.17                       # the waveform is a third of the screen tall
        margin = sw * 0.05
        gap = (sw - 2 * margin) / BARS
        bw = max(4.0, gap * 0.55)
        for i, b in enumerate(self.bars):
            h = 1.5 + maxh * min(1.0, b)
            x0 = margin + i * gap
            self.cv.coords(self.bar_ids[i], x0, cy - h, x0 + bw, cy + h)
            self.cv.itemconfig(self.bar_ids[i], fill=col)
        self.cv.itemconfig(self.state_txt, text=self.state.upper(), fill=col if self.state != "idle" else TEXT)
        self.cv.itemconfig(self.txt, text=f"wave {self.me[0]:.1f}% {self.me[1]:.0f}MB | voice {self.voice[0]:.1f}% {self.voice[1]:.0f}MB")

    # -- loop
    def tick(self):
        now = time.time()
        if now >= self.next_poll:
            self.poll(now)
        busy = self.active()
        if busy:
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
        # fade the whole overlay in while busy and out again to invisible when idle
        target = ALPHA if busy else 0.0
        if abs(self.alpha - target) > 0.004:
            a = self.alpha + (target - self.alpha) * 0.35
            self.set_alpha(target if abs(a - target) <= 0.004 else a)
            delay = min(delay, 20)
        self.animating = busy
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
