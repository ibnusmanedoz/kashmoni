#!/usr/bin/env python3
"""
Kash Moni AI - spend report from the usage log
===============================================
The app POSTs every model call to the helper's `usage` action, which appends one
JSON line to ~/.kashmoni/usage.jsonl. This script reads that file and prints a
table, so you can see what Kash Moni costs per day / per model / per build
without opening the Spending panel by hand.

    python3 tools/usage_report.py                 # last 14 days, per day
    python3 tools/usage_report.py --days 30
    python3 tools/usage_report.py --by model
    python3 tools/usage_report.py --by version
    python3 tools/usage_report.py --ngn 1600      # also show naira
    python3 tools/usage_report.py --file ~/.kashmoni/usage.jsonl

No extra packages. Python 3.8+.
"""
import argparse
import json
import sys
from pathlib import Path

DEFAULT_FILE = Path.home() / ".kashmoni" / "usage.jsonl"


def load(paths):
    rows = []
    for p in paths:
        try:
            with open(p, encoding="utf-8", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        r = json.loads(line)
                    except Exception:
                        continue
                    if isinstance(r, dict):
                        rows.append(r)
        except FileNotFoundError:
            continue
    return rows


def num(v, cast=int):
    try:
        return cast(v or 0)
    except Exception:
        return cast(0)


def bucket(rows, key):
    """key: 'day' | 'model' | 'version' | 'month'"""
    out = {}
    for r in rows:
        ts = str(r.get("ts") or "")
        day = ts[:10] or "unknown"
        if key == "day":
            k = day
        elif key == "month":
            k = day[:7]
        elif key == "version":
            k = str(r.get("v") or "(none)")
        else:
            k = str(r.get("model") or "(unknown)").split("/")[-1]
        b = out.setdefault(k, {"cost": 0.0, "in": 0, "out": 0, "cached": 0, "calls": 0})
        b["cost"] += num(r.get("cost"), float)
        b["in"] += num(r.get("in"))
        b["out"] += num(r.get("out"))
        b["cached"] += num(r.get("cached"))
        b["calls"] += 1
    return out


def fmt_tok(n):
    if n >= 1_000_000:
        return f"{n / 1_000_000:.2f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}k"
    return str(n)


def show(title, table, ngn, ascending=False):
    keys = sorted(table) if ascending else sorted(table, key=lambda k: -table[k]["cost"])
    head = f"{'':<20}{'calls':>7}{'in':>9}{'out':>9}{'cached':>9}{'cost $':>11}"
    if ngn:
        head += f"{'naira':>13}"
    print(f"\n{title}")
    print(head)
    print("-" * len(head))
    tot = {"cost": 0.0, "in": 0, "out": 0, "cached": 0, "calls": 0}
    for k in keys:
        b = table[k]
        for f in tot:
            tot[f] += b[f]
        line = f"{k[:19]:<20}{b['calls']:>7}{fmt_tok(b['in']):>9}{fmt_tok(b['out']):>9}{fmt_tok(b['cached']):>9}{b['cost']:>11.4f}"
        if ngn:
            line += f"  ₦{b['cost'] * ngn:>10,.0f}"
        print(line)
    print("-" * len(head))
    tail = f"{'TOTAL':<20}{tot['calls']:>7}{fmt_tok(tot['in']):>9}{fmt_tok(tot['out']):>9}{fmt_tok(tot['cached']):>9}{tot['cost']:>11.4f}"
    if ngn:
        tail += f"  ₦{tot['cost'] * ngn:>10,.0f}"
    print(tail)


def main():
    ap = argparse.ArgumentParser(description="Kash Moni AI spend report")
    ap.add_argument("--file", default=str(DEFAULT_FILE))
    ap.add_argument("--days", type=int, default=14, help="how many days back to include (0 = all)")
    ap.add_argument("--by", choices=["day", "month", "model", "version", "all"], default="day")
    ap.add_argument("--ngn", type=float, default=0, help="naira per dollar, e.g. 1600")
    a = ap.parse_args()

    p = Path(a.file).expanduser()
    # the rotated file holds the older records; read both
    rows = load([p.with_name(p.stem + ".1" + p.suffix), p])
    if not rows:
        print(f"No usage records in {p} yet.\n"
              "They appear once the helper is running and Kash Moni makes a model call.")
        return 0

    rows.sort(key=lambda r: str(r.get("ts") or ""))
    if a.days:
        days = sorted({str(r.get("ts") or "")[:10] for r in rows})
        cutoff = days[-a.days] if len(days) > a.days else days[0]
        rows = [r for r in rows if str(r.get("ts") or "")[:10] >= cutoff]

    if a.by in ("day", "all"):
        show("per day", bucket(rows, "day"), a.ngn, ascending=True)
    if a.by in ("model", "all"):
        show("per model", bucket(rows, "model"), a.ngn)
    if a.by == "month":
        show("per month", bucket(rows, "month"), a.ngn, ascending=True)
    if a.by == "version":
        show("per app / extension version", bucket(rows, "version"), a.ngn)
    return 0


if __name__ == "__main__":
    sys.exit(main())
