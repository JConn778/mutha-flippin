/* Browser backend for Mutha-Flippin.

   The page is the real dashboard (scripts/dashboard.html, copied to index.html by
   lantern/build.sh). It talks to a server through fetch("/api/..."); this file
   answers those calls inside the browser instead, so the whole app runs with no
   server. Everything is stored in this browser (IndexedDB), photos included.

   - First visit: the sample haul from data.json (exported from flip.db) is loaded.
     Until the visitor changes something, a newer sample replaces it automatically.
   - Data menu: export / import a backup file, start empty, restore the sample.
   - Three functions mirror Python in scripts/ so both apps give the same numbers:
       computeReprice  <-> compute_reprice()            in scripts/app.py
       titleFor, descriptionFor, listingRows
                       <-> title_for(), description_for(), listing_rows()
                                                         in scripts/ebay_export.py
     lantern/check_parity.js compares them on every build (warn-only). */
(function () {
  "use strict";

  // ---------------------------------------------------------------- storage --
  const DB_NAME = "mutha-flippin", STORE = "kv";
  const memory = new Map();
  let idbPromise = null, persistent = true;
  function idb() {
    if (!idbPromise) idbPromise = new Promise((res, rej) => {
      try {
        const r = indexedDB.open(DB_NAME, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      } catch (e) { rej(e); }
    }).catch(() => { persistent = false; return null; });
    return idbPromise;
  }
  async function tx(mode, fn) {
    const db = await idb();
    if (!db) return fn(null);
    return new Promise((res, rej) => {
      const t = db.transaction(STORE, mode), st = t.objectStore(STORE);
      let out; Promise.resolve(fn(st)).then(v => { out = v; });
      t.oncomplete = () => res(out);
      t.onerror = t.onabort = () => rej(t.error);
    });
  }
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const kv = {
    get: k => tx("readonly", st => st ? req(st.get(k)) : memory.get(k)),
    set: (k, v) => tx("readwrite", st => { if (st) st.put(v, k); else memory.set(k, v); }),
    del: k => tx("readwrite", st => { if (st) st.delete(k); else memory.delete(k); }),
    keys: () => tx("readonly", st => st ? req(st.getAllKeys()) : [...memory.keys()]),
  };

  // ------------------------------------------------------------------ state --
  // S = { seed, touched, items: [...], next: {item, sig, photo} }
  // Items use the same shape as scripts/app.py item_payload(). Photos the visitor
  // adds live under "photo:<id>" as Blobs and appear in item.images with
  // work_path "idb:<id>". Items without photos show their category drawing.
  let S = null, SAMPLE = null, SAMPLE_HASH = "";
  const URLS = {};
  const ILLUSTRATED = ["t-shirt", "button-up", "polo", "hoodie", "crewneck", "jacket", "hat", "shorts"];

  function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }
  const clone = o => JSON.parse(JSON.stringify(o));

  function sampleState() {
    const items = clone(SAMPLE.items).map(it => { it.images = (it.images || []).filter(im => im.id > 0); return it; });
    return { seed: SAMPLE_HASH, touched: false, items,
      next: { item: Math.max(0, ...items.map(i => i.id)) + 1, sig: -1, photo: 1 } };
  }
  async function save() {
    S.touched = true;
    try { await kv.set("state", S); }
    catch (e) { alert("Couldn't save: this browser is out of storage space. Export a backup from the Data menu, then remove some photos."); }
    if (navigator.storage && navigator.storage.persist && !save.asked) { save.asked = true; navigator.storage.persist().catch(() => {}); }
  }

  let ready = null;
  function load() {
    if (ready) return ready;
    ready = (async () => {
      const text = await origFetch("data.json", { cache: "no-cache" }).then(r => r.text());
      SAMPLE = JSON.parse(text); SAMPLE_HASH = hash(text);
      let st = null; try { st = await kv.get("state"); } catch (e) {}
      if (!st || (!st.touched && st.seed !== SAMPLE_HASH)) { st = sampleState(); try { await kv.set("state", st); } catch (e) {} }
      S = st;
      for (const k of await kv.keys()) {
        if (typeof k === "string" && k.startsWith("photo:")) {
          const rec = await kv.get(k);
          if (rec && rec.blob) URLS[k.slice(6)] = URL.createObjectURL(rec.blob);
        }
      }
      if (!persistent) toast("This browser is blocking storage (private window?). Changes last until you close the tab. Use Data, then Export backup, to keep them.", 0);
    })();
    return ready;
  }

  function illustration(it) {
    const cat = ILLUSTRATED.includes(it.category) ? it.category : "other";
    return { id: 0, orig_name: "drawing (add your own photos)", work_path: "img/" + cat + ".svg", shot_type: "drawing", seq: 0 };
  }
  function view(it) {
    const v = clone(it);
    if (!v.images.length) v.images = [illustration(v)];
    return v;
  }
  const find = id => S.items.find(i => i.id === id);

  const EDITABLE = {
    category: "s", brand: "s", size: "s", colorway: "s", material: "s", graphic: "s",
    tag_text: "s", est_era: "s", condition_notes: "s", condition_grade: "s",
    confidence: "s", priority: "s", disposition: "s",
    needs_review: "i", off_list: "i", cost_price: "f", market_price: "f", sell_price: "f",
  };
  function coerce(col, v) {
    if (v === null || v === undefined || v === "") return null;
    const t = EDITABLE[col];
    if (t === "i") return parseInt(v, 10);
    if (t === "f") { const n = parseFloat(v); return isNaN(n) ? null : n; }
    return String(v);
  }
  const num = v => (v === null || v === undefined || v === "" || isNaN(parseFloat(v))) ? null : parseFloat(v);

  // ------------------------------------- repricing (mirror of app.py) --------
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

  // ------------------------------- eBay CSV (mirror of ebay_export.py) -------
  const CONDITION_TEXT = { "Mint": "Pre-owned - Excellent", "Near Mint": "Pre-owned - Excellent",
    "Signs of Wear": "Pre-owned - Good", "Significant Wear": "Pre-owned - Fair" };
  const CATEGORY_WORD = { "t-shirt": "T-Shirt", "button-up": "Button-Up Shirt", "polo": "Polo",
    "hoodie": "Hoodie", "crewneck": "Sweatshirt", "jacket": "Jacket", "hat": "Hat", "shorts": "Shorts" };
  const FIELDS = ["SKU", "Title", "Description", "Category_hint", "Brand", "Size", "Color",
    "Material", "Price", "Quantity", "ConditionText", "Photos", "NeedsReview"];
  const firstColour = c => (c || "").split(" with ")[0].split(" / ")[0];
  function titleFor(it) {
    const cat = CATEGORY_WORD[it.category] ?? (it.category || "");
    const parts = [it.brand, cat].filter(Boolean);
    if (it.size) parts.push(`Size ${it.size}`);
    if (it.colorway) parts.push(firstColour(it.colorway));
    let title = parts.join(" ");
    if (it.graphic) {
      let clause = it.graphic.split(",")[0].split(" - ")[0].trim();
      const budget = 80 - title.length - 1;
      if (budget > 10) {
        if (clause.length > budget) { clause = clause.slice(0, budget); const i = clause.lastIndexOf(" "); if (i >= 0) clause = clause.slice(0, i); }
        if (clause) title = `${title} ${clause}`.trim();
      }
    }
    return title.slice(0, 80).replace(/\s+$/, "");
  }
  function descriptionFor(it) {
    const lines = [];
    const head = [it.brand, CATEGORY_WORD[it.category] ?? it.category].filter(Boolean).join(" ");
    lines.push(`<b>${head || "Item"}</b>` + (it.size ? ` — Size ${it.size}` : ""));
    if (it.colorway) lines.push(`Color: ${it.colorway}`);
    if (it.material) lines.push(`Material: ${it.material}`);
    if (it.graphic) lines.push(`Details: ${it.graphic}`);
    if (it.tag_text) lines.push(`Tag reads: ${it.tag_text}`);
    const grade = it.condition_grade || "Pre-owned";
    lines.push(`Condition: ${grade}` + (it.condition_notes ? ` — ${it.condition_notes}` : ""));
    lines.push("From a smoke-free home. Ships promptly. See photos for full condition detail.");
    return lines.join("<br>");
  }
  function listingRows(items, photosFor) {
    const rows = [], skipped = [];
    const sorted = items.slice().sort((a, b) => (parseInt(a.lot, 10) || 0) - (parseInt(b.lot, 10) || 0));
    for (const it of sorted) {
      if ((it.disposition || "flip") !== "flip") continue;
      const price = it.sell_price != null ? it.sell_price : it.market_price;
      if (price == null) { skipped.push(it.lot); continue; }
      rows.push({ SKU: `MF-${it.lot}`, Title: titleFor(it), Description: descriptionFor(it),
        Category_hint: it.category ?? "", Brand: it.brand || "", Size: it.size || "",
        Color: firstColour(it.colorway), Material: it.material || "", Price: Number(price).toFixed(2),
        Quantity: 1, ConditionText: CONDITION_TEXT[it.condition_grade] || "Pre-owned - Good",
        Photos: (photosFor ? photosFor(it) : []).join("; "), NeedsReview: it.needs_review ? "YES" : "" });
    }
    return { rows, skipped };
  }
  function toCSV(rows) {
    const q = v => { v = String(v ?? ""); return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
    return [FIELDS.join(","), ...rows.map(r => FIELDS.map(f => q(r[f])).join(","))].join("\r\n") + "\r\n";
  }
  window.MF_PARITY = { computeReprice, titleFor, descriptionFor, listingRows, toCSV }; // used by lantern/check_parity.js

  // ------------------------------------------------------------- photos -------
  function readAsBlob(dataUrl) { return fetch(dataUrl).then(r => r.blob()); }
  function downscale(blob, max = 1600) {
    return new Promise(res => {
      const url = URL.createObjectURL(blob), img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(b => res(b || blob), "image/jpeg", 0.85);
      };
      img.onerror = () => { URL.revokeObjectURL(url); res(null); };
      img.src = url;
    });
  }
  async function deletePhotoBlob(pid) {
    await kv.del("photo:" + pid);
    if (URLS[pid]) { URL.revokeObjectURL(URLS[pid]); delete URLS[pid]; }
  }

  // -------------------------------------------------------------- routes ------
  const json = (obj, status) => new Response(JSON.stringify(obj),
    { status: status || 200, headers: { "Content-Type": "application/json" } });

  async function route(path, method, body) {
    await load();
    let m;
    if (method === "GET" && path === "/api/items") return json({ items: S.items.slice()
      .sort((a, b) => (parseInt(a.lot, 10) || 0) - (parseInt(b.lot, 10) || 0)).map(view) });
    if (method === "GET" && path === "/api/meta")
      return json({ categories: [...new Set(S.items.map(i => i.category).filter(Boolean))].sort() });
    if (method === "GET" && path === "/api/gitstatus") return json({ dirty: false, files: 0, ahead: 0 });
    if (method === "GET" && path === "/api/ebay.csv") {
      const { rows } = listingRows(S.items, it => it.images.map(im => im.orig_name));
      return new Response(toCSV(rows), { headers: { "Content-Type": "text/csv; charset=utf-8" } });
    }

    if (method === "POST" && path === "/api/item") {
      const lot = String(Math.max(0, ...S.items.map(i => parseInt(i.lot, 10) || 0)) + 1).padStart(3, "0");
      const it = { id: S.next.item++, lot, category: (body && body.category) || "t-shirt",
        brand: null, size: null, colorway: null, material: null, graphic: null, tag_text: null,
        est_era: null, condition_notes: null, condition_grade: null, confidence: "medium",
        needs_review: 0, off_list: 0, priority: "normal", disposition: "flip",
        cost_price: null, cost_source: null, cost_rationale: null, market_price: null,
        market_rationale: null, sell_price: null, comps: [], signals: [], images: [] };
      S.items.push(it); await save();
      return json({ item: view(it) });
    }
    if (method === "POST" && (m = path.match(/^\/api\/item\/(\d+)$/))) {
      const it = find(+m[1]); if (!it) return json({ error: "not found" }, 404);
      let n = 0;
      for (const [k, v] of Object.entries(body || {})) if (k in EDITABLE) { it[k] = coerce(k, v); n++; }
      if (!n) return json({ error: "no editable fields" }, 400);
      await save(); return json({ item: view(it) });
    }
    if (method === "DELETE" && (m = path.match(/^\/api\/item\/(\d+)$/))) {
      const i = S.items.findIndex(x => x.id === +m[1]); if (i < 0) return json({ error: "not found" }, 404);
      const [gone] = S.items.splice(i, 1);
      for (const im of gone.images) await deletePhotoBlob(im.id);
      await save(); return json({ ok: true });
    }
    if (method === "POST" && (m = path.match(/^\/api\/item\/(\d+)\/photo$/))) {
      const it = find(+m[1]); if (!it) return json({ error: "item not found" }, 404);
      const raw = await readAsBlob(body.data_base64);
      const small = await downscale(raw);
      if (!small) { alert(`"${body.filename}" can't be shown in a browser (HEIC photos often can't). Save it as JPEG and add it again.`); return json({ error: "unsupported image" }, 400); }
      const pid = S.next.photo++;
      try { await kv.set("photo:" + pid, { blob: small, name: body.filename }); }
      catch (e) { alert("Out of storage space for photos. Export a backup, then remove some photos."); return json({ error: "quota" }, 507); }
      URLS[pid] = URL.createObjectURL(small);
      it.images.push({ id: pid, orig_name: body.filename || "photo.jpg", work_path: "idb:" + pid,
        shot_type: body.shot_type || "detail", seq: it.images.length });
      await save(); return json({ item: view(it) });
    }
    if (method === "DELETE" && (m = path.match(/^\/api\/photo\/(-?\d+)$/))) {
      const pid = +m[1], it = S.items.find(x => x.images.some(im => im.id === pid));
      if (!it) return json({ item: null }); // the drawing isn't a stored photo; nothing to remove
      it.images = it.images.filter(im => im.id !== pid);
      await deletePhotoBlob(pid); await save();
      return json({ item: view(it) });
    }
    if (method === "POST" && (m = path.match(/^\/api\/item\/(\d+)\/signal$/))) {
      const it = find(+m[1]); if (!it) return json({ error: "item not found" }, 404);
      const d = body || {};
      it.signals.push({ id: S.next.sig--, kind: (d.kind || "note").trim(),
        text: (d.text || "").trim() || null, url: (d.url || "").trim() || null,
        observed_price: num(d.observed_price), adjustment_pct: num(d.adjustment_pct),
        applied: d.applied === false ? 0 : 1 });
      await save(); return json({ item: view(it) });
    }
    if (method === "DELETE" && (m = path.match(/^\/api\/signal\/(-?\d+)$/))) {
      const sid = +m[1], it = S.items.find(x => x.signals.some(s => s.id === sid));
      if (!it) return json({ error: "not found" }, 404);
      it.signals = it.signals.filter(s => s.id !== sid);
      await save(); return json({ item: view(it) });
    }
    if (method === "POST" && (m = path.match(/^\/api\/item\/(\d+)\/reprice$/))) {
      const it = find(+m[1]); if (!it) return json({ error: "item not found" }, 404);
      const calc = computeReprice(it);
      if (body && body.apply && calc.final != null) {
        const parts = [`Base ${calc.base.toFixed(2)} (${calc.base_source})`];
        for (const a of calc.adjustments) parts.push(`${a.pct > 0 ? "+" : ""}${a.pct}% ${a.text || a.kind}`);
        parts.push(`= ${calc.final.toFixed(2)}`);
        it.market_price = calc.final;
        it.market_rationale = parts.join("  ") + `  [${new Date().toISOString().slice(0, 10)}]`;
        await save();
      }
      return json({ calc, item: view(it) });
    }
    if (path.startsWith("/api/")) return json({ error: "Not available in the browser version." }, 501);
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
  window.FLIP_IMG_SRC = p => p.startsWith("idb:") ? (URLS[p.slice(4)] || "img/other.svg") : p;

  // ------------------------------------------------- photo identification --
  // Reading tags from photos needs a vision model. The visitor brings their own
  // Claude API key ("Photo ID" in the Data menu). It is kept only in this browser
  // (localStorage) and sent only to the Claude API, straight from the browser.
  // vendor/identify.js (lantern/identify/identify.mjs + the official SDK) loads
  // only when it's first needed. Any provider with this shape also works:
  //   window.MF_IDENTIFIER = { name, identify(photos: Blob[]) → Promise<{ category,
  //     brand, size, colorway, material, graphic, tag_text, est_era, condition_grade,
  //     condition_notes, confidence, needs_review }> }
  // Results only fill the form; nothing is saved until Save changes.
  const KEY_STORE = "mf-claude-key", MODEL_STORE = "mf-claude-model";
  const lsGet = k => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const lsSet = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); return true; } catch (e) { return false; } };
  let vendorPromise = null;
  function loadVendor() {
    if (!vendorPromise) vendorPromise = new Promise((res, rej) => {
      const sc = document.createElement("script");
      sc.src = "vendor/identify.js"; sc.onload = () => res(window.MFIdentify);
      sc.onerror = () => { vendorPromise = null; rej(new Error("Couldn't load the identification module.")); };
      document.head.appendChild(sc);
    });
    return vendorPromise;
  }
  async function identifier() {
    if (window.MF_IDENTIFIER && !window.MF_IDENTIFIER.builtin) return window.MF_IDENTIFIER;
    const key = lsGet(KEY_STORE); if (!key) return null;
    const lib = await loadVendor();
    const model = lsGet(MODEL_STORE) || lib.MODELS[0].id;
    if (!window.MF_IDENTIFIER || window.MF_IDENTIFIER.key !== key || window.MF_IDENTIFIER.name !== model) {
      window.MF_IDENTIFIER = Object.assign(lib.makeIdentifier({ apiKey: key, model }), { builtin: true, key });
    }
    return window.MF_IDENTIFIER;
  }

  const MODEL_CHOICES = [ // keep in step with MODELS in lantern/identify/identify.mjs
    ["claude-opus-5-5", "Claude Opus 5.5: most accurate, about $0.06–0.08 per piece"],
    ["claude-sonnet-5-5", "Claude Sonnet 5.5: about $0.03–0.04 per piece"],
    ["claude-haiku-5-5", "Claude Haiku 5.5: cheapest, under $0.01 per piece"],
  ];
  function keyDialog(then) {
    let dlg = document.getElementById("mf-key");
    if (!dlg) {
      dlg = document.createElement("dialog"); dlg.id = "mf-key"; dlg.setAttribute("aria-labelledby", "mf-key-title");
      dlg.innerHTML = `
        <form method="dialog" class="ab-close"><button aria-label="Close">✕</button></form>
        <h2 id="mf-key-title">Photo ID</h2>
        <p>Claude can read a piece's tag photos and fill in brand, size, fiber, tag text and condition for you to check.
          It uses <b>your own</b> Claude API key, and the Claude API bills you directly for each piece you identify.</p>
        <label for="mf-key-input">Claude API key</label>
        <input id="mf-key-input" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-…">
        <label for="mf-key-model">Model</label>
        <select id="mf-key-model">${MODEL_CHOICES.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select>
        <p class="mf-note">Your key is saved only in this browser and sent only to the Claude API, straight from this page.
          Costs are rough, for about 4 photos. Get a key in the Claude Console (console.anthropic.com).
          Anyone using this browser profile can use the key, so remove it on a shared computer.</p>
        <div class="mf-key-actions">
          <button type="button" class="danger" data-k="remove">Remove key</button>
          <span class="grow"></span>
          <button type="button" data-k="cancel">Cancel</button>
          <button type="button" class="save" data-k="save">Save</button>
        </div>`;
      document.body.appendChild(dlg);
      dlg.addEventListener("click", e => {
        if (e.target === dlg) return dlg.close();
        const k = e.target.dataset && e.target.dataset.k; if (!k) return;
        if (k === "cancel") return dlg.close();
        if (k === "remove") { lsSet(KEY_STORE, ""); window.MF_IDENTIFIER = window.MF_IDENTIFIER && window.MF_IDENTIFIER.builtin ? null : window.MF_IDENTIFIER; dlg.close(); toast("Key removed from this browser."); return; }
        if (k === "save") {
          const v = dlg.querySelector("#mf-key-input").value.trim();
          if (!v) { dlg.querySelector("#mf-key-input").focus(); return; }
          if (!lsSet(KEY_STORE, v) || !lsSet(MODEL_STORE, dlg.querySelector("#mf-key-model").value)) { alert("This browser is blocking storage, so the key can't be saved."); return; }
          dlg.close(); toast("Saved. Open a piece with photos and press Identify from photos.");
          if (dlg._then) { const f = dlg._then; dlg._then = null; f(); }
        }
      });
    }
    dlg.querySelector("#mf-key-input").value = lsGet(KEY_STORE);
    dlg.querySelector("#mf-key-model").value = lsGet(MODEL_STORE) || MODEL_CHOICES[0][0];
    dlg.querySelector('[data-k="remove"]').hidden = !lsGet(KEY_STORE);
    dlg._then = then || null;
    dlg.showModal();
  }

  async function identifyCurrent(btn) {
    const lot = (document.getElementById("etitle").textContent.match(/Lot (\S+)/) || [])[1];
    const it = S.items.find(i => i.lot === lot);
    const photos = [];
    for (const im of (it ? it.images : [])) { const rec = await kv.get("photo:" + im.id); if (rec) photos.push(rec.blob); }
    if (!photos.length) { alert("Add the piece's photos first: an overhead shot plus the brand, size and fiber tags."); return; }
    let idf;
    try { idf = await identifier(); } catch (e) { alert(e.message || e); return; }
    if (!idf) { keyDialog(() => identifyCurrent(btn)); return; }
    btn.disabled = true; btn.textContent = `Reading tags (${photos.length} photo${photos.length > 1 ? "s" : ""})…`;
    try {
      const f = await idf.identify(photos);
      let n = 0;
      for (const [k, v] of Object.entries(f || {})) {
        const el = document.getElementById("f_" + k);
        if (el && v != null && v !== "") { el.value = String(v); n++; }
      }
      btn.textContent = `Filled ${n} fields. Check them, then Save changes`;
    } catch (e) { alert("Identification failed: " + (e.message || e)); btn.textContent = "Identify from photos"; }
    btn.disabled = false;
  }
  function addIdentifyButton() {
    if (document.getElementById("mf-identify")) return;
    const ph = document.getElementById("photos"); if (!ph) return;
    const b = document.createElement("button");
    b.id = "mf-identify"; b.type = "button"; b.textContent = "Identify from photos";
    b.title = "Claude reads the tag photos and fills in the fields (uses your own API key)";
    b.onclick = () => identifyCurrent(b);
    ph.after(b);
  }

  // ---------------------------------------------------- app chrome ------------
  function toast(msg, ms = 6000) {
    const t = document.createElement("div");
    t.className = "mf-toast"; t.setAttribute("role", "status");
    t.innerHTML = `<span></span><button type="button" aria-label="Dismiss">✕</button>`;
    t.firstChild.textContent = msg;
    t.lastChild.onclick = () => t.remove();
    document.body.appendChild(t);
    if (ms) setTimeout(() => t.remove(), ms);
  }
  function download(name, blob) {
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const blobToDataURL = b => new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });

  async function exportBackup() {
    await load();
    const photos = {};
    for (const it of S.items) for (const im of it.images) {
      const rec = await kv.get("photo:" + im.id);
      if (rec) photos[im.id] = { name: rec.name, data: await blobToDataURL(rec.blob) };
    }
    const out = { app: "mutha-flippin", version: 1, exported: new Date().toISOString(), state: S, photos };
    download(`mutha-flippin-backup-${new Date().toISOString().slice(0, 10)}.json`,
      new Blob([JSON.stringify(out)], { type: "application/json" }));
  }
  async function importBackup(file) {
    let d; try { d = JSON.parse(await file.text()); } catch (e) { alert("That file isn't a Mutha-Flippin backup."); return; }
    if (!d || d.app !== "mutha-flippin" || !d.state || !Array.isArray(d.state.items)) { alert("That file isn't a Mutha-Flippin backup."); return; }
    if (!confirm(`Replace everything here with the backup from ${String(d.exported || "").slice(0, 10) || "that file"} (${d.state.items.length} pieces)?`)) return;
    await clearPhotos();
    for (const [pid, p] of Object.entries(d.photos || {})) await kv.set("photo:" + pid, { name: p.name, blob: await readAsBlob(p.data) });
    S = d.state; await save(); location.reload();
  }
  async function clearPhotos() {
    for (const k of await kv.keys()) if (typeof k === "string" && k.startsWith("photo:")) await deletePhotoBlob(k.slice(6));
  }
  async function startEmpty() {
    if (!confirm("Remove every piece and photo and start with an empty inventory? Export a backup first if you want to keep anything.")) return;
    await load(); await clearPhotos();
    S.items = []; await save(); location.reload();
  }
  async function restoreSample() {
    if (!confirm("Replace your inventory with the sample haul? Your own pieces and photos will be removed. Export a backup first if you want to keep them.")) return;
    await load(); await clearPhotos();
    S = sampleState(); await kv.set("state", S); location.reload();
  }

  function mount() {
    // Data menu where the local app's "Save to GitHub" button sits.
    const slot = document.getElementById("gh").parentElement;
    const menu = document.createElement("div");
    menu.className = "mf-menu";
    menu.innerHTML = `
      <a class="mf-about-link" href="#about">About &amp; how-to</a>
      <details class="mf-data"><summary>Data</summary>
        <div class="mf-pop" role="menu">
          <button type="button" data-act="export">Export backup</button>
          <button type="button" data-act="import">Import backup…</button>
          <button type="button" data-act="ebay">Download eBay CSV</button>
          <button type="button" data-act="key">Photo ID: your API key…</button>
          <hr>
          <button type="button" data-act="empty">Start empty</button>
          <button type="button" data-act="sample">Restore sample haul</button>
          <p class="mf-note">Saved in this browser only. Export a backup to move it or keep it safe.</p>
        </div></details>
      <input type="file" accept="application/json,.json" hidden id="mf-import">`;
    slot.appendChild(menu);
    const details = menu.querySelector("details");
    menu.querySelector(".mf-pop").addEventListener("click", e => {
      const act = e.target.dataset && e.target.dataset.act; if (!act) return;
      details.open = false;
      if (act === "export") exportBackup();
      if (act === "import") document.getElementById("mf-import").click();
      if (act === "ebay") window.downloadEbay && window.downloadEbay();
      if (act === "key") keyDialog();
      if (act === "empty") startEmpty();
      if (act === "sample") restoreSample();
    });
    document.addEventListener("click", e => { if (!menu.contains(e.target)) details.open = false; });
    document.getElementById("mf-import").addEventListener("change", e => { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ""; });

    // About screen (hash route #about)
    const dlg = document.getElementById("about");
    const sync = () => {
      if (location.hash === "#about") { if (!dlg.open) dlg.showModal(); }
      else if (dlg.open) dlg.close();
    };
    dlg.addEventListener("close", () => { if (location.hash === "#about") history.replaceState(null, "", location.pathname + location.search); });
    dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });
    window.addEventListener("hashchange", sync); sync();

    new MutationObserver(addIdentifyButton).observe(document.getElementById("ebody"), { childList: true });

    load().then(() => {
      let seen = false; try { seen = localStorage.getItem("mf-welcomed") === "1"; } catch (e) {}
      if (!seen && !S.touched) {
        toast("You're looking at a sample haul. Edit anything, add your own pieces, or choose Data, then Start empty.", 12000);
        try { localStorage.setItem("mf-welcomed", "1"); } catch (e) {}
      }
    });
  }
  if (document.getElementById("gh") && document.getElementById("ebody") && document.getElementById("about")) mount();
  else document.addEventListener("DOMContentLoaded", mount);
})();
