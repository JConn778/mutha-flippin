#!/usr/bin/env bash
# Regenerate the parts of lantern/site/ that come from live project data.
# Run from the repo root:  bash lantern/build.sh
# Needs only bash + python3 (stdlib). No network, no secrets, safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

python3 lantern/export.py          # flip.db            -> lantern/site/data.json
python3 lantern/make_dashboard.py  # scripts/dashboard.html -> lantern/site/dashboard.html
python3 lantern/make_kit.py       # scripts/ + flip.db schema -> lantern/site/kit/mutha-flippin-kit.zip
