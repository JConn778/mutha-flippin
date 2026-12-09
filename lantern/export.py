#!/usr/bin/env python3
"""Export flip.db to lantern/site/data.json for the static showcase.

Uses the dashboard server's own payload builder (scripts/app.py: all_items), so
the static page gets exactly the item shape the real dashboard reads. Then it:

  * swaps every photo for one category illustration (photos aren't in git and
    contain personal content), keeping only the photo count;
  * drops photo file names, capture times and hashes;
  * runs the text through REDACT so location hints don't leave the repo.

Stdlib only, no network, read-only on flip.db, deterministic output.
"""
import json
import os
import re
import sqlite3
import sys
sys.dont_write_bytecode = True  # importing scripts/app.py must not leave __pycache__ behind

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import app  # noqa: E402  (scripts/app.py; main() is guarded, nothing starts)

OUT = os.path.join(ROOT, "lantern", "site", "data.json")
ILLUSTRATED = {"t-shirt", "button-up", "polo", "hoodie", "crewneck", "jacket", "hat", "shorts"}

# (pattern, replacement) applied to every string in the export.
REDACT = [
    (re.compile(r"\bSLC\s+(sales\s+)?tax", re.I), r"local \1tax"),
]


def clean(v):
    if isinstance(v, str):
        for pat, rep in REDACT:
            v = pat.sub(rep, v)
        return v
    if isinstance(v, list):
        return [clean(x) for x in v]
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items()}
    return v


def placeholder(it):
    cat = it.get("category") if it.get("category") in ILLUSTRATED else "other"
    return [{"id": -it["id"], "orig_name": "illustration (real photos stay offline)",
             "work_path": "img/%s.svg" % cat, "shot_type": "illustration", "seq": 0}]


def main():
    con = sqlite3.connect("file:%s?mode=ro" % app.DB, uri=True)
    con.row_factory = sqlite3.Row
    items = app.all_items(con)
    stamps = [con.execute(q).fetchone()[0] for q in (
        "SELECT MAX(identified_at) FROM items",
        "SELECT MAX(recorded_at) FROM comps",
        "SELECT MAX(created_at) FROM price_signals")]
    con.close()

    drop = {"identified_at", "created_at"}
    out = []
    for it in items:
        it = {k: v for k, v in it.items() if k not in drop}
        it["photo_count"] = len(it["images"])
        it["images"] = placeholder(it)
        out.append(clean(it))

    flip = [i for i in out if (i.get("disposition") or "flip") == "flip"]
    total = lambda rows, f: round(sum((f(i) or 0) for i in rows), 2)
    summary = {
        "pieces": len(out),
        "flip": len(flip),
        "kept": sum(1 for i in out if i.get("disposition") == "kept"),
        "returned": sum(1 for i in out if i.get("disposition") == "returned"),
        "paid_flip": total(flip, lambda i: i.get("cost_price")),
        "market_flip": total(flip, lambda i: i.get("market_price")),
        "comps": sum(len(i["comps"]) for i in out),
        "signals": sum(len(i["signals"]) for i in out),
        "photos": sum(i["photo_count"] for i in out),
        "categories": sorted({i["category"] for i in out if i.get("category")}),
        "data_updated": (max(s for s in stamps if s) or "")[:10],
    }
    summary["est_profit_flip"] = round(
        total(flip, lambda i: i.get("sell_price") if i.get("sell_price") is not None
              else i.get("market_price")) - summary["paid_flip"], 2)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump({"summary": summary, "items": out}, fh, indent=1, sort_keys=True)
        fh.write("\n")
    print("wrote %s (%d items)" % (os.path.relpath(OUT, ROOT), len(out)))


if __name__ == "__main__":
    main()
