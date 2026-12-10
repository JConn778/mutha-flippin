#!/usr/bin/env python3
"""Python side of the parity check: what scripts/app.py and scripts/ebay_export.py
compute for the items in lantern/site/data.json. Prints JSON for check_parity.js."""
import json
import os
import sqlite3
import sys
sys.dont_write_bytecode = True

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import app  # noqa: E402
import ebay_export  # noqa: E402

items = json.load(open(os.path.join(ROOT, "lantern", "site", "data.json")))["items"]
con = sqlite3.connect("file:%s?mode=ro" % app.DB, uri=True)
con.row_factory = sqlite3.Row
reprice = {it["id"]: app.compute_reprice(con, it["id"])["final"] for it in items}
rows, _ = ebay_export.listing_rows(items)
json.dump({"reprice": reprice, "ebay_rows": rows}, sys.stdout)
