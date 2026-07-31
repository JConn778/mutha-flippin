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
remove photos. Edits write straight to `flip.db`. Runs on localhost only.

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

## Cost basis

Flat Goodwill category pricing, net of a 20% checkout coupon:
polo/button-up $7.19 · tee $3.19 · hoodie/crewneck/jacket $7.99 · shorts $3.99 · hat $3.99.

## Caveats

Resale figures are mostly **asking-price** observations (eBay's sold filter isn't
web-accessible), so treat them as ceilings. Only a few items have confirmed sold
comps. Verify against eBay's Sold filter before pricing for real.
