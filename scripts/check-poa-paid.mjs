/* Recording what was actually paid on account, through the real sheet.
 *
 *   npm run test:poapaid
 *
 * The engine half is in tests/tax-tests.js (3e). This one presses the buttons: the sheet asks for
 * each part of a January payment, asks why when the instalment is short, and what it saves moves
 * the July instalment and the January balancing payment by the rule - never by a pasted figure.
 */
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, extname } from "node:path";

let chromium;
try { ({ chromium } = await import("playwright")); }
catch {
  console.error("This needs Playwright, which is not a dependency of this repo on purpose.\n" +
    "  npm i --no-save playwright\nthen run this again.");
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(root, "TherapyTracker-web");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };

const srv = createServer((rq, rs) => {
  const p = decodeURIComponent(rq.url.split("?")[0]);
  const f = join(webDir, p === "/" ? "index.html" : p);
  if (!f.startsWith(webDir) || !existsSync(f)) { rs.writeHead(404); rs.end(); return; }
  rs.writeHead(200, { "content-type": MIME[extname(f)] || "text/plain" });
  rs.end(readFileSync(f));
});
await new Promise((r) => srv.listen(0, r));
const port = srv.address().port;

const CHROME = process.env.CHROMIUM_PATH ||
  ["/opt/pw-browsers/chromium-1194/chrome-linux/chrome", "/opt/pw-browsers/chromium/chrome"]
    .find((p) => existsSync(p)) || undefined;
const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errs = [];
page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errs.push("console: " + m.text()); });
await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "load" });
await page.waitForFunction(() => typeof window.normalize === "function" && typeof window.go === "function");

const results = await page.evaluate(async () => {
  const out = [];
  const ok = (name, cond, detail) => out.push({ name, ok: !!cond, detail: detail == null ? "" : String(detail) });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let commits = 0;
  window.commit = async () => { commits++; return true; };
  /* HMRC assessed 2025-26 at £6,000 and set nothing else, so 2026-27 owes two instalments of
     £3,000 (31 Jan and 31 Jul 2027), and 31 Jan 2027 also carries 2025-26's balancing payment. */
  const setup = (extra) => {
    S = normalize({ clients: [], sessions: [],
      settings: Object.assign({ onboarded: true, taxAck: true, features: {}, coach: { off: true, seen: [] },
        taxYears: { "2025-26": { liability: 6000, filed: true } } }, extra || {}) });
    tyMemoClear();
  };
  const row = (iso) => taxTimeline().find((r) => r.iso === iso);
  const open = async (iso) => { taxDueSheet(iso); await sleep(150); return document.querySelector("#sheetBody"); };

  setup();
  const each = poaTowards("2026-27").each;
  ok("the fixture owes two instalments of £3,000", each === 3000, each);
  let sb = await open("2027-01-31");
  const parts = [...sb.querySelectorAll(".tdPart")].map((i) => i.dataset.k + "=" + i.value);
  ok("a January date asks for each part on its own line", parts.length === 2 && parts.includes("poa1=3000") && parts.some((p) => /^balancing=/.test(p)), parts.join(" "));
  ok("no question while the instalment is as due", sb.querySelector("#tdLess").style.display === "none");
  const inp = sb.querySelector('.tdPart[data-k="poa1"]');
  inp.value = "1800"; inp.dispatchEvent(new Event("input")); await sleep(30);
  ok("a smaller instalment asks why", sb.querySelector("#tdLess").style.display !== "none" && /1,200/.test(sb.querySelector("#tdLessMsg").textContent), sb.querySelector("#tdLessMsg").textContent);
  ok("…defaulting to 'I reduced my payments on account'", sb.querySelector('input[name="tdWhy"]:checked').value === "claim");
  const bal = +sb.querySelector('.tdPart[data-k="balancing"]').value;
  sb.querySelector("#tdPaid").click(); await sleep(200);
  const rec = S.settings.taxPaid["2027-01-31"];
  ok("the record keeps the instalment apart from the total", rec && rec.poa === 1800 && Math.abs(rec.amount - (1800 + bal)) < 0.01, JSON.stringify(rec));
  ok("a reduction is recorded as a claim on 2026-27", S.settings.taxYears["2026-27"] && S.settings.taxYears["2026-27"].poaClaim === 1800);
  ok("…so July now expects £1,800, not £3,000", Math.round(row("2027-07-31").total) === 1800, row("2027-07-31").total);
  ok("…and January 2028 wants the bill less the two instalments as paid",
    Math.abs(taxSchedule("2026-27").jan.balancing - (taxLiability("2026-27").total - 3600)) < 1, taxSchedule("2026-27").jan.balancing);
  ok("one save", commits === 1, commits);

  /* "just this once" */
  setup(); commits = 0;
  sb = await open("2027-01-31");
  const i2 = sb.querySelector('.tdPart[data-k="poa1"]'); i2.value = "1800"; i2.dispatchEvent(new Event("input")); await sleep(30);
  sb.querySelector('input[name="tdWhy"][value="once"]').click();
  sb.querySelector("#tdPaid").click(); await sleep(200);
  ok("'just this once' records no claim", !(S.settings.taxYears["2026-27"] || {}).poaClaim);
  ok("…July stays at £3,000", Math.round(row("2027-07-31").total) === 3000);
  ok("…and the £1,200 shortfall lands in January 2028",
    Math.abs(taxSchedule("2026-27").jan.balancing - (taxLiability("2026-27").total - 1800 - 3000)) < 1);

  /* a paid date can be corrected */
  sb = await open("2027-01-31");
  ok("a paid date offers 'Change what was paid'", !!sb.querySelector("#tdEdit"));
  sb.querySelector("#tdEdit").click(); await sleep(150);
  sb = document.querySelector("#sheetBody");
  ok("…which opens the parts with what was paid", sb.querySelector('.tdPart[data-k="poa1"]') && sb.querySelector('.tdPart[data-k="poa1"]').value === "1800");
  const i3 = sb.querySelector('.tdPart[data-k="poa1"]'); i3.value = "3000"; i3.dispatchEvent(new Event("input")); await sleep(30);
  sb.querySelector("#tdPaid").click(); await sleep(200);
  ok("…and saving the correction updates the record", S.settings.taxPaid["2027-01-31"].poa === 3000);

  /* July: only an instalment, one field */
  setup();
  sb = await open("2027-07-31");
  ok("July asks for the instalment alone", sb.querySelectorAll(".tdPart").length === 1);
  closeSheet(); await sleep(50);

  /* the screen draws with all of this in place */
  setup({ taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 7800, poa: 1800 } }, taxYears: { "2025-26": { liability: 6000, filed: true }, "2026-27": { poaClaim: 1800 } } });
  go("tax", { seg: "payments" }); await sleep(300);
  ok("Pot & payments draws", !!document.querySelector("#main .card") && !/Something went wrong/i.test(document.querySelector("#main").textContent));

  return out;
});

await browser.close(); srv.close();
const bad = results.filter((r) => !r.ok);
bad.forEach((r) => console.log(`  ✗ ${r.name}${r.detail ? "  [" + r.detail + "]" : ""}`));
[...new Set(errs)].slice(0, 5).forEach((e) => console.log("  " + e));
if (!bad.length && !errs.length) console.log(`${results.length}/${results.length} paid-on-account checks passed`);
else console.log(`\n${bad.length} failed of ${results.length}${errs.length ? `, ${errs.length} page error(s)` : ""}`);
process.exit(bad.length || errs.length ? 1 : 0);
