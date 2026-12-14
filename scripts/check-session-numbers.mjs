/* Session numbers: finding duplicates, gaps, blanks and backwards runs, and the tidy-up.
 *
 *   npm run test:numbers
 *
 * Expectations are written from the rule (numbered in date order, one apart, anchored on the
 * earliest numbered session; a duplicate moves the LATER session up and everything after it),
 * never read back from what numTidyPlan() returned.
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
  /* sessions as [client, date, num] - num "" means blank */
  const setup = (rows) => {
    S = normalize({
      clients: [...new Set(rows.map((r) => r[0]))].map((c) => ({ code: c, status: "Ongoing" })),
      sessions: rows.map((r, i) => ({ _id: "s" + i, client: r[0], date: r[1], time: r[3] || "10:00", num: r[2],
        mode: "In-person", location: "At home", notes: "Y", attendConfirmed: true })),
      settings: { onboarded: true, features: {}, coach: { off: true, seen: [] } }
    });
  };
  const nums = (c) => S.sessions.filter((s) => s.client === c).sort((a, b) => a.date < b.date ? -1 : 1).map((s) => s.num).join(",");
  const plan = (c) => numTidyPlan(c.toLowerCase());

  /* ---- 1. clean data: nothing proposed, nothing on Home ---- */
  setup([["AB", "2026-01-05", 1], ["AB", "2026-01-12", 2], ["AB", "2026-01-19", 3]]);
  ok("a clean sequence proposes nothing", plan("AB") === null);
  ok("…and raises no Home prompt", !attentionItems().some((i) => /Session numbers/.test(i.msg)));

  /* ---- 2. a duplicate: the LATER one moves up, and everything after it ---- */
  setup([["AB", "2026-01-05", 4], ["AB", "2026-01-12", 5], ["AB", "2026-01-19", 5], ["AB", "2026-01-26", 6], ["AB", "2026-02-02", 7]]);
  let p = plan("AB");
  ok("a duplicate is found", p && p.issues.some((i) => i.k === "dup" && i.n === 5));
  const want = { s0: 4, s1: 5, s2: 6, s3: 7, s4: 8 };   /* earliest keeps #4; later #5 -> #6; the rest shift up */
  ok("the earlier of the two keeps its number", p && !p.changes.some((c) => c.s._id === "s1"));
  ok("the later one and every later session move up by one",
    p && p.changes.length === 3 && p.changes.every((c) => want[c.s._id] === c.to), p && p.changes.map((c) => c.s._id + ">" + c.to).join(" "));
  ok("it is pre-ticked", p && !p.onlyGaps);
  ok("Home raises it without anybody going looking", attentionItems().some((i) => /Session numbers need tidying/.test(i.msg)));

  /* ---- 3. a gap: offered, closed downwards, but NOT pre-ticked ---- */
  setup([["CD", "2026-01-05", 1], ["CD", "2026-01-12", 2], ["CD", "2026-01-19", 4], ["CD", "2026-01-26", 5]]);
  p = plan("CD");
  ok("a gap is found", p && p.issues.some((i) => i.k === "gap" && i.n === 3));
  ok("closing it moves the later sessions down", p && p.changes.map((c) => c.to).join(",") === "3,4");
  ok("a gap alone is not pre-ticked (it may be a session never logged)", p && p.onlyGaps);

  /* ---- 4. a blank takes its place; numbering starting above 1 is respected ---- */
  setup([["EF", "2026-01-05", 12], ["EF", "2026-01-12", ""], ["EF", "2026-01-19", 13]]);
  p = plan("EF");
  ok("a blank number is found", p && p.issues.some((i) => i.k === "blank"));
  ok("history starting at #12 keeps starting at #12", p && p.changes.map((c) => c.s._id + ">" + c.to).join(" ") === "s1>13 s2>14",
    p && p.changes.map((c) => c.s._id + ">" + c.to).join(" "));

  /* ---- 5. numbers running backwards follow the dates ---- */
  setup([["GH", "2026-01-05", 1], ["GH", "2026-01-12", 3], ["GH", "2026-01-19", 2]]);
  p = plan("GH");
  ok("backwards numbers are found", p && p.issues.some((i) => i.k === "order"));
  ok("they end up in date order", p && p.changes.map((c) => c.s._id + ">" + c.to).join(" ") === "s1>2 s2>3");

  /* ---- 6. the sheet applies only what is ticked, in one save ---- */
  setup([["AB", "2026-01-05", 1], ["AB", "2026-01-12", 1], ["AB", "2026-01-19", 2],
         ["CD", "2026-01-05", 1], ["CD", "2026-01-19", 3]]);
  commits = 0;
  numTidySheet(); await sleep(150);
  const boxes = [...document.querySelectorAll("#sheetBody [data-tick]")];
  ok("the sheet lists both clients", boxes.length === 2);
  ok("the duplicate is ticked and the gap is not",
    boxes.find((b) => b.dataset.tick === "ab").checked && !boxes.find((b) => b.dataset.tick === "cd").checked);
  document.querySelector("#ntGo").click(); await sleep(150);
  ok("the ticked client is renumbered", nums("AB") === "1,2,3", nums("AB"));
  ok("the unticked client is left alone", nums("CD") === "1,3", nums("CD"));
  ok("all of it is one save (one Undo)", commits === 1, commits);

  /* ---- 7. "leave it" stays quiet until something NEW goes wrong ---- */
  numTidySheet(); await sleep(150);
  document.querySelector('#sheetBody [data-leave="cd"]').click(); await sleep(150);
  ok("a client left as it is drops off the list", numTidyPlans().length === 0);
  S.sessions.push({ _id: "new1", client: "CD", date: "2026-01-26", time: "10:00", num: 4, notes: "Y", attendConfirmed: true });
  ok("adding the next session after a deliberate gap does not re-raise it", numTidyPlans().length === 0);
  S.sessions.push({ _id: "new2", client: "CD", date: "2026-02-02", time: "10:00", num: 4, notes: "Y", attendConfirmed: true });
  ok("a new duplicate for that client does", numTidyPlans().length === 1);
  ok("…and the data check still shows the left one when asked for everything", numTidyPlans({ all: true }).length === 1);

  /* ---- 8. the session form offers the way out from a blocking duplicate ---- */
  setup([["AB", "2026-01-05", 1], ["AB", "2026-01-12", 1]]);
  sessionForm(S.sessions[1]); await sleep(200);
  document.querySelector("#sheetBody #save").click(); await sleep(200);
  ok("saving an existing duplicate offers the tidy-up", !!document.querySelector("#f_numTidy"));
  document.querySelector("#f_numTidy").click(); await sleep(200);
  ok("…which opens it for that client", document.querySelectorAll("#sheetBody [data-tick]").length === 1);
  closeSheet(); await sleep(60);

  return out;
});

await browser.close(); srv.close();
const bad = results.filter((r) => !r.ok);
bad.forEach((r) => console.log(`  ✗ ${r.name}${r.detail ? "  [" + r.detail + "]" : ""}`));
[...new Set(errs)].slice(0, 5).forEach((e) => console.log("  " + e));
if (!bad.length && !errs.length) console.log(`${results.length}/${results.length} session-number checks passed`);
else console.log(`\n${bad.length} failed of ${results.length}${errs.length ? `, ${errs.length} page error(s)` : ""}`);
process.exit(bad.length || errs.length ? 1 : 0);
