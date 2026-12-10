#!/usr/bin/env bash
# Regenerate everything in lantern/site/ that comes from the project.
# Run from the repo root:  bash lantern/build.sh
# Needs only bash + python3 (stdlib); node is used for an optional check.
# No network, no secrets, safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

python3 lantern/export.py          # flip.db                   -> lantern/site/data.json (sample haul)
python3 lantern/make_dashboard.py  # scripts/dashboard.html    -> lantern/site/index.html (the app)
python3 lantern/make_kit.py        # scripts/ + flip.db schema -> lantern/site/kit/mutha-flippin-kit.zip

# Warn-only: the browser app's copies of the pricing and eBay logic still match scripts/.
if command -v node >/dev/null 2>&1; then
  tmp="$(mktemp)"
  if python3 lantern/parity_expected.py > "$tmp"; then node lantern/check_parity.js "$tmp" || echo "WARN parity: check could not run"; fi
  rm -f "$tmp"
else
  echo "WARN parity: node not found, skipped the browser-vs-scripts check"
fi
