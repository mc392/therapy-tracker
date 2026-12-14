/* Making Tax Digital: who is in, when updates are due, the year-to-date figures, the sent tick,
 * the reminders and the guided flow.
 *
 *   npm run test:mtd
 *
 * Expectations come from HMRC's rules, written out here longhand: the start dates and thresholds,
 * the 7th of the month after each quarter, and "an update is the year so far". The income in each
 * fixture is counted here from the sessions it generates, never read back from the app.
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
await page.clock.setFixedTime(new Date("2026-12-14T10:00:00"));
await page.addInitScript(() => { try { localStorage.setItem("tt_whatsnew", "999"); } catch (e) {} });
await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "load" });
await page.waitForFunction(() => typeof window.normalize === "function" && typeof window.go === "function");
/* Wait for the app to finish booting: its own loadState() replaces S and draws Home, and doing
   that after the checks below have set up their practice is a race that loses one run in four. */
await page.waitForFunction(() => { const m = document.getElementById("main"); return m && m.childElementCount > 0; }, null, { timeout: 15000 });
await page.waitForTimeout(300);

const results = await page.evaluate(async () => {
  const out = [];
  const ok = (name, cond, detail) => out.push({ name, ok: !!cond, detail: detail == null ? "" : String(detail) });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let commits = 0;
  window.commit = async () => { commits++; return true; };
  /* Sessions every weekday from `from` until today, at `fee`, paid on the day. */
  const weekdays = (fromISO, fee, toISO) => {
    const out = []; let d = parseD(fromISO); const end = toISO ? parseD(toISO) : today(); let i = 0;
    while (d <= end) {
      const wd = d.getDay();
      if (wd >= 1 && wd <= 5) { const iso = isoD(d);
        out.push({ _id: "s" + (i++), client: "AB", num: i, date: iso, time: "10:00", location: "At home",
          room: "-", notes: "Y", attendConfirmed: true, roomPaid: "n/a", paidDate: iso }); }
      d = addDays(d, 1);
    }
    return out;
  };
  const setup = (sessions, fee, extraSettings) => {
    S = normalize({
      clients: [{ _id: "c1", code: "AB", status: "Ongoing", category: "Active", rate: fee }],
      rooms: [{ _id: "r1", location: "At home", rate: 0, due: "n/a", billing: "session" }],
      roomRateHistory: [{ _id: "h1", location: "At home", effectiveFrom: "2000-01-01", rate: 0 }],
      rateHistory: [{ _id: "q1", client: "AB", effectiveFrom: "2000-01-01", rate: fee }],
      clientCategories: [{ status: "Ongoing", category: "Active" }],
      sessions, settings: Object.assign({ onboarded: true, taxAck: true, taxBasis: "cash", features: {},
        coach: { off: true, seen: [] } }, extraSettings || {}) });
    tyMemoClear();
  };
  /* Income per tax year, counted here from the generated sessions. */
  const incomeIn = (sessions, fee, ty) => { const sy = +ty.slice(0, 4);
    const a = new Date(sy, 3, 6), b = new Date(sy + 1, 3, 5);
    return sessions.filter((s) => { const d = parseD(s.date); return d >= a && d <= b; }).length * fee; };
  /* HMRC's rule, longhand: the first of these whose year was over its threshold. */
  const RULE = [["2026-27", "2024-25", 50000], ["2027-28", "2025-26", 30000], ["2028-29", "2026-27", 20000]];

  /* --- A: about £39k a year since April 2024 - under £50k in 2024-25, over £30k in 2025-26. */
  let ss = weekdays("2024-04-08", 150); setup(ss, 150);
  let exp = RULE.find((r) => tyBounds(r[1]).end < today() && incomeIn(ss, 150, r[1]) > r[2]);
  let v = mtdCheck();
  ok("A: 2024-25 is counted from the sessions", Math.round(v.rows[0].inc) === incomeIn(ss, 150, "2024-25"), v.rows[0].inc + " vs " + incomeIn(ss, 150, "2024-25"));
  ok("A: in from the first year whose test year was over its threshold (" + (exp && exp[0]) + ")", v.kind === "in" && exp && v.start === exp[0] && !v.atLatest, JSON.stringify({ kind: v.kind, start: v.start }));
  ok("A: with no answer given, the app goes by its suggestion", mtdStartYear() === "2027-28" && !mtdApplies("2026-27") && mtdApplies("2027-28"));
  ok("A: not yet in, so nothing is outstanding in 2026-27", mtdOutstanding().length === 0);
  ok("A: and Tax › Now asks her to confirm it", taxMoments().some((m) => m.id === "mtd-status"));

  /* --- B: the same practice, but its records only start in September 2025. */
  ss = weekdays("2025-09-01", 150); setup(ss, 150);
  v = mtdCheck();
  ok("B: no records for 2024-25 - cannot tell", v.rows[0].res === "unknown" && v.rows[0].cover === "none");
  ok("B: 2025-26 is part-year and under £30k - cannot tell, not 'no'", v.rows[1].cover === "partial" && v.rows[1].res === "unknown", v.rows[1].res + " " + Math.round(v.rows[1].inc));
  const sofar = incomeIn(ss, 150, "2026-27"), b = tyBounds("2026-27");
  const projected = sofar / ((today() - b.start) / (b.end - b.start));
  ok("B: 2026-27 is projected from the year so far", Math.abs(v.rows[2].proj - projected) < 1, Math.round(v.rows[2].proj) + " vs " + Math.round(projected));
  ok("B: on track for 2028-29, flagged as 'at the latest'", v.kind === "likely" && v.start === "2028-29" && v.atLatest, JSON.stringify({ kind: v.kind, start: v.start, atLatest: v.atLatest }));

  /* --- C: a small practice. £60 a week is about £3k a year. */
  ss = []; for (let d = parseD("2024-04-08"); d <= today(); d = addDays(d, 7)) ss.push({ _id: "w" + ss.length, client: "AB", date: isoD(d), time: "10:00", location: "At home", notes: "Y", attendConfirmed: true, roomPaid: "n/a", paidDate: isoD(d) });
  setup(ss, 60);
  v = mtdCheck();
  ok("C: under every threshold - not in", v.kind === "no" && mtdStartYear() === null, v.kind);
  ok("C: no MTD prompt at all", !taxMoments().some((m) => /^mtd-/.test(m.id)));
  setup(ss, 60, { mtd: { extra: 30000 } });
  v = mtdCheck();
  ok("C + £30,000 of rental income: 2025-26 is over £30k, so in from 2027-28", v.kind === "in" && v.start === "2027-28", v.kind + " " + v.start);

  /* --- D: about £62k a year - in from 6 April 2026. */
  ss = weekdays("2024-04-08", 240); setup(ss, 240);
  v = mtdCheck();
  ok("D: 2024-25 over £50k - in from 2026-27", v.kind === "in" && v.start === "2026-27", Math.round(v.rows[0].inc));
  const due = mtdQuarters("2026-27").map((q) => isoD(mtdDue(q))).join(",");
  ok("updates are due 7 Aug, 7 Nov, 7 Feb, 7 May", due === "2026-08-07,2026-11-07,2027-02-07,2027-05-07", due);
  let o = mtdOutstanding();
  ok("D: on 14 Dec 2026, Q1 and Q2 have closed and are outstanding", o.length === 2 && o[0].q.n === 1 && o[1].q.n === 2, o.map((x) => x.q.n).join(","));
  /* year to date: each quarter's figure is quarters 1..n added up, and also the range itself */
  const rows = mtdRows("2026-27");
  let sumT = 0, bad = [];
  rows.forEach((r) => { sumT += r.income.turnover;
    if (Math.abs(r.yearToDate.income.turnover - sumT) > 0.02) bad.push("Q" + r.period + " sum");
    const direct = mtdTurnover(tyBounds("2026-27").start, parseD(r.to));
    if (Math.abs(r.yearToDate.income.turnover - direct) > 0.02) bad.push("Q" + r.period + " range");
    if (r.yearToDate.from !== "2026-04-06") bad.push("Q" + r.period + " from"); });
  ok("year to date = the quarters added up = the range 6 Apr to the quarter's end", !bad.length, bad.join(" "));
  ok("Q2's year to date is the sessions from 6 Apr to 5 Oct", Math.round(mtdYTD("2026-27", 2).income) === ss.filter((s) => { const d = parseD(s.date); return d >= parseD("2026-04-06") && d <= parseD("2026-10-05"); }).length * 240);
  /* the .csv: the same rows as before, with the year to date beside each */
  const real = window.download; let cap = null; window.download = (n, t) => { cap = t; };
  mtdExportCSV("2026-27"); window.download = real;
  const lines = cap.replace(/^﻿/, "").split("\n"), hdr = lines[0].split(",");
  const yi = hdr.indexOf("yearToDate");
  const q2t = lines.find((l) => l.split(",")[2] === "2" && /Turnover/.test(l));
  ok("the .csv keeps 11 rows per quarter and adds a yearToDate column", lines.length === 1 + 44 + 1 && yi === hdr.length - 1, lines.length + " lines, yearToDate at " + yi);
  ok("the .csv's Q2 turnover year to date is Q1 + Q2", q2t && Math.abs(+q2t.split(",")[yi] - (rows[0].income.turnover + rows[1].income.turnover)) < 0.02, q2t);
  /* reminders: not dismissible, until sent */
  let ids = taxMoments().map((m) => m.id);
  ok("D: Tax › Now carries both outstanding quarters", ids.includes("mtd-q1-2026-27") && ids.includes("mtd-q2-2026-27"), ids.join(","));
  S.settings.taxMoments = { "mtd-q1-2026-27": "2026-12-01" };
  ok("…and a dismissal cannot hide an update still owed", taxMoments().some((m) => m.id === "mtd-q1-2026-27"));
  ok("…and the card has no Dismiss link", taxMoments().find((m) => m.id === "mtd-q1-2026-27").keep === true);
  const att = attentionItems().find((it) => /MTD update/.test(it.msg));
  ok("D: Home raises the overdue update", att && /was due/.test(att.msg) && att.cls === "bad", att && att.msg);
  await mtdMarkSent("2026-27", 1, "2026-08-01");
  o = mtdOutstanding();
  ok("marking Q1 sent leaves only Q2", o.length === 1 && o[0].q.n === 2);
  /* her answer beats the app's suggestion */
  S.settings.mtd.from = "2027-28";
  ok("her answer 'from 2027-28' overrides the suggestion", !mtdApplies("2026-27") && mtdOutstanding().length === 0);
  S.settings.mtd.from = "no";
  ok("her answer 'not in it' switches every reminder off", mtdOutstanding().length === 0 && !taxMoments().some((m) => /^mtd-/.test(m.id)));
  delete S.settings.mtd.from;

  /* --- the screen and the guided flow, pressed for real */
  if (_flow) flowClose();   /* a first-run overlay (setup, What's new) would otherwise own the flow */
  go("tax", { seg: "mtd" }); await sleep(200);
  const m = document.querySelector("main");
  ok("the screen shows the status, the update to send and four quarters",
    m.querySelector("#mtdStatus") && m.querySelector("#mtdSend") && m.querySelectorAll(".qrow").length === 4);
  ok("the update to send is Q2, as income and expenses to date", /Quarter 2/.test(m.querySelector("#mtdSend").textContent) && /6 Apr 2026/.test(m.querySelector("#mtdSend").textContent));
  m.querySelector("#mtdGo").click(); await sleep(200);
  ok("the walkthrough opens", document.getElementById("ovRoot").classList.contains("show") && /Q2/.test(document.getElementById("ovTtl").textContent), document.getElementById("ovTtl").textContent);
  const before = commits;
  for (let i = 0; i < 4; i++) { document.getElementById("ovNext").click(); await sleep(120);
    ok("walkthrough step " + (i + 2) + " shows", document.getElementById("ovRoot").classList.contains("show")); }
  ok("nothing is saved before the last button", commits === before);
  document.getElementById("ovNext").click(); await sleep(250);
  ok("the last button marks Q2 sent, once", S.settings.mtd.sent["2026-27:2"] === isoD(today()) && commits === before + 1);
  ok("…and nothing is outstanding now", mtdOutstanding().length === 0);
  /* the guide sheet */
  mtdCheckSheet(); await sleep(150);
  const sb = document.querySelector("#sheetBody");
  ok("the guide lists the three start dates against her figures", sb.querySelectorAll(".list-item").length === 3 && /2024-25/.test(sb.textContent));
  sb.querySelector('#mtdFrom button[data-f="2026-27"]').click(); await sleep(150);
  ok("choosing what HMRC said saves it", S.settings.mtd.from === "2026-27");
  closeSheet(); await sleep(150);

  /* --- April: the old year's Q4 is due 7 May, so the screen opens on the old year */
  return out;
});

let fail = results.filter((r) => !r.ok);
results.forEach((r) => console.log((r.ok ? "✓ " : "✗ ") + r.name + (r.ok || !r.detail ? "" : "  — " + r.detail)));

/* The year switch, on a date in April when last year's fourth update is still to send. */
await page.clock.setFixedTime(new Date("2027-04-20T10:00:00"));
const april = await page.evaluate(async () => {
  S.settings.mtd = { from: "2026-27", sent: { "2026-27:1": "2026-08-01", "2026-27:2": "2026-11-01", "2026-27:3": "2027-02-01" } };
  tyMemoClear(); mtdYearSel = null;
  const r = { cur: curTaxYear(), def: mtdDefaultYear() };
  go("tax", { seg: "mtd" }); await new Promise((x) => setTimeout(x, 200));
  r.onScreen = document.querySelector("#mtdYears button.on").dataset.y;
  r.send = document.querySelector("#mtdSend").textContent;
  S.settings.mtd.sent["2026-27:4"] = "2027-04-20"; mtdYearSel = null;
  r.after = mtdDefaultYear();
  return r;
});
const aprilOk = april.cur === "2027-28" && april.def === "2026-27" && april.onScreen === "2026-27" && /Quarter 4/.test(april.send) && april.after === "2027-28";
console.log((aprilOk ? "✓ " : "✗ ") + "in April the screen opens on last year until its Q4 update is sent" + (aprilOk ? "" : "  — " + JSON.stringify(april)));
if (!aprilOk) fail.push(1);

if (errs.length) { console.log("Errors:\n  " + errs.join("\n  ")); }
await browser.close(); srv.close();
const n = results.length + 1;
if (fail.length || errs.length) { console.log(`\n${fail.length} of ${n} MTD checks failed`); process.exit(1); }
console.log(`\nAll ${n} MTD checks passed`);
