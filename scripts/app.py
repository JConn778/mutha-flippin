#!/usr/bin/env python3
"""mutha-flippin dashboard — a local, zero-dependency inventory viewer/editor.

    python3 scripts/app.py            # then open http://127.0.0.1:8000

Serves an editable web UI over flip.db and the photos in work/. Everything runs
on localhost only; nothing leaves your machine.
"""
import base64
import io
import json
import mimetypes
import os
import re
import sqlite3
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "flip.db")
WORK = os.path.join(ROOT, "work")
TRASH = os.path.join(WORK, "_removed")
DASHBOARD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dashboard.html")
HOST, PORT = "127.0.0.1", 8000

# Only these item columns may be written via the API (prevents column injection).
EDITABLE = {
    "category": str, "brand": str, "size": str, "colorway": str, "material": str,
    "graphic": str, "tag_text": str, "est_era": str, "condition_notes": str,
    "condition_grade": str, "confidence": str, "priority": str, "disposition": str,
    "needs_review": int, "off_list": int,
    "cost_price": float, "market_price": float, "sell_price": float,
}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".gif"}


def db():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con


def num(val):
    """Parse an optional number; '' or None -> None."""
    if val is None or val == "":
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def coerce(col, val):
    """Cast an incoming value to its column type, treating ''/None as NULL."""
    if val is None or val == "":
        return None
    typ = EDITABLE[col]
    if typ is int:
        return int(val)
    if typ is float:
        return float(val)
    return str(val)


def item_payload(con, item_id):
    it = con.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
    if not it:
        return None
    row = dict(it)
    row["images"] = [
        dict(r) for r in con.execute(
            "SELECT id, orig_name, work_path, shot_type, seq FROM images "
            "WHERE item_id=? ORDER BY COALESCE(seq, 1e9), id", (item_id,))
    ]
    row["comps"] = [
        dict(r) for r in con.execute(
            "SELECT source, title, sold_price, notes FROM comps WHERE item_id=?", (item_id,))
    ]
    row["signals"] = [
        dict(r) for r in con.execute(
            "SELECT id, kind, text, url, observed_price, adjustment_pct, applied "
            "FROM price_signals WHERE item_id=? ORDER BY id", (item_id,))
    ]
    return row


def median(nums):
    s = sorted(nums)
    n = len(s)
    if not n:
        return None
    return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2


def compute_reprice(con, item_id):
    """Deterministic: base (median of applied comp prices, else current market)
    times the product of applied percentage adjustments. Returns a full breakdown
    so the number is always explainable — the engine never invents a value."""
    it = con.execute("SELECT market_price FROM items WHERE id=?", (item_id,)).fetchone()
    prev = it["market_price"] if it else None
    sigs = [dict(r) for r in con.execute(
        "SELECT * FROM price_signals WHERE item_id=? AND applied=1", (item_id,))]
    comp_prices = [s["observed_price"] for s in sigs
                   if s["kind"] == "comp" and s["observed_price"] is not None]
    base = median(comp_prices) if comp_prices else prev
    base_src = ("median of %d entered comp price(s)" % len(comp_prices)
                if comp_prices else "current market price (no comp prices entered)")
    adjustments = [{"text": s["text"], "kind": s["kind"], "pct": s["adjustment_pct"]}
                   for s in sigs if s["adjustment_pct"]]
    # Signals that carry neither a price nor a % can't move the math — surface
    # them so a "no change" result is never silent or mysterious.
    unpriced = [{"kind": s["kind"], "text": s["text"]} for s in sigs
                if s["observed_price"] is None and not s["adjustment_pct"]]
    final = base
    if final is not None:
        for a in adjustments:
            final *= (1 + a["pct"] / 100.0)
        final = round(final, 2)
    return {"base": base, "base_source": base_src, "adjustments": adjustments,
            "final": final, "comp_prices": comp_prices, "prev_market": prev,
            "unpriced": unpriced,
            "changed": final is not None and prev is not None and final != prev}


def all_items(con):
    return [item_payload(con, r["id"])
            for r in con.execute("SELECT id FROM items ORDER BY CAST(lot AS INTEGER)")]


def git(*args):
    """Run a git command in the project root; never raises."""
    return subprocess.run(("git",) + args, cwd=ROOT, capture_output=True, text=True)


def safe_work_path(rel):
    """Resolve a client-supplied path and confirm it stays inside work/."""
    full = os.path.realpath(os.path.join(ROOT, rel))
    if os.path.commonpath([full, os.path.realpath(WORK)]) != os.path.realpath(WORK):
        return None
    return full


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass  # quiet

    # ---- helpers ---------------------------------------------------------
    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length", 0))
        return json.loads(self.rfile.read(n) or b"{}")

    # ---- GET -------------------------------------------------------------
    def do_GET(self):
        u = urlparse(self.path)
        if u.path in ("/", "/index.html"):
            return self.serve_file(DASHBOARD, "text/html")
        if u.path == "/api/items":
            with db() as con:
                return self.send_json({"items": all_items(con)})
        if u.path == "/api/meta":
            with db() as con:
                cats = [r[0] for r in con.execute(
                    "SELECT DISTINCT category FROM items WHERE category IS NOT NULL ORDER BY 1")]
            return self.send_json({"categories": cats})
        if u.path == "/api/ebay.csv":
            return self.ebay_csv()
        if u.path == "/api/gitstatus":
            return self.send_json(self.git_status())
        if u.path == "/img":
            rel = parse_qs(u.query).get("path", [""])[0]
            full = safe_work_path(rel)
            if not full or not os.path.isfile(full):
                return self.send_error(404)
            mime = mimetypes.guess_type(full)[0] or "application/octet-stream"
            return self.serve_file(full, mime)
        return self.send_error(404)

    def serve_file(self, path, mime):
        try:
            with open(path, "rb") as fh:
                data = fh.read()
        except OSError:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    # ---- POST / DELETE ---------------------------------------------------
    def do_POST(self):
        u = urlparse(self.path)
        if u.path == "/api/item":
            return self.create_item()
        m = re.fullmatch(r"/api/item/(\d+)", u.path)
        if m:
            return self.update_item(int(m.group(1)))
        m = re.fullmatch(r"/api/item/(\d+)/photo", u.path)
        if m:
            return self.add_photo(int(m.group(1)))
        m = re.fullmatch(r"/api/item/(\d+)/signal", u.path)
        if m:
            return self.add_signal(int(m.group(1)))
        m = re.fullmatch(r"/api/item/(\d+)/reprice", u.path)
        if m:
            return self.reprice(int(m.group(1)))
        if u.path == "/api/save":
            return self.git_save()
        return self.send_error(404)

    def do_DELETE(self):
        u = urlparse(self.path)
        m = re.fullmatch(r"/api/item/(\d+)", u.path)
        if m:
            return self.delete_item(int(m.group(1)))
        m = re.fullmatch(r"/api/photo/(\d+)", u.path)
        if m:
            return self.remove_photo(int(m.group(1)))
        m = re.fullmatch(r"/api/signal/(\d+)", u.path)
        if m:
            return self.remove_signal(int(m.group(1)))
        return self.send_error(404)

    # ---- price signals + repricing --------------------------------------
    def add_signal(self, item_id):
        d = self.read_json()
        kind = (d.get("kind") or "note").strip()
        with db() as con:
            if not con.execute("SELECT 1 FROM items WHERE id=?", (item_id,)).fetchone():
                return self.send_json({"error": "item not found"}, 404)
            con.execute(
                "INSERT INTO price_signals (item_id, kind, text, url, observed_price, "
                "adjustment_pct, applied) VALUES (?,?,?,?,?,?,?)",
                (item_id, kind, (d.get("text") or "").strip() or None,
                 (d.get("url") or "").strip() or None,
                 num(d.get("observed_price")), num(d.get("adjustment_pct")),
                 1 if d.get("applied", True) else 0))
            con.commit()
            return self.send_json({"item": item_payload(con, item_id)})

    def remove_signal(self, sig_id):
        with db() as con:
            row = con.execute("SELECT item_id FROM price_signals WHERE id=?", (sig_id,)).fetchone()
            if not row:
                return self.send_json({"error": "not found"}, 404)
            con.execute("DELETE FROM price_signals WHERE id=?", (sig_id,))
            con.commit()
            return self.send_json({"item": item_payload(con, row["item_id"])})

    def reprice(self, item_id):
        """Preview (apply=false) or commit (apply=true) a recomputed market price."""
        d = self.read_json()
        with db() as con:
            if not con.execute("SELECT 1 FROM items WHERE id=?", (item_id,)).fetchone():
                return self.send_json({"error": "item not found"}, 404)
            calc = compute_reprice(con, item_id)
            if d.get("apply") and calc["final"] is not None:
                parts = ["Base %.2f (%s)" % (calc["base"], calc["base_source"])]
                for a in calc["adjustments"]:
                    parts.append("%+g%% %s" % (a["pct"], a["text"] or a["kind"]))
                parts.append("= %.2f" % calc["final"])
                rationale = "  ".join(parts) + "  [%s]" % time.strftime("%Y-%m-%d")
                con.execute("UPDATE items SET market_price=?, market_rationale=? WHERE id=?",
                            (calc["final"], rationale, item_id))
                con.commit()
            return self.send_json({"calc": calc, "item": item_payload(con, item_id)})

    def create_item(self):
        """New blank piece with the next lot number; edits then go through update_item."""
        data = self.read_json()
        with db() as con:
            nxt = con.execute("SELECT COALESCE(MAX(CAST(lot AS INTEGER)), 0) + 1 FROM items").fetchone()[0]
            cur = con.execute(
                "INSERT INTO items (lot, category, disposition, priority, confidence, identified_at) "
                "VALUES (?, ?, 'flip', 'normal', 'medium', CURRENT_TIMESTAMP)",
                ("%03d" % nxt, data.get("category") or "t-shirt"))
            con.commit()
            return self.send_json({"item": item_payload(con, cur.lastrowid)})

    def delete_item(self, item_id):
        """Remove a piece. Its comps and signals go with it; its photos stay in
        work/ and are just unlinked, so nothing on disk is lost."""
        with db() as con:
            cur = con.execute("DELETE FROM items WHERE id=?", (item_id,))
            if cur.rowcount == 0:
                return self.send_json({"error": "not found"}, 404)
            con.commit()
            return self.send_json({"ok": True})

    def ebay_csv(self):
        import ebay_export  # scripts/ebay_export.py
        with db() as con:
            rows, _ = ebay_export.db_rows(con)
        buf = io.StringIO()
        ebay_export.write_csv(buf, rows)
        body = buf.getvalue().encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Disposition", 'attachment; filename="ebay_staging.csv"')
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def update_item(self, item_id):
        data = self.read_json()
        sets, vals = [], []
        for col, raw in data.items():
            if col not in EDITABLE:
                continue
            sets.append(f"{col}=?")
            vals.append(coerce(col, raw))
        if not sets:
            return self.send_json({"error": "no editable fields"}, 400)
        vals.append(item_id)
        with db() as con:
            cur = con.execute(f"UPDATE items SET {', '.join(sets)} WHERE id=?", vals)
            if cur.rowcount == 0:
                return self.send_json({"error": "not found"}, 404)
            con.commit()
            return self.send_json({"item": item_payload(con, item_id)})

    def add_photo(self, item_id):
        data = self.read_json()
        name = os.path.basename(data.get("filename", "upload"))
        ext = os.path.splitext(name)[1].lower()
        if ext not in IMAGE_EXT:
            return self.send_json({"error": f"unsupported type {ext}"}, 400)
        b64 = data.get("data_base64", "")
        if "," in b64:                       # strip a data: URL prefix if present
            b64 = b64.split(",", 1)[1]
        try:
            blob = base64.b64decode(b64)
        except Exception:
            return self.send_json({"error": "bad image data"}, 400)
        os.makedirs(WORK, exist_ok=True)
        stem = "ADD_%d_%s" % (int(time.time()), re.sub(r"[^\w.-]", "_", name))
        dest = os.path.join(WORK, stem)
        with open(dest, "wb") as fh:
            fh.write(blob)
        rel = os.path.join("work", stem)
        with db() as con:
            con.execute(
                "INSERT INTO images (orig_name, work_path, item_id, shot_type) "
                "VALUES (?,?,?,?)",
                (stem, rel, item_id, data.get("shot_type") or "detail"))
            con.commit()
            return self.send_json({"item": item_payload(con, item_id)})

    def remove_photo(self, photo_id):
        with db() as con:
            row = con.execute("SELECT work_path, item_id FROM images WHERE id=?",
                              (photo_id,)).fetchone()
            if not row:
                return self.send_json({"error": "not found"}, 404)
            item_id = row["item_id"]
            # Move the file to work/_removed rather than hard-deleting it.
            full = safe_work_path(row["work_path"])
            if full and os.path.isfile(full):
                os.makedirs(TRASH, exist_ok=True)
                try:
                    os.replace(full, os.path.join(TRASH, os.path.basename(full)))
                except OSError:
                    pass
            con.execute("DELETE FROM images WHERE id=?", (photo_id,))
            con.commit()
            return self.send_json({"item": item_payload(con, item_id) if item_id else None})


    # ---- git save --------------------------------------------------------
    def git_status(self):
        porcelain = git("status", "--porcelain").stdout
        files = len([l for l in porcelain.splitlines() if l.strip()])
        try:
            ahead = int(git("rev-list", "--count", "@{u}..HEAD").stdout.strip() or 0)
        except ValueError:
            ahead = 0
        return {"dirty": files > 0 or ahead > 0, "files": files, "ahead": ahead}

    def git_save(self):
        data = self.read_json()
        msg = (data.get("message") or "").strip() or \
            "Dashboard update " + time.strftime("%Y-%m-%d %H:%M")
        # Flush the WAL so the committed flip.db file contains the latest edits.
        with db() as con:
            con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        git("add", "-u")                      # stage modified tracked files (flip.db, etc.)
        if not git("status", "--porcelain").stdout.strip():
            return self.send_json({"ok": True, "nothing": True,
                                   "message": "Already up to date — nothing to save."})
        c = git("commit", "-m", msg)
        if c.returncode != 0:
            return self.send_json({"ok": False, "error": (c.stderr or c.stdout).strip()}, 500)
        p = git("push", "origin", "main")
        if p.returncode != 0:
            return self.send_json({"ok": False, "committed": True,
                                   "error": "Committed locally but push failed:\n"
                                   + (p.stderr or p.stdout).strip()}, 500)
        return self.send_json({"ok": True, "message": msg, **self.git_status()})


def main():
    if not os.path.exists(DB):
        raise SystemExit("flip.db not found — run from the project with the DB present.")
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"mutha-flippin dashboard → http://{HOST}:{PORT}  (Ctrl-C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped.")


if __name__ == "__main__":
    main()
