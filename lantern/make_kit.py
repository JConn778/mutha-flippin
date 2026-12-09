#!/usr/bin/env python3
"""Zip the build-your-own kit into lantern/site/kit/mutha-flippin-kit.zip.

Contents come straight from the repo: scripts/*.py and scripts/dashboard.html,
lantern/kit/README.md and PROMPTS.md, and a schema.sql dumped from the live
flip.db (so it includes every column and table the dashboard uses).
Deterministic: fixed timestamps and order, so an unchanged repo gives the same bytes.
"""
import os
import sqlite3
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "lantern", "site", "kit", "mutha-flippin-kit.zip")
SCRIPTS = ["app.py", "dashboard.html", "ingest.py", "record.py", "ebay_export.py", "ebay_map.py"]
STAMP = (2026, 1, 1, 0, 0, 0)


def live_schema():
    con = sqlite3.connect("file:%s?mode=ro" % os.path.join(ROOT, "flip.db"), uri=True)
    rows = con.execute(
        "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL "
        "AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 "
        "WHEN 'index' THEN 1 ELSE 2 END, name").fetchall()
    con.close()
    out = ["-- mutha-flippin schema, dumped from flip.db by lantern/make_kit.py",
           "PRAGMA journal_mode = WAL;", ""]
    for typ, name, sql in rows:
        for kw in ("TABLE", "INDEX", "VIEW"):
            sql = sql.replace("CREATE %s %s" % (kw, name), "CREATE %s IF NOT EXISTS %s" % (kw, name), 1)
        out.append(sql.strip() + ";\n")
    return "\n".join(out)


def add(z, arcname, data):
    info = zipfile.ZipInfo("mutha-flippin-kit/" + arcname, STAMP)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = (0o755 if arcname.endswith(".py") else 0o644) << 16
    z.writestr(info, data)


def main():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with zipfile.ZipFile(OUT, "w") as z:
        for name in ("README.md", "PROMPTS.md"):
            add(z, name, open(os.path.join(ROOT, "lantern", "kit", name), "rb").read())
        for name in SCRIPTS:
            add(z, "scripts/" + name, open(os.path.join(ROOT, "scripts", name), "rb").read())
        add(z, "scripts/schema.sql", live_schema().encode())
    print("wrote %s" % os.path.relpath(OUT, ROOT))


if __name__ == "__main__":
    main()
