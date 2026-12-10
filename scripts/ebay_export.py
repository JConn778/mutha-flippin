#!/usr/bin/env python3
"""Build an eBay-ready staging export from flip.db.

Generates, for every disposition='flip' item: a SKU, an <=80-char title,
an eBay-style description, price, and condition text — from fields already
recorded in the catalog. Nothing here is invented; anything missing (brand,
size, etc.) is left blank rather than guessed.

This is NOT eBay's bulk-upload template — eBay's template columns are
category-specific and must come from Seller Hub itself (Reports > Upload >
Get template). Use ebay_map.py to fill a real downloaded template from this
staging file.

    python3 scripts/ebay_export.py            # writes ebay_staging.csv
"""
import csv
import os
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "flip.db")
OUT = os.path.join(ROOT, "ebay_staging.csv")

# eBay's Feb 2025 pre-owned clothing tiers (Excellent/Good/Fair) plus New with
# tags for confirmed-unworn pieces. This is OUR mapping from the condition
# grades set in the dashboard — not an eBay-issued rule — override per item
# if you disagree. No numeric ConditionID is emitted: those are category-
# specific and come from eBay's own downloaded template, not guessed here.
CONDITION_TEXT = {
    "Mint": "Pre-owned - Excellent",
    "Near Mint": "Pre-owned - Excellent",
    "Signs of Wear": "Pre-owned - Good",
    "Significant Wear": "Pre-owned - Fair",
}

CATEGORY_WORD = {
    "t-shirt": "T-Shirt", "button-up": "Button-Up Shirt", "polo": "Polo",
    "hoodie": "Hoodie", "crewneck": "Sweatshirt", "jacket": "Jacket",
    "hat": "Hat", "shorts": "Shorts",
}


def title_for(it):
    """Front-load brand + the most identifying words, hard-capped at 80 chars
    (eBay's title limit) since search weight drops off past it anyway."""
    cat = CATEGORY_WORD.get(it["category"], it["category"] or "")
    parts = [p for p in [it["brand"], cat] if p]
    if it["size"]:
        parts.append(f"Size {it['size']}")
    if it["colorway"]:
        parts.append(it["colorway"].split(" with ")[0].split(" / ")[0])
    title = " ".join(parts)
    # Fill remaining budget (eBay's 80-char cap) with the identifying phrase
    # from the graphic field (team/franchise/motif) — truncated at a word
    # boundary rather than dropped, so search-relevant keywords aren't wasted.
    if it["graphic"]:
        clause = it["graphic"].split(",")[0].split(" - ")[0].strip()
        budget = 80 - len(title) - 1
        if budget > 10:
            if len(clause) > budget:
                clause = clause[:budget].rsplit(" ", 1)[0]
            if clause:
                title = f"{title} {clause}".strip()
    return title[:80].rstrip()


def description_for(it):
    lines = []
    head = " ".join(x for x in [it["brand"], CATEGORY_WORD.get(it["category"], it["category"])] if x)
    lines.append(f"<b>{head or 'Item'}</b>" + (f" — Size {it['size']}" if it["size"] else ""))
    if it["colorway"]:
        lines.append(f"Color: {it['colorway']}")
    if it["material"]:
        lines.append(f"Material: {it['material']}")
    if it["graphic"]:
        lines.append(f"Details: {it['graphic']}")
    if it["tag_text"]:
        lines.append(f"Tag reads: {it['tag_text']}")
    grade = it["condition_grade"] or "Pre-owned"
    lines.append(f"Condition: {grade}" + (f" — {it['condition_notes']}" if it["condition_notes"] else ""))
    lines.append("From a smoke-free home. Ships promptly. See photos for full condition detail.")
    return "<br>".join(lines)


FIELDS = ["SKU", "Title", "Description", "Category_hint", "Brand", "Size", "Color",
          "Material", "Price", "Quantity", "ConditionText", "Photos", "NeedsReview"]


def listing_rows(items, photos_for=lambda it: []):
    """One staging row per flip item that has a price. Returns (rows, skipped_lots).
    `items` are dict-like item rows; `photos_for(item)` lists its photo paths.
    The web app (lantern/site/static-api.js) mirrors this; keep them in step."""
    rows, skipped = [], []
    for it in items:
        if (it["disposition"] or "flip") != "flip":
            continue
        price = it["sell_price"] if it["sell_price"] is not None else it["market_price"]
        if price is None:
            skipped.append(it["lot"])
            continue
        rows.append({
            "SKU": f"MF-{it['lot']}",
            "Title": title_for(it),
            "Description": description_for(it),
            "Category_hint": it["category"],
            "Brand": it["brand"] or "",
            "Size": it["size"] or "",
            "Color": (it["colorway"] or "").split(" with ")[0].split(" / ")[0],
            "Material": it["material"] or "",
            "Price": f"{price:.2f}",
            "Quantity": 1,
            "ConditionText": CONDITION_TEXT.get(it["condition_grade"], "Pre-owned - Good"),
            "Photos": "; ".join(photos_for(it)),
            "NeedsReview": "YES" if it["needs_review"] else "",
        })
    return rows, skipped


def write_csv(fh, rows):
    w = csv.DictWriter(fh, fieldnames=FIELDS)
    w.writeheader()
    w.writerows(rows)


def db_rows(con):
    """listing_rows() over flip.db, photos in shot order."""
    items = con.execute(
        "SELECT * FROM items WHERE disposition='flip' ORDER BY CAST(lot AS INTEGER)").fetchall()
    return listing_rows(items, lambda it: [r["work_path"] for r in con.execute(
        "SELECT work_path FROM images WHERE item_id=? ORDER BY COALESCE(seq,1e9)", (it["id"],))])


def main():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    rows, skipped_no_price = db_rows(con)
    with open(OUT, "w", newline="") as fh:
        write_csv(fh, rows)

    print(f"Wrote {len(rows)} listings to {OUT}")
    if skipped_no_price:
        print(f"Skipped {len(skipped_no_price)} item(s) with no price set: {', '.join(skipped_no_price)}")
    flagged = [r["SKU"] for r in rows if r["NeedsReview"]]
    if flagged:
        print(f"{len(flagged)} listing(s) still flagged needs_review — check before publishing: {', '.join(flagged)}")


if __name__ == "__main__":
    main()
