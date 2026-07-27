#!/usr/bin/env python3
"""Normalize the photo dump in inbox/ and load it into flip.db.

Converts every photo (HEIC included) to a downscaled JPEG in work/, recovers
each shot's capture time, orders the whole album, and proposes item groupings
from the gaps between consecutive shots.

    python3 scripts/ingest.py              # ingest + show gap analysis
    python3 scripts/ingest.py --gap 75     # commit groupings at a threshold
"""

import argparse
import hashlib
import os
import re
import sqlite3
import subprocess
import sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INBOX = os.path.join(ROOT, "inbox")
WORK = os.path.join(ROOT, "work")
DB = os.path.join(ROOT, "flip.db")
SCHEMA = os.path.join(ROOT, "scripts", "schema.sql")

EXTS = (".heic", ".heif", ".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp")
MAX_EDGE = 1600  # keeps tag lettering legible while cutting file size ~10x


def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def exif_time(path):
    """DateTimeOriginal via Pillow. Works for JPEG/PNG/TIFF, not HEIC."""
    try:
        from PIL import Image

        with Image.open(path) as im:
            raw = getattr(im, "_getexif", lambda: None)() or {}
        for tag in (36867, 36868, 306):  # DateTimeOriginal, Digitized, DateTime
            val = raw.get(tag)
            if val:
                return datetime.strptime(str(val).strip(), "%Y:%m:%d %H:%M:%S")
    except Exception:
        pass
    return None


def spotlight_time(path):
    """Spotlight surfaces EXIF creation date for HEIC without extra deps."""
    out = sh(["mdls", "-raw", "-name", "kMDItemContentCreationDate", path]).stdout.strip()
    if not out or out == "(null)":
        return None
    try:
        return datetime.strptime(out[:19], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def capture_time(path):
    for fn, source in ((exif_time, "exif"), (spotlight_time, "spotlight")):
        got = fn(path)
        if got:
            return got, source
    return datetime.fromtimestamp(os.path.getmtime(path)), "mtime"


def normalize(src, dest):
    """HEIC/whatever -> JPEG, capped at MAX_EDGE on the long side."""
    dims = sh(["sips", "-g", "pixelWidth", "-g", "pixelHeight", src]).stdout
    nums = [int(n) for n in re.findall(r"pixel(?:Width|Height):\s*(\d+)", dims)]
    cmd = ["sips", "-s", "format", "jpeg", "-s", "formatOptions", "80"]
    if nums and max(nums) > MAX_EDGE:
        cmd += ["-Z", str(MAX_EDGE)]
    cmd += [src, "--out", dest]
    return sh(cmd).returncode == 0


def name_key(name):
    """IMG_1234.HEIC -> 1234, so filenames order correctly as a tiebreaker."""
    digits = re.findall(r"(\d+)", name)
    return int(digits[-1]) if digits else 0


def cluster(gaps, threshold):
    """Split the ordered album wherever the gap exceeds threshold seconds."""
    groups, current = [], []
    for idx, gap in enumerate(gaps):
        if current and gap is not None and gap > threshold:
            groups.append(current)
            current = []
        current.append(idx)
    if current:
        groups.append(current)
    return groups


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gap", type=int, help="commit groupings at this gap threshold (seconds)")
    args = ap.parse_args()

    files = sorted(f for f in os.listdir(INBOX) if f.lower().endswith(EXTS))
    if not files:
        sys.exit("inbox/ is empty — drop the photos in there first.")

    db = sqlite3.connect(DB)
    with open(SCHEMA) as fh:
        db.executescript(fh.read())

    print("Reading %d files from inbox/ ..." % len(files))
    rows, failed = [], []
    for name in files:
        src = os.path.join(INBOX, name)
        when, source = capture_time(src)
        dest_name = os.path.splitext(name)[0] + ".jpg"
        dest = os.path.join(WORK, dest_name)
        if not os.path.exists(dest) and not normalize(src, dest):
            failed.append(name)
            continue
        rows.append(
            {
                "orig_name": name,
                "work_path": os.path.join("work", dest_name),
                "capture_time": when,
                "time_source": source,
                "sha256": sha256(src),
            }
        )

    rows.sort(key=lambda r: (r["capture_time"], name_key(r["orig_name"])))

    prev = None
    for i, r in enumerate(rows):
        r["seq"] = i
        r["gap_seconds"] = None if prev is None else int((r["capture_time"] - prev).total_seconds())
        prev = r["capture_time"]

    db.executemany(
        """INSERT INTO images (orig_name, work_path, capture_time, time_source, seq, gap_seconds, sha256)
           VALUES (:orig_name, :work_path, :capture_time, :time_source, :seq, :gap_seconds, :sha256)
           ON CONFLICT(orig_name) DO UPDATE SET
             work_path=excluded.work_path, capture_time=excluded.capture_time,
             time_source=excluded.time_source, seq=excluded.seq,
             gap_seconds=excluded.gap_seconds, sha256=excluded.sha256""",
        [dict(r, capture_time=r["capture_time"].isoformat(sep=" ")) for r in rows],
    )
    db.commit()

    print("Loaded %d images." % len(rows))
    if failed:
        print("Could not convert: %s" % ", ".join(failed))

    sources = {}
    for r in rows:
        sources[r["time_source"]] = sources.get(r["time_source"], 0) + 1
    print("Timestamp sources: %s" % sources)

    dupes = db.execute(
        "SELECT sha256, COUNT(*) c, GROUP_CONCAT(orig_name, ' ') n"
        " FROM images GROUP BY sha256 HAVING c > 1"
    ).fetchall()
    for _, c, n in dupes:
        print("Duplicate (%dx): %s" % (c, n))

    gaps = [r["gap_seconds"] for r in rows]
    real = sorted(g for g in gaps if g is not None)
    if real:
        def pct(p):
            return real[min(len(real) - 1, int(len(real) * p))]
        print("\nGap percentiles (s): p50=%d p75=%d p90=%d p95=%d max=%d"
              % (pct(0.50), pct(0.75), pct(0.90), pct(0.95), real[-1]))

    print("\nthreshold  items  sizes(min/median/max)  singletons")
    for t in (20, 30, 45, 60, 75, 90, 120, 180, 300):
        g = cluster(gaps, t)
        sizes = sorted(len(x) for x in g)
        print("%9d  %5d  %d/%d/%d%18d"
              % (t, len(g), sizes[0], sizes[len(sizes) // 2], sizes[-1],
                 sum(1 for s in sizes if s == 1)))

    if args.gap:
        groups = cluster(gaps, args.gap)
        ids = [r for r in db.execute("SELECT id FROM images ORDER BY seq").fetchall()]
        db.execute("DELETE FROM clusters")
        db.executemany(
            "INSERT INTO clusters (cluster_no, image_id) VALUES (?, ?)",
            [(n + 1, ids[i][0]) for n, grp in enumerate(groups) for i in grp],
        )
        db.commit()
        print("\nCommitted %d proposed groups at gap=%ds." % (len(groups), args.gap))

    db.close()


if __name__ == "__main__":
    main()
