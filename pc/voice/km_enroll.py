#!/usr/bin/env python3
"""Kash Moni voiceprint enrollment.

Trains "it is really Kash talking": read the passage on screen aloud for about five
minutes, the script chops your speech into short segments, turns each one into a voice
embedding (sherpa-onnx CAM++ speaker model, 512 numbers) and stores the average in
~/.kashmoni/voice/voiceprint.npz. From then on km_voice.py only obeys that voice for the
wake word, the follow-up window and yes/no confirmations.

Run with the voice venv python:
  ~/.local/share/kashmoni-voice/venv/bin/python ~/.kashmoni/voice/km_enroll.py

Options:
  --seconds 240       how much speech to collect (default 240 s = 4 min; the passage is ~5)
  --passage FILE      another text to read (default enroll_passage.txt next to this script)
  --threshold 0.55    cosine similarity needed to count as the enrolled voice
  --test              just record a few seconds and print the score against the saved print
  --off               turn the voiceprint check off again (answers anybody)
  --status            show whether a voiceprint is saved and whether it is enforced
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
VOICE_DIR = Path.home() / ".kashmoni" / "voice"
CONFIG_PATH = VOICE_DIR / "config.json"
PRINT_PATH = VOICE_DIR / "voiceprint.npz"
MODEL_PATH = Path.home() / ".local" / "share" / "kashmoni-voice" / "models" / "campplus_sv_en.onnx"
PASSAGE_PATH = HERE / "enroll_passage.txt"

SR = 16000
FRAME = 1280          # 80 ms
DT = FRAME / SR
MAX_SEG_S = 14.0
MIN_SEG_S = 0.8
SIL_END_S = 0.55


def load_cfg():
    try:
        return json.loads(CONFIG_PATH.read_text())
    except Exception:  # noqa: BLE001
        return {}


def save_cfg(cfg):
    CONFIG_PATH.write_text(json.dumps(cfg, indent=2) + "\n")


def restart_voice():
    try:
        r = subprocess.run(["systemctl", "--user", "restart", "kashmoni-voice"],
                           capture_output=True, text=True, timeout=20)
        if r.returncode == 0:
            print("voice service restarted - it now uses the new voiceprint.")
        else:
            print("could not restart kashmoni-voice automatically:",
                  (r.stderr or r.stdout).strip()[:200])
            print("run:  systemctl --user restart kashmoni-voice")
    except Exception as e:  # noqa: BLE001
        print("could not restart kashmoni-voice:", e)
        print("run:  systemctl --user restart kashmoni-voice")


# ------------------------------------------------------------------ audio in
def mic_frames():
    """Raw 16 kHz mono frames straight from PulseAudio/PipeWire via parec."""
    p = subprocess.Popen(
        ["parec", "--raw", "--format=s16le", "--rate=16000", "--channels=1",
         "--latency-msec=40", "--client-name=kashmoni-enroll"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        while True:
            b = p.stdout.read(FRAME * 2)
            if len(b) < FRAME * 2:
                break
            yield np.frombuffer(b, dtype=np.int16)
    finally:
        try:
            p.terminate()
            p.wait(timeout=3)
        except Exception:  # noqa: BLE001
            pass


class Embedder:
    def __init__(self, model=MODEL_PATH):
        if not Path(model).exists():
            sys.exit(f"speaker model missing: {model}")
        import sherpa_onnx
        self.ex = sherpa_onnx.SpeakerEmbeddingExtractor(
            sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(model), num_threads=1, debug=False, provider="cpu"))

    def __call__(self, audio):
        st = self.ex.create_stream()
        st.accept_waveform(SR, audio.astype(np.float32) / 32768.0)
        st.input_finished()
        e = np.asarray(self.ex.compute(st), dtype=np.float32)
        n = float(np.linalg.norm(e))
        return e / (n + 1e-9) if n > 0 else None


def centroid(embs):
    c = np.mean(np.stack(embs), axis=0).astype(np.float32)
    return c / (float(np.linalg.norm(c)) + 1e-9)


# ------------------------------------------------------------------ show the passage
def passage_chunks(text, max_words=30):
    paras = [p.strip().replace("\n", " ") for p in text.split("\n\n") if p.strip()]
    chunks = []
    for p in paras:
        words = p.split()
        if len(words) <= max_words:
            chunks.append(p)
            continue
        cur = []
        for w in words:
            cur.append(w)
            if len(cur) >= max_words and w[-1] in ".!?":
                chunks.append(" ".join(cur))
                cur = []
        if cur:
            chunks.append(" ".join(cur))
    return chunks


def show_chunk(chunks, i, done_s, total_s):
    text = chunks[i % len(chunks)]
    mins, secs = divmod(int(max(0, total_s - done_s)), 60)
    print("\n" + "─" * 72)
    print(f"  [{i + 1}/{len(chunks)}]   {done_s:5.0f} s of {total_s:.0f} s read   ~{mins}:{secs:02d} to go")
    print("─" * 72)
    print(text)
    print("─" * 72, flush=True)


def record_utterance(embed, max_s=8.0, need_s=0.9):
    """One short phrase (for the test): wait for speech, stop after a pause."""
    buf, started, silent, speech = [], False, 0.0, 0.0
    t0 = time.time()
    for f in mic_frames():
        rms = float(np.sqrt(np.mean(f.astype(np.float32) ** 2)))
        if rms > 300.0:
            started = True
            silent = 0.0
            speech += DT
            buf.append(f)
        elif started:
            silent += DT
            buf.append(f)
            if silent >= 0.8:
                break
        if time.time() - t0 > max_s + 12 or speech > max_s:
            break
    if not buf:
        return None
    return embed(np.concatenate(buf))


# ------------------------------------------------------------------ main flows
def enroll(a):
    text = Path(a.passage).read_text() if Path(a.passage).exists() else PASSAGE_PATH.read_text()
    chunks = passage_chunks(text)
    emb = Embedder()
    threshold = float(a.threshold)
    print(__doc__.split("Options:")[0].strip())
    print(f"\n  Target: {a.seconds:.0f} seconds of your speech.  Model: {MODEL_PATH.name}")
    print("  Read each block aloud in your normal voice, at a normal speed.")
    print("  Keep the room quiet; the next block appears when you finish the last one.")
    print("  Stop at any time with Ctrl+C (anything already read is kept).\n")
    show_chunk(chunks, 0, 0.0, a.seconds)

    embs, sims = [], []
    total, rejected, segs = 0.0, 0, 0
    ci = 0
    chunk_words = len(chunks[0].split())
    chunk_speech = 0.0
    floor = 220.0
    seg, seg_speech, silent, in_speech = [], 0.0, 0.0, False
    t_start = time.time()

    def flush_segment():
        nonlocal seg, seg_speech, rejected, segs, total, ci, chunk_speech, chunk_words
        audio, secs = seg, seg_speech
        seg, seg_speech = [], 0.0
        if secs < MIN_SEG_S:
            return
        e = emb(audio)
        if e is None:
            return
        if embs:
            c = centroid(embs)
            s = float(e @ c)
            if s < 0.35:
                rejected += 1
                return                      # another voice / noise: keep it out of the print
            sims.append(s)
        embs.append(e)
        segs += 1
        total += secs
        chunk_speech += secs
        expected = max(2.0, chunk_words / 2.4)      # ~145 words per minute
        if chunk_speech >= 0.72 * expected and total < a.seconds:
            ci += 1
            chunk_speech = 0.0
            chunk_words = len(chunks[ci % len(chunks)].split())
            show_chunk(chunks, ci, total, a.seconds)
        print(f"  ... {total:5.1f} s captured in {segs} segment(s)"
              f"{f', {rejected} outlier(s) dropped' if rejected else ''}", flush=True)

    try:
        for f in mic_frames():
            rms = float(np.sqrt(np.mean(f.astype(np.float32) ** 2)))
            loud = rms > max(280.0, floor * 3.0)
            if not in_speech or not loud:
                floor = max(120.0, min(floor * 0.997 + rms * 0.003, 3000.0))
            if loud:
                in_speech = True
                silent = 0.0
                seg.append(f)
                seg_speech += DT
            elif in_speech:
                silent += DT
                seg.append(f)
            if seg and (silent >= SIL_END_S or seg_speech >= MAX_SEG_S):
                in_speech = False
                flush_segment()
            if total >= a.seconds:
                break
    except KeyboardInterrupt:
        if seg:
            flush_segment()
        print("\n  stopped early.")
    print(f"\n  captured {total:.0f} s of speech in {segs} segments ({time.time() - t_start:.0f} s elapsed)")

    if len(embs) < 5 or total < 45:
        sys.exit("  Not enough speech for a voiceprint (need about 60 s or more). Nothing saved.")

    c = centroid(embs)
    all_sim = np.stack(embs) @ c
    print(f"  consistency: mean {all_sim.mean():.3f}, worst {all_sim.min():.3f}"
          "   (above ~0.5 is a clear, single voice)")

    # a fresh sentence, not part of the training set, as an honest check
    print("\n  Last step: say one short sentence in your own words, e.g.")
    print("     \"This is my voice and I am the one talking to you.\"\n", flush=True)
    e = record_utterance(emb)
    score = float(e @ c) if e is not None else None
    if score is None:
        print("  (heard nothing - skipping the check)")
    else:
        print(f"  check score: {score:.3f}  (threshold {threshold:.2f}) -> "
              + ("recognised" if score >= threshold else "NOT recognised"))

    good = all_sim.mean() >= 0.5 and (score is None or score >= threshold)
    np.savez(PRINT_PATH, centroid=c, model=MODEL_PATH.name, segments=segs,
             seconds=total, mean_sim=float(all_sim.mean()), created=time.strftime("%Y-%m-%d %H:%M"))
    PRINT_PATH.chmod(0o600)
    print(f"\n  voiceprint saved: {PRINT_PATH}  ({len(c)} numbers, {segs} segments, {total:.0f} s)")

    cfg = load_cfg()
    cfg["voiceprint_threshold"] = threshold
    cfg["voiceprint_enforce"] = bool(good)
    save_cfg(cfg)
    if good:
        print("  voiceprint check is ON: the assistant will only obey your voice.")
    else:
        print("  voiceprint saved but NOT enforced yet (consistency or check score too low).")
        print("  Try again in a quieter room, or run with a lower --threshold (e.g. 0.45).")
    restart_voice()


def test(a):
    cfg = load_cfg()
    if not PRINT_PATH.exists():
        sys.exit("no voiceprint saved yet - run without --test first")
    d = np.load(PRINT_PATH)
    c = d["centroid"]
    emb = Embedder()
    thr = float(cfg.get("voiceprint_threshold", a.threshold))
    print("Say a short sentence (you have about 8 seconds)...", flush=True)
    e = record_utterance(emb)
    if e is None:
        sys.exit("heard nothing")
    s = float(e @ c)
    print(f"score {s:.3f} vs threshold {thr:.2f}: "
          + ("recognised as Kash" if s >= thr else "NOT recognised"))
    print(f"(enforce is {'ON' if cfg.get('voiceprint_enforce') else 'OFF'}; print from {d['created'] if 'created' in d else '?'})")


def main():
    ap = argparse.ArgumentParser(description="Kash Moni voiceprint enrollment",
                                 formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    ap.add_argument("--seconds", type=float, default=240.0)
    ap.add_argument("--passage", default=str(PASSAGE_PATH))
    ap.add_argument("--threshold", type=float, default=0.55)
    ap.add_argument("--test", action="store_true")
    ap.add_argument("--off", action="store_true")
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args()
    cfg = load_cfg()
    if a.test:
        test(a)
    elif a.off:
        cfg["voiceprint_enforce"] = False
        save_cfg(cfg)
        print("voiceprint check is OFF: the assistant answers any voice again.")
        restart_voice()
    elif a.status:
        print("voiceprint file:", PRINT_PATH, "(exists)" if PRINT_PATH.exists() else "(missing)")
        if PRINT_PATH.exists():
            d = np.load(PRINT_PATH)
            print("  created", str(d["created"]), "| segments", int(d["segments"]),
                  "| seconds", round(float(d["seconds"])), "| consistency", round(float(d["mean_sim"]), 3))
        print("enforce:", bool(cfg.get("voiceprint_enforce")), "| threshold:", cfg.get("voiceprint_threshold", 0.55))
        print("model:", cfg.get("voiceprint_model", str(MODEL_PATH)))
    else:
        enroll(a)


if __name__ == "__main__":
    main()
