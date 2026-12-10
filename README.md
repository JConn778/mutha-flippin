# mutha-flippin

Resale inventory cataloged from a 206-photo Goodwill haul. Each clothing item was
identified from its overhead + tag photos, recorded with brand / size / material /
condition, priced against observed resale data, and tracked through disposition
(flip / kept / returned).

## Dashboard

A local, zero-dependency web app to view and edit everything:

```
python3 scripts/app.py        # then open http://127.0.0.1:8000
```

Grid of every piece with its photo, filters (category / status / priority / search),
and live totals. Click any card to edit: category, brand, size, colourway, material,
graphic, condition grade (Mint / Near Mint / Signs of Wear / Significant Wear), all
three prices (paid / market / list), status (flip / kept / returned), and to add or
remove photos. **+ Add piece** starts a new lot, **Delete piece** removes one, and
**eBay CSV** downloads the staging file (same as `scripts/ebay_export.py`). Edits
write straight to `flip.db`. Runs on localhost only.

**Save to GitHub** button — checkpoints the DB, commits, and pushes; a live indicator
shows unsaved changes, so backing up never needs the terminal.

**Repricing (evidence in, arithmetic out):** each item window has a *Market price & evidence*
panel. Add signals — a comp (price + link), a value-changing detail, or a seasonal/demand
shift (with a % you specify) — and **Recompute** does transparent arithmetic: base = median of
your comp prices (or the current market), times the product of your % adjustments. It shows the
full breakdown before you Apply and never invents a number. To *discover* an unknown premium
(e.g. "does this club logo add value?"), that's a real web-research step — ask Claude and it
records cited comps into the panel. Every market-price change stores a `market_rationale`.

## What's tracked here

| Path | What it is |
|------|-----------|
| `flip.db` | SQLite database — the source of truth (items, images, comps) |
| `inventory.csv` | Flat export of every item with cost, resale estimate, and notes |
| `picklist.txt` | Compact lot list for pulling items to photograph/list |
| `scripts/schema.sql` | Database schema (tables + views) |
| `scripts/ingest.py` | Normalizes photos, recovers capture times, loads the `images` table |
| `scripts/record.py` | Reads a JSON batch on stdin and records identified items |

Photos (`inbox/`, `work/`) are **not** committed — they're large and contain personal
content. `work/` is regenerable from `inbox/` via `scripts/ingest.py`.

## Data model

- **items** — one row per garment: category, brand, size, colorway, material, graphic,
  verbatim tag text, estimated era, condition, confidence, `cost_price`, `off_list`,
  `priority`, `disposition`.
- **images** — one row per photo, linked to its item, with capture time, shot order,
  and `shot_type` (overhead / tag / detail).
- **comps** — observed resale data points per item (source, price, notes).
- Views: `v_listing` (item + photos), `v_pricing` (resale ranges), `v_margin`
  (resale minus cost).

## eBay bulk listing export

eBay is the only platform of the common resale sites with a genuine, official
bulk-upload path for individual sellers (Seller Hub > Reports > Bulk Listing,
CSV/Excel). Poshmark, Mercari, Depop, and Facebook Marketplace don't offer a
public self-serve bulk API — "bulk upload" tools for those are third-party paid
crosslisters, some using browser automation against your own logged-in session,
which risks the account's standing on that platform. That risk is yours to take
on knowingly, not something to build silently.

For eBay, two scripts:

```
python3 scripts/ebay_export.py
```

Builds `ebay_staging.csv` — one row per `disposition='flip'` item with a
generated title (<=80 chars, front-loaded with brand + searchable keywords),
an HTML description built from recorded fields (material, graphic, verbatim
tag text, condition), price (`sell_price` if set, else `market_price`), and a
condition mapped to eBay's post-Feb-2025 pre-owned tiers (Excellent / Good /
Fair). Items with no price set, or flagged `needs_review`, are called out
rather than silently included.

eBay's actual bulk-upload template is **category-specific** — its columns
change per category and can only come from Seller Hub itself (Reports >
Upload > Get template > pick your category). So:

```
python3 scripts/ebay_map.py path/to/your_downloaded_template.csv
```

reads *your* real template, matches its columns by name (Title, Description,
Custom label / SKU, StartPrice, C:Brand, C:Size, C:Color, C:Material,
Condition), and writes `ebay_upload_ready.csv` next to it — filling only what
it can verify, leaving Category, PicURL, Format, and Duration for you, since
those require choices only you can make (or, for PicURL, a hosted image URL —
local file paths don't satisfy eBay's bulk-upload photo field).

## Cost basis

Flat Goodwill category pricing, net of a 20% checkout coupon:
polo/button-up $7.19 · tee $3.19 · hoodie/crewneck/jacket $7.99 · shorts $3.99 · hat $3.99.

## Caveats

Resale figures are mostly **asking-price** observations (eBay's sold filter isn't
web-accessible), so treat them as ceilings. Only a few items have confirmed sold
comps. Verify against eBay's Sold filter before pricing for real.

## Web app on Lantern Bay (`lantern/`)

`lantern/site/` is a browser version of this dashboard, published at
`/projects/mutha-flippin/` on Lantern Bay. It works fully with no server:
visitors add pieces and photos, edit, reprice and export the eBay CSV, and
everything is saved in their own browser, with backup export and import. It
opens with this repo's inventory as a sample haul, which they can clear. It is
generated from this repo, so it never needs separate upkeep:

```
bash lantern/build.sh
```

- `lantern/make_dashboard.py`: `scripts/dashboard.html` (plus the About screen
  in `lantern/about.html`) becomes `lantern/site/index.html`.
  `lantern/site/static-api.js` answers the dashboard's `/api/*` calls inside
  the browser (IndexedDB).
- `lantern/export.py`: `flip.db` becomes `lantern/site/data.json`, the sample
  haul, built with `app.py`'s own payload code. Photos become category
  drawings and location hints are redacted.
- `lantern/make_kit.py`: zips the scripts, plus a schema dumped from `flip.db`,
  into the kit linked from the About screen.
- **Photo ID** ("Identify from photos" in the piece editor) uses the visitor's own
  Claude API key, saved only in their browser and sent straight to the Claude API.
  `lantern/site/vendor/identify.js` bundles `lantern/identify/identify.mjs` with the
  official Anthropic SDK. It needs npm, so `build.sh` doesn't rebuild it. Run
  `bash lantern/identify/build-identify.sh` by hand after changing `identify.mjs`
  or to update the SDK.
- A warn-only parity check compares the browser copies of `compute_reprice()`
  and the eBay title, description and row logic against the Python in
  `scripts/`. Change both sides together.

Commit the output along with your change. `.github/workflows/lantern.yml` tells
Lantern Bay to redeploy when `lantern/`, `flip.db` or `scripts/` change on `main`.
That needs the `LANTERN_DISPATCH_TOKEN` secret and is skipped quietly without it.
