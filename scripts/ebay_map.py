#!/usr/bin/env python3
"""Fill YOUR downloaded eBay bulk-listing template from ebay_staging.csv.

eBay's template columns are category-specific (the "C:" item-specific columns
change per category) and can only come from Seller Hub itself — Reports >
Upload > Get template > choose your category. This script never guesses that
schema; it reads your real downloaded template and fills whatever columns it
recognizes by name, leaving everything else exactly as eBay provided it.

    python3 scripts/ebay_export.py
    # download your category's template from Seller Hub, then:
    python3 scripts/ebay_map.py path/to/downloaded_template.csv [--photo-base-url URL]
    # writes ebay_upload_ready.csv next to the template

eBay's bulk CSV path cannot use local photos at all — every PicURL must already
be a live, public HTTPS URL (eBay will not mix self-hosted with eBay-hosted
images, and multiple photos per listing are pipe-separated). If you've hosted
your `work/` photos somewhere public under their original filenames, pass
--photo-base-url and this script builds the PicURL column for you, e.g.:

    python3 scripts/ebay_map.py template.csv --photo-base-url https://mysite.com/photos/

  (IMG_5352.jpg at that base -> https://mysite.com/photos/IMG_5352.jpg). Without
  it, PicURL is left blank, same as before.
"""
import csv
import os
import sys
from urllib.parse import urljoin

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
    "PicURL": ["picurl", "pictureurl", "images"],
}


def find_col(headers, candidates):
    low = {h.lower().strip(): h for h in headers}
    for cand in candidates:
        for h_low, h_orig in low.items():
            if cand in h_low:
                return h_orig
    return None


def build_picurl(photos_field, base_url):
    """'work/IMG_5352.jpg; work/IMG_5353.jpg' -> pipe-separated public URLs,
    matching eBay's required PicURL format (one or more, '|'-joined)."""
    if not base_url or not photos_field:
        return ""
    names = [os.path.basename(p.strip()) for p in photos_field.split(";") if p.strip()]
    return "|".join(urljoin(base_url if base_url.endswith("/") else base_url + "/", n) for n in names)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--photo-base-url")]
    base_url = None
    for a in sys.argv[1:]:
        if a.startswith("--photo-base-url="):
            base_url = a.split("=", 1)[1]
        elif a == "--photo-base-url":
            base_url = sys.argv[sys.argv.index(a) + 1]
            args = [x for x in args if x != base_url]
    if len(args) < 1:
        raise SystemExit("Usage: python3 scripts/ebay_map.py path/to/downloaded_template.csv [--photo-base-url URL]")
    tmpl_path = args[0]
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
            if not col:
                continue
            if field == "PicURL":
                row[col] = build_picurl(s.get("Photos", ""), base_url)
            else:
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
    if base_url:
        print(f"  - PicURL was built from --photo-base-url {base_url} — VERIFY a couple of those")
        print("    URLs actually load in an incognito browser tab before uploading. eBay's bulk")
        print("    tool cannot use local files at all, hosted or not accessible = failed rows.")
    else:
        print("  - PicURL: still blank. eBay's bulk CSV path cannot use local photos under any")
        print("    circumstance — every image must already be a live, public HTTPS URL (their own")
        print("    EPS upload API for this is being retired Sept 30, 2026). Host your work/ photos")
        print("    somewhere public, then re-run with --photo-base-url https://your-host/path/")
    print("  - Category / any remaining category-specific item-specific columns.")


if __name__ == "__main__":
    main()
