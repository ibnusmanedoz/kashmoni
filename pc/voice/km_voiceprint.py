#!/usr/bin/env python3
"""Kash Moni voice print enrollment - simple button window, 10 blocks, cannot lose your reading.

How it works
  START READING   the microphone starts recording. Everything you read is kept in memory.
  NEXT BLOCK      you finished this block -> the next block is shown, block timer restarts.
  FINISH & SAVE   recording stops, the whole reading is cut into speech pieces with a VAD,
                  each piece is turned into a voice embedding, the average is saved to
                  ~/.kashmoni/voice/voiceprint.npz and the voiceprint check is switched on.

The audio is analysed only at the end (offline VAD), so nothing is lost or skipped while
you read: no live threshold, no auto-advance, no sound cues.

Errors are written to ~/.kashmoni/voice/voiceprint.log.
Run with:  ~/.local/share/kashmoni-voice/venv/bin/python ~/.kashmoni/voice/km_voiceprint.py
"""
import os
import queue
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
VOICE_DIR = Path.home() / ".kashmoni" / "voice"
CONFIG_PATH = VOICE_DIR / "config.json"
PRINT_PATH = VOICE_DIR / "voiceprint.npz"
MODEL_PATH = Path.home() / ".local" / "share" / "kashmoni-voice" / "models" / "campplus_sv_en.onnx"
PASSAGE_PATH = HERE / "enroll_passage.txt"
LOG_PATH = VOICE_DIR / "voiceprint.log"

SR = 16000
FRAME = 1280                 # 80 ms
DT = FRAME / SR
BLOCKS = 10                  # how many blocks to read
TARGET_S = 240.0             # speech seconds we aim for
MIN_SPEECH = 45.0            # below this nothing is saved
THRESHOLD = 0.55
WPM = 2.4                    # words per second (145 a minute) -> suggested block time

BG, CARD, LINE = "#11131a", "#1b1f2a", "#2a3140"
FG, DIM, GREEN, BLUE, GREY, RED = "#f4f6ff", "#93a0b8", "#2fbf71", "#3b82f6", "#39404f", "#e5484d"


def log(msg):
    try:
        with open(LOG_PATH, "a") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + str(msg).rstrip() + "\n")
    except Exception:
        pass


# --------------------------------------------------------------------- passage -> 10 blocks
def make_blocks(text, n=BLOCKS):
    """Split the passage into n blocks of about the same length, on sentence boundaries."""
    text = " ".join(text.split())
    sents, cur = [], ""
    for ch in text:
        cur += ch
        if ch in ".!?":
            sents.append(cur.strip())
            cur = ""
    if cur.strip():
        sents.append(cur.strip())
    words = sum(len(s.split()) for s in sents)
    target = words / float(n)
    blocks, cur, cnt = [], [], 0
    for i, s in enumerate(sents):
        w = len(s.split())
        left_blocks = n - len(blocks)
        if cur and (cnt + w > target * 1.12) and left_blocks > 1:
            blocks.append(" ".join(cur))
            cur, cnt = [], 0
        cur.append(s)
        cnt += w
    if cur:
        blocks.append(" ".join(cur))
    while len(blocks) > n:                     # merge the smallest neighbours
        i = min(range(len(blocks) - 1), key=lambda k: len(blocks[k]) + len(blocks[k + 1]))
        blocks[i:i + 2] = [blocks[i] + " " + blocks[i + 1]]
    return blocks


# --------------------------------------------------------------------- recording
def rec_cmd():
    return ["parec", "--raw", "--format=s16le", "--rate=16000", "--channels=1",
            "--latency-msec=40", "--client-name=kashmoni-enroll"]


class Recorder(threading.Thread):
    """Records the microphone until stopped. Keeps every frame; no analysis here."""

    def __init__(self, out):
        super().__init__(daemon=True)
        self.out = out
        self.frames = []
        self.error = None
        self.stop_evt = threading.Event()
        self.ready_evt = threading.Event()
        self.p = None

    def run(self):
        try:
            self.p = subprocess.Popen(rec_cmd(), stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL, bufsize=1 << 16)
        except Exception as e:                                   # parec missing
            self.error = f"could not start parec: {e}"
            log("recorder: " + self.error)
            self.out.put(("rec_error", self.error))
            return
        self.ready_evt.set()
        n, pending, last = FRAME * 2, b"", 0.0
        try:
            while not self.stop_evt.is_set():
                # a pipe hands back whatever is ready, so keep reading until one full
                # 80 ms frame is in hand (short reads were why older versions lost audio)
                while len(pending) < n and not self.stop_evt.is_set():
                    c = self.p.stdout.read(n - len(pending))
                    if not c:
                        break
                    pending += c
                if len(pending) < n:
                    if not self.stop_evt.is_set():
                        self.error = "the microphone stream stopped"
                        log("recorder: " + self.error)
                        self.out.put(("rec_error", self.error))
                    break
                b, pending = pending[:n], b""
                self.frames.append(b)
                now = time.time()
                if now - last >= 0.12:
                    last = now
                    a = np.frombuffer(b, dtype=np.int16).astype(np.float32)
                    rms = float(np.sqrt(np.mean(a * a)))
                    self.out.put(("level", rms))
                    self.out.put(("captured", len(self.frames) * DT))
        finally:
            self._kill()

    def _kill(self):
        try:
            if self.p and self.p.poll() is None:
                self.p.terminate()
                try:
                    self.p.wait(timeout=3)
                except Exception:
                    self.p.kill()
        except Exception:
            pass

    def stop(self):
        self.stop_evt.set()
        self.join(timeout=8)
        self._kill()
        return np.frombuffer(b"".join(self.frames), dtype=np.int16).copy()


# --------------------------------------------------------------------- offline analysis
def segment_speech(audio):
    """Cut a recording into speech pieces using levels only (offline, after the fact)."""
    info = {"seconds": len(audio) / SR, "noise": 0.0, "thr": 0.0, "active": 0}
    n = len(audio) // FRAME
    if n < 5:
        return [], info
    fr = audio[:n * FRAME].reshape(n, FRAME).astype(np.float32)
    rms = np.sqrt((fr * fr).mean(axis=1))
    # the quietest tenth of the frames is the room; cap it so continuous reading
    # does not make the threshold climb above your voice
    noise = min(float(np.percentile(rms, 10)), 320.0)
    peak = float(np.percentile(rms, 99))
    thr = max(190.0, noise * 2.5, peak * 0.07)
    info.update(noise=noise, thr=thr)
    active = rms > thr
    if not active.any():
        return [], info
    gap_f = int(round(0.70 / DT))
    min_f = int(round(0.90 / DT))
    max_f = int(round(14.0 / DT))
    # runs of active frames, bridging short gaps
    runs, start, miss = [], None, 0
    for i, a in enumerate(active):
        if a:
            if start is None:
                start = i
            miss = 0
        elif start is not None:
            miss += 1
            if miss > gap_f:
                runs.append((start, i - miss + 1))
                start, miss = None, 0
    if start is not None:
        runs.append((start, n - miss))
    pad = int(round(0.20 / DT))
    segs = []
    for a, b in runs:
        if b - a < min_f:
            continue
        a2, b2 = max(0, a - pad), min(n, b + pad)
        span = b2 - a2
        if span > max_f:
            parts = int(np.ceil(span / float(max_f)))
            step = span // parts
            for k in range(parts):
                s, e = a2 + k * step, (a2 + (k + 1) * step if k < parts - 1 else b2)
                segs.append(audio[s * FRAME:e * FRAME])
        else:
            segs.append(audio[a2 * FRAME:b2 * FRAME])
    info["active"] = sum(len(s) for s in segs) / SR
    return segs, info


class Embedder:
    def __init__(self, model=MODEL_PATH):
        if not Path(model).exists():
            raise RuntimeError(f"speaker model missing: {model}")
        import sherpa_onnx
        self.ex = sherpa_onnx.SpeakerEmbeddingExtractor(
            sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(model), num_threads=1, debug=False, provider="cpu"))

    def __call__(self, audio):
        st = self.ex.create_stream()
        st.accept_waveform(SR, audio.astype(np.float32) / 32768.0)
        st.input_finished()
        e = np.asarray(self.ex.compute(st), dtype=np.float32)
        nrm = float(np.linalg.norm(e))
        return e / (nrm + 1e-9) if nrm > 0 else None


def centroid(embs):
    c = np.mean(np.stack(embs), axis=0).astype(np.float32)
    return c / (float(np.linalg.norm(c)) + 1e-9)


def load_cfg():
    try:
        import json
        return json.loads(CONFIG_PATH.read_text())
    except Exception:
        return {}


def save_cfg(cfg):
    import json
    tmp = CONFIG_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cfg, indent=2))
    os.chmod(tmp, 0o600)
    tmp.replace(CONFIG_PATH)


def restart_voice():
    try:
        subprocess.run(["systemctl", "--user", "restart", "kashmoni-voice"],
                       capture_output=True, timeout=30)
    except Exception as e:
        log("restart_voice: " + str(e))


def analyse(audio, progress=lambda s: None):
    """audio -> dict with the voiceprint and all the numbers for the report."""
    progress("cutting your speech into pieces ...")
    segs, info = segment_speech(audio)
    log(f"analyse: recorded {info['seconds']:.0f}s, noise {info['noise']:.0f}, "
        f"thr {info['thr']:.0f}, {len(segs)} pieces, {info['active']:.0f}s speech")
    if not segs:
        return {"ok": False, "info": info, "reason": "no speech found in the recording"}
    progress("loading the speaker model ...")
    emb = Embedder()
    embs, sims, kept_s, rejected = [], [], 0.0, 0
    for i, s in enumerate(segs):
        progress(f"comparing piece {i + 1} of {len(segs)} ...")
        try:
            e = emb(s)
        except Exception as ex:
            log(f"embed failed on piece {i}: {ex}")
            continue
        if e is None:
            continue
        if len(embs) >= 3:
            sc = float(e @ centroid(embs))
            if sc < 0.30:                     # another voice / noise
                rejected += 1
                continue
            sims.append(sc)
        embs.append(e)
        kept_s += len(s) / SR
    if len(embs) < 5 or kept_s < 20:
        return {"ok": False, "info": info, "reason":
                f"only {kept_s:.0f} s of usable speech in {len(embs)} pieces (need about 45 s)"}
    c = centroid(embs)
    allsim = np.stack(embs) @ c
    mean_sim, worst = float(allsim.mean()), float(allsim.min())
    k = len(embs) // 2
    cross = float(centroid(embs[:k]) @ centroid(embs[k:])) if k >= 2 else mean_sim
    good = mean_sim >= 0.5
    return {"ok": True, "centroid": c, "segments": len(embs), "seconds": kept_s,
            "mean_sim": mean_sim, "worst": worst, "cross": cross, "rejected": rejected,
            "enforce": good, "info": info}


def save_print(res):
    np.savez(PRINT_PATH, centroid=res["centroid"], model=MODEL_PATH.name,
             segments=res["segments"], seconds=res["seconds"],
             mean_sim=res["mean_sim"], created=time.strftime("%Y-%m-%d %H:%M"))
    PRINT_PATH.chmod(0o600)
    cfg = load_cfg()
    cfg["voiceprint_threshold"] = THRESHOLD
    cfg["voiceprint_enforce"] = bool(res["enforce"])
    save_cfg(cfg)
    log(f"saved {PRINT_PATH}: {res['segments']} pieces, {res['seconds']:.0f}s, "
        f"mean {res['mean_sim']:.3f}, cross {res['cross']:.3f}, enforce {res['enforce']}")
    restart_voice()


# --------------------------------------------------------------------- the window
def main():
    import tkinter as tk
    from tkinter import messagebox

    root = tk.Tk()
    root.title("Kash Moni - voice print")
    root.configure(bg=BG)
    root.geometry("1120x760")
    root.minsize(900, 620)

    st = {"q": queue.Queue(), "rec": None, "block": 0, "block_t": None, "start_t": None,
          "saved": False, "busy": False, "level": 0.0, "captured": 0.0, "blocks": []}

    try:
        st["blocks"] = make_blocks(PASSAGE_PATH.read_text())
    except Exception as e:
        log("passage: " + str(e))
        st["blocks"] = ["The passage file enroll_passage.txt is missing."]
    log(f"window open: {len(st['blocks'])} blocks, "
        f"{[len(b.split()) for b in st['blocks']]} words")

    pad = dict(padx=28)
    tk.Label(root, text="KASH MONI  ·  VOICE PRINT", bg=BG, fg=DIM,
             font=("Sans", 11, "bold")).pack(anchor="w", pady=(18, 2), **pad)
    status = tk.Label(root, text="Press START READING when you are ready", bg=BG, fg=FG,
                      font=("Sans", 20, "bold"), anchor="w")
    status.pack(anchor="w", **pad)
    sub = tk.Label(root, text="Nothing is recorded until you press START READING.",
                   bg=BG, fg=DIM, font=("Sans", 12), anchor="w")
    sub.pack(anchor="w", pady=(2, 12), **pad)

    card = tk.Frame(root, bg=CARD, highlightbackground=LINE, highlightthickness=1)
    card.pack(fill="both", expand=True, **pad)
    head = tk.Frame(card, bg=CARD)
    head.pack(fill="x", padx=26, pady=(16, 4))
    block_lbl = tk.Label(head, text="", bg=CARD, fg=DIM, font=("Sans", 12, "bold"))
    block_lbl.pack(side="left")
    timer_lbl = tk.Label(head, text="", bg=CARD, fg=DIM, font=("Sans", 13))
    timer_lbl.pack(side="right")
    text_lbl = tk.Label(card, text="", bg=CARD, fg=FG, font=("Sans", 25), justify="left",
                        anchor="nw", wraplength=1000)
    text_lbl.pack(fill="both", expand=True, padx=26, pady=(6, 18))

    meter_row = tk.Frame(root, bg=BG)
    meter_row.pack(fill="x", **pad)
    meter = tk.Canvas(meter_row, height=10, bg=GREY, highlightthickness=0)
    meter.pack(side="left", fill="x", expand=True)
    mic_lbl = tk.Label(meter_row, text="mic: off", bg=BG, fg=DIM, font=("Sans", 11), width=22,
                       anchor="e")
    mic_lbl.pack(side="right")

    capbar = tk.Canvas(root, height=14, bg=GREY, highlightthickness=0)
    capbar.pack(fill="x", pady=(8, 4), **pad)
    cap_lbl = tk.Label(root, text=f"0 s of {TARGET_S:.0f} s of your speech captured",
                       bg=BG, fg=DIM, font=("Sans", 12), anchor="w")
    cap_lbl.pack(anchor="w", **pad)

    row = tk.Frame(root, bg=BG)
    row.pack(fill="x", pady=(14, 6), **pad)

    def mk_btn(label, bg, fg, cmd, size):
        b = tk.Button(row, text=label, command=cmd, bg=bg, fg=fg, activebackground=bg,
                      activeforeground=fg, relief="flat", font=("Sans", size, "bold"),
                      padx=22, pady=14, highlightthickness=0, bd=0, cursor="hand2",
                      disabledforeground="#5c6579")
        b.pack(side="left", padx=(0, 12))
        return b

    hint = tk.Label(root, text="", bg=BG, fg=DIM, font=("Sans", 11), anchor="w",
                    justify="left", wraplength=1040)
    hint.pack(anchor="w", pady=(0, 14), **pad)

    # ---------------------------------------------------------------- ui helpers
    import tkinter.font as tkfont

    def refit():
        """Pick the biggest font that shows the whole block, so no line is ever cut off."""
        body = st.get("body") or ""
        if not body:
            return
        w = text_lbl.winfo_width()
        h = text_lbl.winfo_height()
        avail_w = (w - 12) if w > 200 else 980
        avail_h = (h - 12) if h > 120 else 420
        for size in (25, 23, 21, 19, 17, 15, 13, 11):
            f = tkfont.Font(family="Sans", size=size)
            lines, cur = 0, ""
            for word in body.split():
                t = (cur + " " + word).strip()
                if f.measure(t) <= avail_w or not cur:
                    cur = t
                else:
                    lines += 1
                    cur = word
            lines += 1
            if lines * (f.metrics("linespace") + 5) <= avail_h:
                break
        text_lbl.config(font=("Sans", size), wraplength=avail_w)

    def show_block(i):
        i = i % len(st["blocks"])
        st["block"] = i
        body = st["blocks"][i]
        st["body"] = body
        text_lbl.config(text=body)
        st["suggest"] = max(3.0, len(body.split()) / WPM)
        block_lbl.config(text=f"BLOCK {i + 1} of {len(st['blocks'])}   ·   read this aloud")
        st["block_t"] = time.time() if st["start_t"] else None
        refit()

    def on_resize(_evt=None):
        if st.get("body"):
            refit()
    text_lbl.bind("<Configure>", lambda e: root.after(120, on_resize))

    def draw():
        w = max(1, capbar.winfo_width())
        capbar.delete("all")
        frac = min(1.0, st["captured"] / TARGET_S)
        if frac > 0:
            capbar.create_rectangle(0, 0, w * frac, 14, fill=GREEN, width=0)
        mw = max(1, meter.winfo_width())
        meter.delete("all")
        lv = min(1.0, max(0.0, (st["level"] - 60.0) / 2400.0))
        if st["rec"] and lv > 0.01:
            meter.create_rectangle(0, 0, mw * lv, 10,
                                   fill=GREEN if lv > 0.16 else BLUE, width=0)

    def set_buttons(recording, saved):
        b_start.config(state="disabled" if recording else "normal",
                       bg=GREY if recording else GREEN)
        b_next.config(state="normal" if recording else "disabled")
        b_save.config(state="normal" if (recording and not saved) else "disabled")

    def mmss(s):
        s = int(max(0, s))
        return f"{s // 60}:{s % 60:02d}"

    # ---------------------------------------------------------------- buttons
    def on_start():
        if st["rec"] is not None:
            return
        st["saved"], st["busy"] = False, False
        st["captured"], st["level"] = 0.0, 0.0
        rec = Recorder(st["q"])
        st["rec"], st["start_t"] = rec, time.time()
        rec.start()
        rec.ready_evt.wait(timeout=5)
        show_block(st["block"])
        status.config(text="● Reading now - the microphone is recording", fg=GREEN)
        sub.config(text="Read the block aloud. When you finish it press NEXT BLOCK. "
                       "Press FINISH & SAVE when you are done.")
        hint.config(text="Everything you read is kept, so nothing is lost if you read slower "
                         "or faster than the suggested time.")
        set_buttons(True, False)
        log("START pressed")

    def on_next():
        if st["rec"] is None or st["busy"]:
            return
        n = st["block"] + 1
        if n >= len(st["blocks"]):
            show_block(0)
            hint.config(text="You have read all the blocks and are back at block 1. "
                             "Press FINISH & SAVE to save, or keep reading.")
        else:
            show_block(n)
        log(f"NEXT pressed -> block {st['block'] + 1}, captured {st['captured']:.0f}s")

    def on_save():
        rec = st["rec"]
        if rec is None or st["busy"]:
            return
        if st["captured"] < 25:
            messagebox.showinfo("Not yet", f"Only {st['captured']:.0f} seconds recorded so far.\n\n"
                                           "Read a few more blocks, then press FINISH & SAVE.")
            return
        st["busy"] = True
        set_buttons(False, True)
        status.config(text="Stopping the microphone ...", fg=FG)
        root.update_idletasks()
        audio = rec.stop()
        st["rec"] = None
        st["start_t"] = None
        status.config(text="Analysing your reading ...", fg=FG)
        hint.config(text="")
        root.update_idletasks()

        def work():
            try:
                st["q"].put(("done", analyse(
                    audio, progress=lambda s: st["q"].put(("progress", s)))))
            except BaseException:
                log("analyse crashed: " + traceback.format_exc())
                st["q"].put(("done", {"ok": False, "info": {}, "reason": "internal error"}))
        threading.Thread(target=work, daemon=True).start()
        log(f"FINISH pressed: {len(audio) / SR:.0f}s of audio")

    def finish(res):
        st["busy"] = False
        if not res.get("ok"):
            status.config(text="Nothing saved", fg=RED)
            sub.config(text=str(res.get("reason", ""))[:160])
            hint.config(text="Read again and press FINISH & SAVE. If it says no speech was "
                             "found, check the mic meter moved while you read.")
            set_buttons(False, False)
            messagebox.showwarning("Not saved", str(res.get("reason", "unknown problem")))
            return
        try:
            save_print(res)
        except Exception as e:
            log("save failed: " + traceback.format_exc())
            status.config(text="Could not save", fg=RED)
            sub.config(text=str(e)[:160])
            messagebox.showerror("Not saved", f"Could not save the voice print:\n{e}")
            set_buttons(False, False)
            return
        st["saved"] = True
        st["captured"] = res["seconds"]
        draw()
        cap_lbl.config(text=f"{res['seconds']:.0f} s of your speech in {res['segments']} pieces")
        good = res["enforce"]
        status.config(text="Saved - voice print check is ON" if good
                      else "Saved, but the check is OFF", fg=GREEN if good else "#e0a030")
        sub.config(text="You can close this window.")
        hint.config(text=f"Saved to {PRINT_PATH}")
        msg = (f"Voice print saved.\n\n"
               f"Speech used: {res['seconds']:.0f} s in {res['segments']} pieces"
               + (f" ({res['rejected']} noise pieces ignored)" if res["rejected"] else "") +
               f"\nConsistency: {res['mean_sim']:.2f} (worst piece {res['worst']:.2f})"
               f"\nSelf check: {res['cross']:.2f}\n\n")
        msg += ("The check is ON: the assistant only obeys your voice for the wake word "
                "and yes/no answers." if good else
                "The check is OFF because the pieces did not agree strongly enough "
                "(need 0.50). Try again in a quieter room, close to the microphone.")
        messagebox.showinfo("Voice print", msg)
        set_buttons(False, True)

    def on_close():
        if st["rec"] is not None and not st["saved"]:
            if not messagebox.askokcancel("Close", "Nothing has been saved yet. Close anyway?"):
                return
            try:
                st["rec"].stop()
            except Exception:
                pass
            st["rec"] = None
        root.destroy()

    b_start = mk_btn("▶   START READING", GREEN, "#0b2b1b", on_start, 20)
    b_next = mk_btn("NEXT BLOCK  ▶", BLUE, "#ffffff", on_next, 15)
    b_save = mk_btn("FINISH & SAVE", "#2b3240", FG, on_save, 15)
    b_quit = mk_btn("Close", "#20242f", DIM, on_close, 11)

    root.protocol("WM_DELETE_WINDOW", on_close)
    show_block(0)
    set_buttons(False, False)
    hint.config(text="Press START READING, read the block aloud, press NEXT BLOCK when you "
                     "finish it. After about 4 minutes of reading press FINISH & SAVE.")
    status.config(text="Press START READING when you are ready")

    # ---------------------------------------------------------------- pump + timers
    def pump():
        try:
            while True:
                kind, val = st["q"].get_nowait()
                if kind == "level":
                    st["level"] = val
                    mic_lbl.config(text=f"mic level {val:4.0f}", fg=GREEN if val > 400 else DIM)
                elif kind == "captured":
                    st["captured"] = val
                    cap_lbl.config(text=f"{val:.0f} s of {TARGET_S:.0f} s captured  "
                                        f"({min(100, int(100 * val / TARGET_S))}%)")
                elif kind == "rec_error":
                    if st["rec"] is not None:
                        st["rec"] = None
                        st["start_t"] = None
                        set_buttons(False, False)
                        status.config(text="Microphone problem", fg=RED)
                        sub.config(text=str(val)[:160])
                        messagebox.showerror("Microphone", f"The recording stopped:\n{val}")
                elif kind == "progress":
                    status.config(text=str(val), fg=FG)
                elif kind == "done":
                    finish(val)
        except queue.Empty:
            pass
        except Exception:
            log("pump: " + traceback.format_exc())
        root.after(100, pump)

    def tick():
        try:
            if st["rec"] is not None and st["block_t"]:
                el = time.time() - st["block_t"]
                over = "   (you can move on)" if el > st["suggest"] * 1.5 else ""
                timer_lbl.config(text=f"this block {mmss(el)}  /  about {mmss(st['suggest'])}"
                                      f"{over}")
            elif st["rec"] is None:
                timer_lbl.config(text="")
            draw()
        except Exception:
            log("tick: " + traceback.format_exc())
        root.after(200, tick)

    root.after(100, pump)
    root.after(200, tick)
    root.after(350, refit)
    root.mainloop()
    log("window closed")


if __name__ == "__main__":
    try:
        main()
    except BaseException:
        log("FATAL: " + traceback.format_exc())
        raise
