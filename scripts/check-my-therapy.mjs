/* My therapy: sessions with the practitioner's own therapist.
 *
 *   npm run test:mytherapy
 *
 * Expectations come from the documented rule (CLAUDE.md, "My therapy"): the backfill prompt keeps
 * coming back until the reader says the past is all in, "Not now" only puts it off, and after that
 * the reminder fires past 1.5x her usual gap (kept between 14 and 60 days; 35 until there are four
 * sessions to measure). Nothing here is read back from what the functions returned.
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
  const iso = (n) => isoD(addDays(today(), n));
  const setup = (dates, pt) => {
    S = normalize({ clients: [], sessions: [],
      personalTherapy: dates.map((d, i) => ({ _id: "p" + i, date: d })),
      settings: { onboarded: true, features: {}, coach: { off: true, seen: [] }, personalTherapy: pt || {} } });
  };
  const prompt = () => attentionItems().find((i) => /therapist/i.test(i.msg));

  /* ---- 1. the data ---- */
  setup([]);
  ok("normalize seeds an empty log", Array.isArray(S.personalTherapy) && S.personalTherapy.length === 0);
  ok("the schema records this as v13 or later", SCHEMA_VERSION >= 13, SCHEMA_VERSION);
  ok("a backup from a newer build is still refused", validateImport({ clients: [], sessions: [], meta: { schemaVersion: SCHEMA_VERSION + 1 } }).ok === false);

  /* ---- 2. the backfill prompt: on until she says done ---- */
  ok("with nothing logged, Home asks for past sessions", prompt() && /past sessions/i.test(prompt().msg));
  ok("…and offers Not now as well as the calendar", prompt() && prompt().btn2 === "Not now" && /Add dates/.test(prompt().btn));
  await prompt().act2(); await sleep(50);
  ok("Not now hides it today", !prompt());
  ok("…for three days, not for ever", S.settings.personalTherapy.snoozeUntil === iso(3), S.settings.personalTherapy.snoozeUntil);
  S.settings.personalTherapy.snoozeUntil = iso(-1);
  ok("once the snooze has passed it asks again", prompt() && /past sessions/i.test(prompt().msg));
  setup([iso(-400), iso(-380), iso(-30)]);
  ok("logging some past dates is not saying the past is done", prompt() && /past sessions/i.test(prompt().msg));
  ok("…and the prompt counts what is in so far", prompt() && /3 dates/.test(prompt().sub), prompt() && prompt().sub);

  /* ---- 3. the calendar backfill ---- */
  setup([iso(-2)]);
  commits = 0;
  ptBackfillSheet(); await sleep(150);
  const sb = document.querySelector("#sheetBody");
  const day = (d) => sb.querySelector('.ptday[data-d="' + d + '"]');
  ok("a date already logged cannot be ticked again", day(iso(-2)) && day(iso(-2)).disabled && day(iso(-2)).classList.contains("had"));
  const tomorrow = iso(1);
  ok("a day in the future cannot be ticked", !day(tomorrow) || day(tomorrow).disabled);
  /* tick two days in this month (or last, if today is the 1st), then move back a month and tick one more */
  const inMonth = [iso(-1), iso(-3)].filter((d) => d.slice(0, 7) === iso(0).slice(0, 7) && d !== iso(-2));
  for (const d of inMonth) { day(d).click(); await sleep(20); }
  sb.querySelector('[data-nav="-1"]').click(); await sleep(30);
  const prevMonth = (() => { const t = today(); return isoD(new Date(t.getFullYear(), t.getMonth() - 1, 10)); })();
  day(prevMonth).click(); await sleep(20);
  const n = inMonth.length + 1;
  ok("the button counts what is ticked across months", new RegExp("Add " + n + " session").test(sb.querySelector("#ptAdd").textContent), sb.querySelector("#ptAdd").textContent);
  day(prevMonth).click(); await sleep(20); day(prevMonth).click(); await sleep(20);   /* untick, re-tick */
  ok("tapping a ticked day unticks it", new RegExp("Add " + n + " session").test(sb.querySelector("#ptAdd").textContent));
  ok("nothing is written while ticking", S.personalTherapy.length === 1 && commits === 0);
  sb.querySelector("#ptAdd").click(); await sleep(120);
  ok("Add writes every ticked date", S.personalTherapy.length === 1 + n && [prevMonth].concat(inMonth).every((d) => S.personalTherapy.some((x) => x.date === d)));
  ok("…in one save, so one Undo", commits === 1, commits);
  ok("…and adding dates alone does not end the backfill", !S.settings.personalTherapy.backfillDone && !!prompt());

  /* the "that's everything" box, with nothing new ticked, still ends it */
  commits = 0;
  ptBackfillSheet(); await sleep(150);
  const sb2 = document.querySelector("#sheetBody");
  ok("with nothing ticked the button is disabled", sb2.querySelector("#ptAdd").disabled);
  sb2.querySelector("#ptAll").click(); await sleep(30);
  ok("ticking 'that's all' enables it", !document.querySelector("#sheetBody #ptAdd").disabled);
  document.querySelector("#sheetBody #ptAdd").click(); await sleep(120);
  ok("…and saying so ends the backfill prompt", S.settings.personalTherapy.backfillDone === true && commits === 1);

  /* ---- 4. the reminder after the backfill ---- */
  /* fewer than four sessions: 35 days */
  setup([iso(-36)], { backfillDone: true, backfillAt: iso(-100) });
  ok("36 days since the last, no rhythm yet: reminded", prompt() && /36 days/.test(prompt().msg), prompt() && prompt().msg);
  setup([iso(-35)], { backfillDone: true, backfillAt: iso(-100) });
  ok("35 days: not yet", !prompt());
  /* fortnightly: median gap 14 -> 21 days */
  setup([iso(-78), iso(-64), iso(-50), iso(-36), iso(-22)], { backfillDone: true });
  ok("fortnightly sessions remind after 21 days", ptRemindAfter() === 21, ptRemindAfter());
  ok("22 days since the last fortnightly session: reminded", !!prompt());
  setup([iso(-77), iso(-63), iso(-49), iso(-35), iso(-21)], { backfillDone: true });
  ok("21 days: not yet", !prompt());
  /* weekly: 1.5 x 7 = 10.5, floored at 14 */
  setup([iso(-29), iso(-22), iso(-15), iso(-8)], { backfillDone: true });
  ok("weekly sessions never remind before 14 days", ptRemindAfter() === 14, ptRemindAfter());
  /* monthly-ish gaps of 50: 75, capped at 60 */
  setup([iso(-200), iso(-150), iso(-100), iso(-50)], { backfillDone: true });
  ok("long gaps are capped at 60 days", ptRemindAfter() === 60, ptRemindAfter());
  /* the reminder can be put off, and switched off */
  setup([iso(-40)], { backfillDone: true });
  ok("the reminder offers Log it and Not now", prompt() && prompt().btn === "Log it" && prompt().btn2 === "Not now");
  await prompt().act2(); await sleep(50);
  ok("Not now on the reminder puts it off a week", S.settings.personalTherapy.snoozeUntil === iso(7) && !prompt());
  setup([iso(-40)], { backfillDone: true, remind: false });
  ok("reminders switched off: silent", !prompt());
  setup([], { backfillDone: true, backfillAt: iso(-10) });
  ok("done with nothing to add: no reminder until a while has passed", !prompt());
  setup([], { backfillDone: true, backfillAt: iso(-40) });
  ok("…and then one", !!prompt());
  setup([iso(-40)], { backfillDone: true });
  S.settings.features.mytherapy = false;
  ok("feature switched off: no prompts at all", !prompt());

  /* ---- 5. it counts toward nothing ---- */
  setup([iso(-10), iso(-20), iso(-30)], { backfillDone: true });
  const c0 = JSON.stringify(cpdYearHours());
  setup([], { backfillDone: true });
  ok("it adds nothing to the CPD hours", JSON.stringify(cpdYearHours()) === c0);

  /* ---- 6. the screen and the form ---- */
  setup([iso(-10), iso(-400)], { backfillDone: false });
  go("practice", { seg: "mytherapy" }); await sleep(250);
  const crtab = [...document.querySelectorAll("#crtab button")].map((b) => b.dataset.seg);
  ok("My therapy is its own Practice segment, next to Supervision", crtab.indexOf("mytherapy") === crtab.indexOf("supervision") + 1, crtab.join(","));
  ok("it is not inside Supervision's own strip", !document.querySelector('#suptab [data-st="mytherapy"]'));
  ok("the screen shows the logged dates, grouped by year", document.querySelectorAll("#crbody [data-pt]").length === 2 && document.querySelectorAll("#crbody .ptyear").length === 2);
  ok("while the backfill is open the screen says so", !!document.querySelector("#ptBackfill"));
  commits = 0;
  document.querySelector("#ptDone").click(); await sleep(150);
  ok("'That's everything' ends it in one save", S.settings.personalTherapy.backfillDone === true && commits === 1);
  await sleep(100);
  ok("…and the reminder switch takes its place", !!document.querySelector("#ptRemind") && !document.querySelector("#ptBackfill"));
  document.querySelector("#ptLog").click(); await sleep(150);
  document.querySelector("#pt_date").value = iso(-10);
  document.querySelector("#ptSave").click(); await sleep(100);
  ok("the form refuses a date already logged", S.personalTherapy.length === 2);
  document.querySelector("#pt_date").value = iso(-5);
  document.querySelector("#ptSave").click(); await sleep(200);
  ok("…and saves a new one", S.personalTherapy.some((x) => x.date === iso(-5)) && S.personalTherapy.length === 3);
  ok("APP_MAP lists the screen", APP_MAP.find((t) => t.tab === "practice").rows.some((r) => r[0] === "mytherapy"));

  /* ---- 7. Home shows the prompt with both buttons, and Not now works from the card ---- */
  setup([], {});
  /* Home with nothing at all logged is the welcome screen, not the feed - give it one session */
  S.clients.push({ _id: "c1", code: "AB", status: "Ongoing", rate: 0 });
  S.sessions.push({ _id: "s1", client: "AB", num: 1, date: iso(-3), time: "10:00", mode: "In-person", location: "At home", notes: "Y", attendConfirmed: true });
  go("home"); await sleep(250);
  const card = [...document.querySelectorAll(".acard")].find((c) => /therapist/i.test(c.textContent));
  ok("Home shows the backfill card", !!card);
  ok("…with a Not now button", card && card.querySelector(".a2") && /Not now/.test(card.querySelector(".a2").textContent));
  card.querySelector(".a2").click(); await sleep(250);
  ok("tapping it takes the card away", ![...document.querySelectorAll(".acard")].some((c) => /therapist/i.test(c.textContent)));

  return out;
});

await browser.close(); srv.close();
const bad = results.filter((r) => !r.ok);
bad.forEach((r) => console.log(`  ✗ ${r.name}${r.detail ? "  [" + r.detail + "]" : ""}`));
[...new Set(errs)].slice(0, 5).forEach((e) => console.log("  " + e));
if (!bad.length && !errs.length) console.log(`${results.length}/${results.length} my-therapy checks passed`);
else console.log(`\n${bad.length} failed of ${results.length}${errs.length ? `, ${errs.length} page error(s)` : ""}`);
process.exit(bad.length || errs.length ? 1 : 0);
