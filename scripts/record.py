#!/usr/bin/env python3
"""Record identified items. Reads a JSON list on stdin, one object per item.

    [{"lot":"001","category":"t-shirt","brand":"?","size":"XL",
      "cost_price":4.99,"cost_source":"Goodwill tag",
      "images":{"IMG_5352":"overhead","IMG_5353":"tag-price"},
      "confidence":"medium","needs_review":1,"tag_text":"..."}]

Re-running with the same lot replaces that item, so a batch can be corrected
without duplicating rows.
"""
import json
import os
import sqlite3
import sys

DB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "flip.db")

FIELDS = ("lot", "category", "brand", "size", "colorway", "material", "graphic",
          "tag_text", "est_era", "condition_notes", "confidence", "needs_review",
          "cost_price", "cost_source", "priority", "off_list")

# Categories in the flip lot. The user named six; crewneck is added because
# several sweatshirts here have no hood and would otherwise be miscategorised.
# Anything outside this (shorts, other bottoms) is recorded with off_list = 1.
ON_LIST = ("t-shirt", "button-up", "polo", "jacket", "hoodie", "hat", "crewneck")


def main():
    items = json.load(sys.stdin)
    db = sqlite3.connect(DB)
    db.execute("PRAGMA foreign_keys = ON")
    written = 0
    orphans = []

    for it in items:
        lot = it["lot"]
        old = db.execute("SELECT id FROM items WHERE lot = ?", (lot,)).fetchone()
        if old:
            db.execute("UPDATE images SET item_id = NULL, shot_type = NULL WHERE item_id = ?", (old[0],))
            db.execute("DELETE FROM items WHERE id = ?", (old[0],))

        vals = [it.get(f) for f in FIELDS]
        cur = db.execute(
            "INSERT INTO items (%s, identified_at) VALUES (%s, CURRENT_TIMESTAMP)"
            % (", ".join(FIELDS), ", ".join("?" * len(FIELDS))), vals)
        item_id = cur.lastrowid

        for stem, shot in it.get("images", {}).items():
            n = db.execute(
                "UPDATE images SET item_id = ?, shot_type = ? WHERE orig_name LIKE ?",
                (item_id, shot, stem.split(".")[0] + ".%")).rowcount
            if n != 1:
                orphans.append("%s -> %s (matched %d rows)" % (lot, stem, n))
        written += 1

    db.commit()

    total, assigned = db.execute(
        "SELECT COUNT(*), COUNT(item_id) FROM images").fetchone()
    print("wrote %d items | images assigned %d/%d (%d left)"
          % (written, assigned, total, total - assigned))
    if orphans:
        print("PROBLEM, image did not match exactly one row:")
        for o in orphans:
            print("  " + o)
        sys.exit(1)


if __name__ == "__main__":
    main()
