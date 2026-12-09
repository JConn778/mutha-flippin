# Prompts

Use these with Claude Code (or any Claude that can read your files and run
commands) from the haul folder. Change them to suit your haul.

## Identify

> Read `flip.db`. For each proposed group in the `clusters` table, look at the
> photos in `work/` in shot order. Identify the piece from what the tags actually
> show: category, brand, size, colorway, material (fiber content exactly as
> written), graphic, verbatim tag text (RN#, country, care, copyright year),
> likely era, and condition. Write the results as JSON for `scripts/record.py`
> and run it in batches of about 10. Leave a field empty rather than guess, and
> set `needs_review: 1` with a note on anything unclear. Fix groupings that don't
> match the photos.

My cost basis: [describe it, e.g. flat shelf prices per category, minus a 20% coupon, plus sales tax]. Set `cost_price` and `cost_rationale` to match.

## Price

> For each piece with `disposition='flip'`, research resale comps: sold listings
> first, then active asking prices. Record each one in `comps` with the price, the
> source, a title and a note that says whether it was sold or asking and why it
> fits this piece (same line, era, condition). Then set `market_price` to a
> realistic figure the comps support and say why. Don't use a premium you can't
> back with a comp. Mark items you couldn't price as needs_review.

## Reprice one piece

> Lot 018 has a club logo. Find out whether that logo raises the price: look for
> comps of the same brand with and without it. Add what you find as price
> signals (a `comp` with `observed_price` and `url`, or a `detail` with an
> `adjustment_pct` you can justify) so I can recompute in the dashboard.

## Check before listing

> List every flip item still flagged needs_review, or missing size, brand or
> market_price, with what's missing and which photo would settle it.
