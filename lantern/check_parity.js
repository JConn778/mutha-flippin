// Warn-only check that the browser app's copies of the pricing and eBay logic
// (lantern/site/static-api.js) still match the Python originals in scripts/.
// Run by lantern/build.sh: node lantern/check_parity.js <python-results.json>
// Exits 0 either way; prints WARN lines when something has drifted.
const fs = require("fs"), path = require("path"), vm = require("vm");
const site = path.join(__dirname, "site");
const expected = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const data = JSON.parse(fs.readFileSync(path.join(site, "data.json"), "utf8"));

// Load static-api.js with just enough browser around it to reach window.MF_PARITY.
const win = { fetch: () => Promise.reject(new Error("no network")), addEventListener() {} };
const doc = { getElementById: () => null, addEventListener() {} };
vm.runInNewContext(fs.readFileSync(path.join(site, "static-api.js"), "utf8"),
  { window: win, document: doc, navigator: {}, indexedDB: undefined, localStorage: undefined,
    URL, Response: class {}, Blob: class {}, Image: class {}, console, setTimeout, Promise, JSON, Math, Object, String, Number, Array, Map, Set, RegExp, Date, parseInt, parseFloat, isNaN });
const P = win.MF_PARITY;
let warn = 0;
const say = m => { warn++; if (warn <= 10) console.log("WARN parity: " + m); };

for (const it of data.items) {
  const calc = P.computeReprice(it);
  const want = expected.reprice[it.id];
  if (want !== undefined && calc.final !== want) say(`lot ${it.lot} recompute JS ${calc.final} vs Python ${want}`);
}
const { rows } = P.listingRows(data.items);
const strip = r => { const o = { ...r }; delete o.Photos; o.Quantity = String(o.Quantity); return o; };
const pyRows = expected.ebay_rows.map(strip), jsRows = rows.map(strip);
if (pyRows.length !== jsRows.length) say(`eBay rows JS ${jsRows.length} vs Python ${pyRows.length}`);
pyRows.forEach((r, i) => {
  for (const k of Object.keys(r)) if (jsRows[i] && String(jsRows[i][k]) !== String(r[k]))
    say(`eBay ${r.SKU} ${k}: JS ${JSON.stringify(jsRows[i][k]).slice(0, 80)} vs Python ${JSON.stringify(r[k]).slice(0, 80)}`);
});
console.log(warn ? `parity: ${warn} difference(s) between static-api.js and scripts/ (see above)` :
  `parity: browser app matches scripts/ (${data.items.length} recomputes, ${rows.length} eBay rows)`);
