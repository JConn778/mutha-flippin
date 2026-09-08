#!/usr/bin/env python3
"""Fill YOUR downloaded eBay bulk-listing template from ebay_staging.csv.

eBay's template columns are category-specific (the "C:" item-specific columns
change per category) and can only come from Seller Hub itself — Reports >
Upload > Get template > choose your category. This script never guesses that
schema; it reads your real downloaded template and fills whatever columns it
recognizes by name, leaving everything else exactly as eBay provided it.

    python3 scripts/ebay_export.py
    # download your category's template from Seller Hub, then:
    python3 scripts/ebay_map.py path/to/downloaded_template.csv
    # writes ebay_upload_ready.csv next to the template
"""
import csv
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STAGING = os.path.join(ROOT, "ebay_staging.csv")

# Candidate eBay header names (lowercased) each staging field might map to.
# Matched by substring so minor template wording differences still hit.
HEADER_CANDIDATES = {
    "SKU": ["custom label", "sku", "customlabel"],
    "Title": ["title"],
    "Description": ["description"],
    "Price": ["startprice", "buyitnowprice", "price"],
    "Quantity": ["quantity"],
    "Brand": ["c:brand", "brand"],
    "Size": ["c:size", "size"],
    "Color": ["c:color", "c:colour", "color", "colour"],
    "Material": ["c:material", "material"],
    "ConditionText": ["condition"],
}


def find_col(headers, candidates):
    low = {h.lower().strip(): h for h in headers}
    for cand in candidates:
        for h_low, h_orig in low.items():
            if cand in h_low:
                return h_orig
    return None


def main():
    if len(sys.argv) < 2:
        raise SystemExit("Usage: python3 scripts/ebay_map.py path/to/downloaded_template.csv")
    tmpl_path = sys.argv[1]
    if not os.path.exists(STAGING):
        raise SystemExit(f"{STAGING} not found — run scripts/ebay_export.py first.")

    with open(STAGING, newline="") as fh:
        staging = list(csv.DictReader(fh))
    if not staging:
        raise SystemExit("ebay_staging.csv has no rows.")

    with open(tmpl_path, newline="") as fh:
        reader = csv.reader(fh)
        header_rows = []
        for row in reader:
            header_rows.append(row)
            if row and row[0].strip().lower() in ("action", "*action"):
                break
        headers = header_rows[-1]

    mapping = {field: find_col(headers, cands) for field, cands in HEADER_CANDIDATES.items()}
    unmapped = [f for f, col in mapping.items() if col is None]

    out_rows = []
    for s in staging:
        row = {h: "" for h in headers}
        action_col = headers[0]
        row[action_col] = "Add"
        for field, col in mapping.items():
            if col:
                row[col] = s.get(field, "")
        out_rows.append(row)

    out_path = os.path.join(os.path.dirname(os.path.abspath(tmpl_path)), "ebay_upload_ready.csv")
    with open(out_path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=headers)
        w.writeheader()
        w.writerows(out_rows)

    print(f"Wrote {len(out_rows)} rows to {out_path}")
    print("Mapped columns: " + ", ".join(f"{f}->{c}" for f, c in mapping.items() if c))
    if unmapped:
        print("NOT auto-filled (not found in your template, or category-specific — fill manually): "
              + ", ".join(unmapped))
    print("\nSTILL REQUIRED before uploading:")
    print("  - PicURL / photo columns: eBay's bulk upload wants a hosted image URL, not a local")
    print("    file path. Upload photos via Seller Hub's image tool or your own host first.")
    print("  - Any remaining category-specific item-specific columns eBay's template requires.")


if __name__ == "__main__":
    main()
