// Renders lantern/cover.html to lantern/site/cover.png at 1200x750.
// Not part of build.sh (the cover holds no live data); run by hand if the design changes.
const { chromium } = require("playwright");
const path = require("path");
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 750 } });
  await page.goto("file://" + path.join(__dirname, "cover.html"));
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: path.join(__dirname, "site", "cover.png") });
  await browser.close();
  console.log("wrote lantern/site/cover.png");
})();
