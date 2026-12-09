/* Static stand-in for scripts/app.py, so the real dashboard (scripts/dashboard.html,
   copied to dashboard.html by lantern/build.sh) runs with no server.

   - Item data comes from data.json, which is exported from flip.db.
   - Edits, signals and repricing are kept in this browser only (localStorage) as a
     patch on top of data.json, so new data from the repo still shows through.
   - The page opens read-only. "Edit" turns on editing; "Reset" clears your copy.
   - compute_reprice below mirrors compute_reprice() in scripts/app.py: same
     arithmetic (median of applied comp prices, else the current market price,
     times each % adjustment, rounded to cents). Keep the two in step. */
(function () {
  "use strict";
  const KEY = "mutha-flippin:lantern:v1";
  const MODE_KEY = "mutha-flippin:lantern:edit";
  const EDITABLE = {
    category: "s", brand: "s", size: "s", colorway: "s", material: "s", graphic: "s",
    tag_text: "s", est_era: "s", condition_notes: "s", condition_grade: "s",
    confidence: "s", priority: "s", disposition: "s",
    needs_review: "i", off_list: "i", cost_price: "f", market_price: "f", sell_price: "f",
  };

  // ---- local patch store --------------------------------------------------
  const store = {
    read() {
      try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch (e) { return null; }
    },
    write(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} },
    clear() { try { localStorage.removeItem(KEY); } catch (e) {} },
  };
  let PATCH = store.read() || { fields: {}, added: {}, removed: [], nextSig: 1 };
  const save = () => { store.write(PATCH); updateBar(); };
  const editCount = () => {
    const ids = new Set(Object.keys(PATCH.fields));
    Object.keys(PATCH.added).forEach(k => PATCH.added[k].length && ids.add(k));
    PATCH.removed.forEach(r => ids.add(String(r.item)));
    return ids.size;
  };

  let BASE = null; // { summary, items }
  const loadBase = () => BASE ? Promise.resolve(BASE)
    : origFetch("data.json", { cache: "no-cache" }).then(r => r.json()).then(j => (BASE = j));

  function item(id) {
    const b = BASE.items.find(i => i.id === id);
    if (!b) return null;
    const it = JSON.parse(JSON.stringify(b));
    Object.assign(it, PATCH.fields[id] || {});
    const gone = new Set(PATCH.removed.map(r => r.sig));
    it.signals = it.signals.filter(s => !gone.has(s.id)).concat(PATCH.added[id] || []);
    return it;
  }
  const items = () => BASE.items.map(i => item(i.id));

  function setFields(id, obj) {
    PATCH.fields[id] = Object.assign(PATCH.fields[id] || {}, obj);
  }

  function coerce(col, v) {
    if (v === null || v === undefined || v === "") return null;
    const t = EDITABLE[col];
    if (t === "i") return parseInt(v, 10);
    if (t === "f") { const n = parseFloat(v); return isNaN(n) ? null : n; }
    return String(v);
  }
  const num = v => (v === null || v === undefined || v === "" || isNaN(parseFloat(v))) ? null : parseFloat(v);

  // ---- repricing: mirror of compute_reprice() in scripts/app.py ------------
  function median(a) {
    const s = a.slice().sort((x, y) => x - y), n = s.length;
    if (!n) return null;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }
  function computeReprice(it) {
    const prev = it.market_price ?? null;
    const sigs = it.signals.filter(s => s.applied);
    const compPrices = sigs.filter(s => s.kind === "comp" && s.observed_price != null).map(s => s.observed_price);
    const base = compPrices.length ? median(compPrices) : prev;
    const baseSrc = compPrices.length
      ? `median of ${compPrices.length} entered comp price(s)`
      : "current market price (no comp prices entered)";
    const adjustments = sigs.filter(s => s.adjustment_pct).map(s => ({ text: s.text, kind: s.kind, pct: s.adjustment_pct }));
    const unpriced = sigs.filter(s => s.observed_price == null && !s.adjustment_pct).map(s => ({ kind: s.kind, text: s.text }));
    let final = base;
    if (final != null) {
      for (const a of adjustments) final *= (1 + a.pct / 100);
      final = Math.round(final * 100) / 100;
    }
    return { base, base_source: baseSrc, adjustments, final, comp_prices: compPrices, prev_market: prev,
      unpriced, changed: final != null && prev != null && final !== prev };
  }
  const fmt = (n) => Number(n).toFixed(2);
  const today = () => new Date().toISOString().slice(0, 10);

  // ---- routes ---------------------------------------------------------------
  const json = (obj, status) => new Response(JSON.stringify(obj),
    { status: status || 200, headers: { "Content-Type": "application/json" } });
  const readOnly = () => json({ error: "Read-only. Press Edit at the top to try changes (they stay in your browser)." }, 403);

  async function route(path, method, body) {
    await loadBase();
    let m;
    if (method === "GET" && path === "/api/items") return json({ items: items() });
    if (method === "GET" && path === "/api/meta")
      return json({ categories: [...new Set(BASE.items.map(i => i.category).filter(Boolean))].sort() });
    if (method === "GET" && path === "/api/gitstatus") return json({ dirty: false, files: 0, ahead: 0 });

    if (method === "POST" && (m = path.match(/^\/api\/item\/(\d+)$/))) {
      if (!editing()) return readOnly();
      const id = +m[1]; if (!item(id)) return json({ error: "not found" }, 404);
      const upd = {};
      for (const [k, v] of Object.entries(body || {})) if (k in EDITABLE) upd[k] = coerce(k, v);
      if (!Object.keys(upd).length) return json({ error: "no editable fields" }, 400);
      setFields(id, upd); save();
      return json({ item: item(id) });
    }
    if (method === "POST" && (m = path.match(/^\/api\/item\/(\d+)\/signal$/))) {
      if (!editing()) return readOnly();
      const id = +m[1]; if (!item(id)) return json({ error: "item not found" }, 404);
      const d = body || {};
      const sig = { id: -(PATCH.nextSig++), kind: (d.kind || "note").trim(),
        text: (d.text || "").trim() || null, url: (d.url || "").trim() || null,
        observed_price: num(d.observed_price), adjustment_pct: num(d.adjustment_pct),
        applied: d.applied === false ? 0 : 1, local: true };
      (PATCH.added[id] = PATCH.added[id] || []).push(sig); save();
      return json({ item: item(id) });
    }
    if (method === "POST" && (m = path.match(/^\/api\/item\/(\d+)\/reprice$/))) {
      const id = +m[1]; let it = item(id); if (!it) return json({ error: "item not found" }, 404);
      const calc = computeReprice(it);
      if (body && body.apply) {
        if (!editing()) return readOnly();
        if (calc.final != null) {
          const parts = [`Base ${fmt(calc.base)} (${calc.base_source})`];
          for (const a of calc.adjustments) parts.push(`${a.pct > 0 ? "+" : ""}${a.pct}% ${a.text || a.kind}`);
          parts.push(`= ${fmt(calc.final)}`);
          setFields(id, { market_price: calc.final, market_rationale: parts.join("  ") + `  [${today()}, your browser]` });
          save(); it = item(id);
        }
      }
      return json({ calc, item: it });
    }
    if (method === "DELETE" && (m = path.match(/^\/api\/signal\/(-?\d+)$/))) {
      if (!editing()) return readOnly();
      const sid = +m[1];
      for (const [iid, list] of Object.entries(PATCH.added)) {
        const i = list.findIndex(s => s.id === sid);
        if (i >= 0) { list.splice(i, 1); save(); return json({ item: item(+iid) }); }
      }
      const owner = BASE.items.find(it => it.signals.some(s => s.id === sid));
      if (!owner) return json({ error: "not found" }, 404);
      PATCH.removed.push({ item: owner.id, sig: sid }); save();
      return json({ item: item(owner.id) });
    }
    if (path.startsWith("/api/")) return json({ error: "Not available in the online demo (photos and GitHub saving need the local app)." }, 501);
    return null;
  }

  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("/api/")) {
      const method = ((init && init.method) || "GET").toUpperCase();
      let body = null;
      try { body = init && init.body ? JSON.parse(init.body) : null; } catch (e) {}
      return route(url.split("?")[0], method, body);
    }
    return origFetch(input, init);
  };

  // Photos aren't published; each item shows its category illustration.
  window.FLIP_IMG_SRC = p => p;

  // ---- read-only / edit mode + banner --------------------------------------
  function editing() { try { return localStorage.getItem(MODE_KEY) === "1"; } catch (e) { return false; } }
  function setEditing(on) {
    try { on ? localStorage.setItem(MODE_KEY, "1") : localStorage.removeItem(MODE_KEY); } catch (e) {}
    applyMode();
  }
  function lockFields() {
    const ro = !editing();
    document.querySelectorAll("#ebody input, #ebody select, #ebody textarea").forEach(el => {
      el.disabled = ro;
      if (el.closest(".sigform")) return;
      // Read-only: show empty fields as a dash and let long text show in full.
      if (ro && !el.placeholder) { el.placeholder = "—"; el.dataset.dash = "1"; }
      if (!ro && el.dataset.dash) { el.placeholder = ""; delete el.dataset.dash; }
      if (el.tagName === "TEXTAREA") {
        el.style.height = "";
        if (ro) el.style.height = Math.max(24, el.scrollHeight) + "px";
      }
    });
  }
  function applyMode() {
    document.body.classList.toggle("ro", !editing());
    lockFields();
    updateBar();
  }

  const bar = document.createElement("div");
  bar.className = "lb-bar";
  bar.innerHTML = `
    <a class="lb-back" href="./">&larr; Mutha-Flippin</a>
    <span class="lb-note">Real inventory data from the repo. Drawings stand in for the photos.
      <span class="lb-state"></span></span>
    <span class="lb-actions">
      <button type="button" class="lb-edit"></button>
      <button type="button" class="lb-reset">Reset my edits</button>
    </span>`;
  function updateBar() {
    const n = editCount();
    const st = bar.querySelector(".lb-state");
    st.textContent = editing()
      ? (n ? `Editing. ${n} piece${n > 1 ? "s" : ""} changed, saved only in this browser.` : "Editing. Changes are saved only in this browser.")
      : (n ? `Read-only. You have local edits on ${n} piece${n > 1 ? "s" : ""}.` : "Read-only.");
    const eb = bar.querySelector(".lb-edit");
    eb.textContent = editing() ? "Done editing" : "Edit";
    eb.setAttribute("aria-pressed", editing() ? "true" : "false");
    bar.querySelector(".lb-reset").hidden = !n;
  }
  bar.querySelector(".lb-edit").addEventListener("click", () => setEditing(!editing()));
  bar.querySelector(".lb-reset").addEventListener("click", () => {
    if (!confirm("Clear your local edits and go back to the repo's data?")) return;
    store.clear();
    PATCH = { fields: {}, added: {}, removed: [], nextSig: 1 };
    location.reload();
  });

  function mount() {
    const header = document.querySelector("header");
    header.insertBefore(bar, header.firstChild);
    new MutationObserver(lockFields).observe(document.getElementById("ebody"), { childList: true, subtree: true });
    applyMode();
  }
  if (document.querySelector("header") && document.getElementById("ebody")) mount();
  else document.addEventListener("DOMContentLoaded", mount);
})();
