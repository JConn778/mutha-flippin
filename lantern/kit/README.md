# Mutha-Flippin kit

Catalog a thrift haul from phone photos, price every piece against cited resale
comps, and export eBay listings. These are the same scripts behind the
Mutha-Flippin showcase. You run them on your own computer, and Claude (Claude Code,
or any Claude that can read files and run commands) does the identifying and the
research.

Needs Python 3. Nothing to install for the dashboard. `ingest.py` uses the macOS
tools `sips` and `mdls` to convert HEIC photos and read capture times. On other
systems, convert the photos to JPEG first, then change `normalize()` and
`spotlight_time()` in `scripts/ingest.py` to use something you have, such as
Pillow.

## Setup

```
mkdir my-haul && cd my-haul
unzip mutha-flippin-kit.zip && mv mutha-flippin-kit/* . && rmdir mutha-flippin-kit
mkdir inbox              # put every photo from the haul in here
```

For each piece, take one overhead shot, then close-ups of the brand tag, size tag
and fiber tag. Shoot one piece at a time, without gaps in the middle, so the time
between photos shows where one piece ends and the next starts.

## The pipeline

1. **Load the photos.** `python3 scripts/ingest.py` makes downscaled copies in
   `work/`, puts the photos in shot order and prints a table of how many pieces you
   get at different time gaps. Pick the gap that matches how many pieces you shot,
   then run `python3 scripts/ingest.py --gap 75`, using your number in place of 75.
   This creates `flip.db` from `scripts/schema.sql`.
2. **Identify each piece.** Ask Claude to look at each group's photos and write
   down what the tags say: brand, size, fiber content, RN number, country of
   origin, graphic, era and condition. Then have it feed the results to
   `scripts/record.py` as JSON (the format is at the top of the script). Pieces
   with missing or unclear tags get `needs_review: 1` so nothing is guessed. See
   `PROMPTS.md`.
3. **Price against comps.** Have Claude research sold and active listings for each
   piece and store them in the `comps` table with a price, a source and a note. It
   then sets `market_price` from that evidence. Sold prices count for more than
   asking prices.
4. **Review and reprice.** `python3 scripts/app.py`, then open
   http://127.0.0.1:8000. Every piece has editable fields, prices and a "Market
   price & evidence" panel. Add comps (a price and a link), details or demand
   shifts (a % you choose). **Recompute** takes the median of your comp prices
   (or the current market price if you entered none), applies your % adjustments,
   shows the whole calculation and writes a rationale when you apply it. It never
   makes up a premium. If you don't know whether a detail adds value, ask Claude
   to find real comps for it.
5. **Export to eBay.** `python3 scripts/ebay_export.py` writes `ebay_staging.csv`
   with titles of 80 characters or fewer, descriptions built from the recorded
   fields, prices and condition. Download your category's bulk template from
   Seller Hub (Reports, then Upload), then run
   `python3 scripts/ebay_map.py template.csv` to fill it. Category, photos, format
   and duration are left for you.

The dashboard's **Save to GitHub** button commits and pushes `flip.db`. It only
works if the folder is a git repository with a remote called `origin`. Leave it
alone otherwise.

## Files

| Path | What it is |
|------|-----------|
| `scripts/schema.sql` | Database tables and views (taken from the live `flip.db`) |
| `scripts/ingest.py` | Converts photos, recovers capture times, groups shots into pieces |
| `scripts/record.py` | Records identified pieces from JSON on stdin |
| `scripts/app.py` + `dashboard.html` | Local dashboard for viewing and editing, repricing included |
| `scripts/ebay_export.py` | Writes the eBay staging CSV |
| `scripts/ebay_map.py` | Fills your real eBay template from the staging CSV |
| `PROMPTS.md` | What to ask Claude at each step |

Keep `inbox/` and `work/` out of any public repository. Photos of tags and
clothes can show your home and other personal details.
