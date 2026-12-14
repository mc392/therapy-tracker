/* ============================================================================
   GroundWork - tax engine test suite
   ============================================================================

   HOW TO RUN
     1. Serve the app:  python -m http.server 8899 --directory TherapyTracker-web
        (or use the "therapy-tracker" entry in .claude/launch.json)
     2. Open http://127.0.0.1:8899 and wait for it to finish loading.
     3. Paste this whole file into the browser console and press Enter.
        It prints a table and returns a summary object.

   Not served with the app on purpose - this file lives outside TherapyTracker-web/
   so it never deploys to GitHub Pages.

   WHY THE EXPECTED VALUES ARE SPELLED OUT LONGHAND
     Every expectation below is computed from the HMRC rule, not read off the app.
     That is the whole point. Two real bugs were found this way, and one of them
     (payment dates a year early) initially PASSED a test that had been written by
     copying what the app produced. If a test ever needs updating because the app
     changed, re-derive the number from the rule - do not paste in what the code
     now returns.

   DATE-DEPENDENT BY DESIGN
     TY is 2026-27 and several tests rely on it being the year IN PROGRESS -
     the projection, the pot's "earned so far", and the 60-day grace window on
     a missed payment date. Once the real date passes 5 Apr 2027 those need
     re-anchoring to whatever the current year is.

   RULES ENCODED HERE (2026-27; thresholds frozen to 2027-28)
     Personal allowance   12,570, tapered £1 for every £2 over 100,000
     Basic 20% to 50,270 · Higher 40% to 125,140 · Additional 45% above
     Class 4 NIC          6% between 12,570 and 50,270, then 2%
     Class 2 NIC          not mandatory from 2024/25; payable voluntarily below
                          the Small Profits Threshold (6,725) at £3.50/wk
     Scotland             19% to 15,397 · 20% to 27,491 · 21% to 43,662
                          42% to 75,000 · 45% to 125,140 · 48% above
     Student loans        Plan 1 26,065 · Plan 2 28,470 · Plan 4 32,745
                          Plan 5 25,000 all at 9%; Postgraduate 21,000 at 6%
     Payments on account  due once the liability passes 1,000; two instalments of
                          50%; Class 2 and student loan are never included.
                          A claim to reduce them (SA303) defers tax to January
                          pound for pound - it never reduces the tax itself
     Assessments          a liability entered from a filed return replaces the
                          estimate everywhere; instalments HMRC actually set
                          beat the calculated ones, and a claim beats both
     Deadlines            balancing payment 31 Jan FOLLOWING THE END of the tax
                          year (2026-27 -> 31 Jan 2028), second instalment 31 Jul
     Use of home          simplified £10 (25-50 hrs/mo), £18 (51-100), £26 (101+)

   The suite never calls commit(), and restores the live state when it finishes.

   CANCELLATION CHARGING (schema v5, Aug 2026) - covered in section 9 (T9, Aug 2026)
     derive() returns rate = fullRate x cancelPct/100, where cancelPct is STAMPED on the
     session (s.cancelCharge) rather than read from the policy. Section 9 exercises that
     multiplication directly, the policy-resolution helper it is stamped from, and the
     reconciliation invariant (breakdown = MTD quarters = tyNet) with mixed charge
     percentages spread across all four quarters on both the cash and accruals bases.
   ============================================================================ */
(function () {
  "use strict";
  if (typeof S === "undefined" || S === null) {
    console.error("Load the app first - S is not initialised.");
    return;
  }

  var savedState = JSON.parse(JSON.stringify(S));
  var savedPension = pensionPcm();
  var TY = "2026-27";

  /* ---------- harness ---------- */
  var results = [];
  function run(name, fn) {
    try {
      var r = fn(), pass;
      if (r.pass !== undefined && r.exp === undefined) pass = r.pass;
      else if (typeof r.exp === "number" && typeof r.act === "number") pass = Math.abs(r.act - r.exp) <= (r.tol || 0.01);
      else if (r.exp !== undefined) pass = (r.act === r.exp);
      else pass = r.pass !== false;
      results.push({ name: name, pass: pass, exp: r.exp, act: r.act, note: r.note || "" });
    } catch (e) {
      results.push({ name: name, pass: false, exp: "-", act: "THREW " + e.message, note: "" });
    }
  }
  var num = function (v) { return typeof v === "number" ? Math.round(v * 100) / 100 : v; };

  /* ---------- scenario builders ---------- */
  function mkState(o) {
    o = o || {};
    var st = {
      clients: [{ _id: "c1", code: "AB", status: "Ongoing", category: "Active", rate: o.fee || 60 },
                { _id: "c2", code: "CD", status: "Finished", category: "Finished", rate: o.fee || 60 }],
      rooms: o.rooms || [{ _id: "r1", location: "At home", rate: 0, due: "n/a", billing: "session" }],
      roomRateHistory: o.roomRateHistory || [{ _id: "h1", location: "At home", effectiveFrom: "2000-01-01", rate: 0 }],
      roomRentHistory: o.roomRentHistory || [],
      rateHistory: [{ _id: "q1", client: "AB", effectiveFrom: "2000-01-01", rate: o.fee || 60 },
                    { _id: "q2", client: "CD", effectiveFrom: "2000-01-01", rate: o.fee || 60 }],
      clientCategories: [{ status: "Ongoing", category: "Active" }, { status: "Finished", category: "Finished" }],
      sessions: o.sessions || [], supervision: o.supervision || [], peerSupervision: o.peerSupervision || [],
      expenses: o.expenses || [], otherIncome: o.otherIncome || [], paidCharges: o.paidCharges || {},
      settings: Object.assign({
        onboarded: true, betaAck: true,
        taxBasis: o.basis || "accruals", taxRegion: o.region || "rUK",
        studentLoan: o.studentLoan || "none", class2Voluntary: !!o.class2Voluntary,
        useOfHome: o.useOfHome || { years: {} }, features: {}
      }, o.settings || {})
    };
    S = normalize(st);
    setPensionPcm(o.pension || 0);
    return S;
  }
  /* n weekly sessions, paid on the day unless told otherwise */
  function mkSessions(n, startISO, fee, opts) {
    opts = opts || {};
    var out = [], d = parseD(startISO);
    for (var i = 0; i < n; i++) {
      var iso = isoD(d);
      out.push({
        _id: "s" + i + "_" + iso, client: opts.client || "AB", num: i + 1, date: iso, time: "10:00",
        location: opts.location || "At home", room: "-", notes: "Y", roomPaid: "n/a",
        paidDate: opts.unpaid ? "" : (opts.paidOffsetDays ? isoD(addDays(d, opts.paidOffsetDays)) : iso)
      });
      d = addDays(d, 7);
    }
    return out;
  }

  /* =========================================================================
     1. Income tax, National Insurance, student loans, pension relief
     ========================================================================= */
  var base = function (p) { mkState({}); return ukTax(p, TY); };

  run("IT: nil profit", function () { return { act: base(0).incomeTax, exp: 0 }; });
  run("IT: exactly at the personal allowance", function () { return { act: base(12570).incomeTax, exp: 0 }; });
  run("IT: £20k, basic rate only", function () { return { act: base(20000).incomeTax, exp: (20000 - 12570) * 0.20 }; });
  run("IT: exactly at the basic-rate top", function () { return { act: base(50270).incomeTax, exp: (50270 - 12570) * 0.20 }; });
  run("IT: £60k spans the higher rate", function () {
    return { act: base(60000).incomeTax, exp: (50270 - 12570) * 0.20 + (60000 - 50270) * 0.40 }; });
  run("IT: £110k with the allowance tapered", function () {
    var pa = 12570 - (110000 - 100000) / 2;
    return { act: base(110000).incomeTax, exp: (50270 - pa) * 0.20 + (110000 - 50270) * 0.40 }; });
  run("IT: £130k, allowance gone, additional rate", function () {
    return { act: base(130000).incomeTax,
      exp: 50270 * 0.20 + (125140 - 50270) * 0.40 + (130000 - 125140) * 0.45 }; });
  run("IT: allowance fully tapered at £125,140", function () { return { act: base(125140).pa, exp: 0 }; });

  run("C4: nothing below the lower limit", function () { return { act: base(10000).n1 + base(10000).n2, exp: 0 }; });
  run("C4: £20k at the main rate", function () { return { act: base(20000).n1, exp: (20000 - 12570) * 0.06 }; });
  run("C4: £60k across both rates", function () {
    return { act: base(60000).n1 + base(60000).n2, exp: (50270 - 12570) * 0.06 + (60000 - 50270) * 0.02 }; });

  run("C2: not charged above the Small Profits Threshold", function () { return { act: base(20000).class2, exp: 0 }; });
  run("C2: not charged below it unless opted in", function () { return { act: base(5000).class2, exp: 0 }; });
  run("C2: voluntary below the SPT is 52 weeks", function () {
    mkState({ class2Voluntary: true }); return { act: ukTax(5000, TY).class2, exp: 52 * 3.50 }; });
  run("C2: voluntary ignored above the SPT", function () {
    mkState({ class2Voluntary: true }); return { act: ukTax(20000, TY).class2, exp: 0 }; });
  run("C2: still mandatory in a pre-2024 year", function () {
    mkState({}); return { act: ukTax(20000, "2023-24").class2, exp: 52 * 3.45 }; });

  var sl = function (plan, p) { mkState({ studentLoan: plan }); return ukTax(p, TY).sl; };
  run("SL: Plan 1 at £40k", function () { return { act: sl("plan1", 40000), exp: (40000 - 26065) * 0.09 }; });
  run("SL: Plan 2 at £40k", function () { return { act: sl("plan2", 40000), exp: (40000 - 28470) * 0.09 }; });
  run("SL: Plan 4 at £40k", function () { return { act: sl("plan4", 40000), exp: (40000 - 32745) * 0.09 }; });
  run("SL: Plan 5 at £40k", function () { return { act: sl("plan5", 40000), exp: (40000 - 25000) * 0.09 }; });
  run("SL: Postgraduate at £40k", function () { return { act: sl("pg", 40000), exp: (40000 - 21000) * 0.06 }; });
  run("SL: nothing below the threshold", function () { return { act: sl("plan2", 20000), exp: 0 }; });
  run("SL: none selected", function () { return { act: sl("none", 40000), exp: 0 }; });

  run("Pension: £500/mo grosses up to £7,500", function () {
    mkState({ pension: 500 }); return { act: ukTax(60000, TY).penGross, exp: 500 * 12 / 0.8, tol: 1 }; });
  run("Pension: saves 20% of the gross for a higher-rate payer", function () {
    mkState({}); var without = ukTax(60000, TY).incomeTax;
    mkState({ pension: 500 }); var with_ = ukTax(60000, TY).incomeTax;
    return { act: without - with_, exp: 7500 * 0.20, tol: 1 }; });
  run("Pension: no band benefit for a basic-rate payer", function () {
    mkState({}); var a = ukTax(30000, TY).incomeTax;
    mkState({ pension: 500 }); var b = ukTax(30000, TY).incomeTax;
    return { act: a - b, exp: 0 }; });

  /* =========================================================================
     2. Scottish income tax
     Reference implementation, deliberately separate from the app's.
     ========================================================================= */
  function scotIT(p) {
    var bands = [[15397, 0.19], [27491, 0.20], [43662, 0.21], [75000, 0.42], [125140, 0.45], [Infinity, 0.48]];
    var pa = 12570; if (p > 100000) pa = Math.max(0, 12570 - (p - 100000) / 2);
    var lower = pa, tax = 0;
    bands.forEach(function (b) {
      var amt = Math.max(0, Math.min(p, b[0]) - lower);
      tax += amt * b[1]; lower = Math.max(lower, b[0]);
    });
    return tax;
  }
  var scot = function (p) { mkState({ region: "scotland" }); return ukTax(p, TY); };
  [14000, 20000, 40000, 50000, 90000, 140000].forEach(function (p) {
    run("Scotland: £" + (p / 1000) + "k", function () {
      return { act: scot(p).incomeTax, exp: scotIT(p), tol: 1 }; });
  });
  run("Scotland: Class 4 NIC stays UK-wide", function () {
    var s = scot(40000); mkState({}); var r = ukTax(40000, TY);
    return { act: s.n1 + s.n2, exp: r.n1 + r.n2 }; });
  run("Scotland: pension still extends the bands", function () {
    mkState({ region: "scotland" }); var a = ukTax(50000, TY).incomeTax;
    mkState({ region: "scotland", pension: 500 }); var b = ukTax(50000, TY).incomeTax;
    return { pass: b < a, act: Math.round(a - b), note: "saves " + Math.round(a - b) }; });

  /* =========================================================================
     3. Payments on account and deadlines
     ========================================================================= */
  var busy = function (extra) {
    return mkState(Object.assign({ fee: 800, sessions: mkSessions(50, "2026-04-08", 800) }, extra || {})); };

  run("POA: a small practice owes no instalments", function () {
    mkState({ sessions: mkSessions(40, "2026-04-08", 60) });
    var sc = taxSchedule(TY);
    return { act: sc.jan.poa, exp: 0, note: "tax " + Math.round(sc.calc.total) }; });
  run("POA: engages once the bill passes £1,000", function () {
    busy(); var sc = taxSchedule(TY);
    return { pass: sc.jan.poa > 0, act: Math.round(sc.jan.poa) }; });
  run("POA: each instalment is half the liability", function () {
    busy(); var sc = taxSchedule(TY);
    return { act: sc.jan.poa, exp: poaBase(sc.calc) / 2, tol: 0.5 }; });
  run("POA: the first January is 150% of the tax", function () {
    busy(); var sc = taxSchedule(TY);
    return { act: sc.jan.total, exp: sc.calc.total * 1.5, tol: 1 }; });
  run("POA: July matches January's instalment", function () {
    busy(); var sc = taxSchedule(TY);
    return { act: sc.jul.total, exp: sc.jan.poa, tol: 0.5 }; });
  run("POA: Class 2 and student loan are excluded", function () {
    busy({ studentLoan: "plan2" }); var sc = taxSchedule(TY);
    return { act: poaBase(sc.calc), exp: sc.calc.total - sc.calc.sl - sc.calc.class2, tol: 0.5,
      note: "SL " + Math.round(sc.calc.sl) + " excluded" }; });
  run("POA: first-year flag when nothing was paid on account before", function () {
    busy(); return { pass: taxSchedule(TY).firstYear === true }; });
  run("POA: prior-year instalments reduce the balancing payment", function () {
    mkState({ fee: 800, sessions: mkSessions(50, "2025-04-08", 800).concat(mkSessions(50, "2026-04-08", 800)) });
    var sc = taxSchedule(TY);
    return { pass: sc.poaPrev > 0 && sc.jan.balancing < sc.calc.total,
      act: Math.round(sc.jan.balancing), note: "already on account " + Math.round(sc.poaPrev * 2) }; });

  /* Deadlines: 31 January FOLLOWING THE END of the tax year. 2026-27 ends 5 Apr
     2027, so the balancing payment is 31 Jan 2028. These caught an off-by-one-year. */
  run("Dates: 2026-27 balancing payment is 31 Jan 2028", function () {
    busy(); return { act: isoD(taxSchedule(TY).jan.date), exp: "2028-01-31" }; });
  run("Dates: 2026-27 second instalment is 31 Jul 2028", function () {
    busy(); return { act: isoD(taxSchedule(TY).jul.date), exp: "2028-07-31" }; });
  run("Dates: 2025-26 balancing payment is 31 Jan 2027", function () {
    mkState({ fee: 800, sessions: mkSessions(50, "2025-04-08", 800) });
    return { act: isoD(taxSchedule("2025-26").jan.date), exp: "2027-01-31" }; });
  /* The next payment is the earliest one still OUTSTANDING, which may be one already past --
     it stopped being "the next future date" when payments became tickable. */
  run("Dates: the next payment is the earliest still outstanding", function () {
    busy(); var n = nextTaxPayment(), line = taxTimeline();
    var first = line.filter(function (r) { return r.outstanding > 0; })[0];
    return { pass: !!n && !!first && isoD(n.when) === isoD(first.due), act: n ? isoD(n.when) : "none" }; });

  /* =========================================================================
     3a. Settings that belong to a tax year, not to the practice for ever
     A student loan finishing, or a move to or from Scotland, must never reach
     back and change a year that has already been assessed.
     ========================================================================= */
  run("Per-year: a plan set in one year does not reach back", function () {
    mkState({ sessions: mkSessions(10, "2024-04-09", 800),
      settings: { studentLoanYears: { "2025-26": "plan2" } } });
    return { act: studentLoanPlanKey("2024-25") + "/" + studentLoanPlanKey("2025-26"),
      exp: "none/plan2" }; });
  run("Per-year: a later year with no plan of its own carries it forward", function () {
    mkState({ sessions: mkSessions(10, "2024-04-09", 800),
      settings: { studentLoanYears: { "2025-26": "plan2" } } });
    return { act: studentLoanPlanKey("2027-28"), exp: "plan2" }; });
  run("Per-year: finishing repayment leaves the repaying years alone", function () {
    mkState({ sessions: mkSessions(10, "2024-04-09", 800),
      settings: { studentLoanYears: { "2024-25": "plan2", "2026-27": "none" } } });
    return { act: Math.round(ukTax(40000, "2024-25").sl) + "/" + Math.round(ukTax(40000, TY).sl),
      exp: Math.round((40000 - 28470) * 0.09) + "/0" }; });
  run("Per-year: region is dated too", function () {
    mkState({ sessions: mkSessions(10, "2024-04-09", 800),
      settings: { taxRegionYears: { "2024-25": "rUK", "2026-27": "scotland" } } });
    return { act: taxRegionFor("2025-26") + "/" + taxRegionFor(TY), exp: "rUK/scotland" }; });
  /* The migration has to reproduce, exactly, what the old whole-practice setting produced --
     which means pinning it to the earliest year the practice has any record in. */
  run("Per-year: the old single setting migrates onto the earliest year", function () {
    mkState({ studentLoan: "plan2", sessions: mkSessions(10, "2024-04-09", 800) });
    return { act: studentLoanPlanKey("2024-25") + "/" + studentLoanPlanKey("2025-26") + "/" + studentLoanPlanKey(TY),
      exp: "plan2/plan2/plan2" }; });

  /* =========================================================================
     3b. Estimates, assessments and payments on account
     ========================================================================= */
  /* Two complete years then a partial one, so every branch of taxLiability is live. */
  var hist = function (extra) {
    return mkState(Object.assign({ fee: 800,
      sessions: mkSessions(45, "2024-04-09", 800).concat(mkSessions(45, "2025-04-08", 800))
        .concat(mkSessions(19, "2026-04-07", 800)) }, extra || {})); };

  run("Liability: a finished year with no return entered is an estimate", function () {
    hist(); var L = taxLiability("2025-26");
    return { act: L.src + "/" + Math.round(L.total), exp: "estimate/" + Math.round(ukTax(36000, "2025-26").total) }; });
  run("Liability: the year in progress is projected to a full year", function () {
    hist(); var L = taxLiability(TY);
    return { act: L.src, exp: "projected", note: Math.round(L.total) }; });
  run("Liability: HMRC's own figure wins outright", function () {
    hist({ settings: { taxYears: { "2025-26": { liability: 7400, filed: true } } } });
    var L = taxLiability("2025-26");
    return { act: L.src + "/" + L.total, exp: "actual/7400" }; });
  run("Liability: an assessed total still excludes SL from the instalment base", function () {
    hist({ studentLoan: "plan2", settings: { taxYears: { "2025-26": { liability: 7400 } } } });
    var L = taxLiability("2025-26");
    return { act: Math.round(L.poa), exp: Math.round(7400 - ukTax(36000, "2025-26").sl), tol: 1 }; });

  /* 2024-25 is the first year, so nothing was paid on account towards it: its whole bill is
     balanced on 31 Jan 2026, and it sets the two instalments towards 2025-26. */
  run("Schedule: the first year's balancing payment is the whole bill", function () {
    hist(); var sc = taxSchedule("2024-25");
    return { act: Math.round(sc.jan.balancing), exp: Math.round(ukTax(36000, "2024-25").total) }; });
  run("Schedule: the next year is balanced net of its two instalments", function () {
    hist(); var prev = ukTax(36000, "2024-25"), cur = ukTax(36000, "2025-26");
    var sc = taxSchedule("2025-26");
    return { act: Math.round(sc.jan.balancing), exp: Math.round(cur.total - poaBase(prev)), tol: 1 }; });
  run("Schedule: identical years leave nothing to balance", function () {
    hist(); return { act: Math.round(taxSchedule("2025-26").jan.balancing), exp: 0, tol: 1 }; });
  run("Schedule: an assessment above the estimate raises the balancing payment", function () {
    hist({ settings: { taxYears: { "2025-26": { liability: 7400 } } } });
    var prev = ukTax(36000, "2024-25");
    return { act: Math.round(taxSchedule("2025-26").jan.balancing), exp: Math.round(7400 - poaBase(prev)), tol: 1 }; });
  run("Schedule: instalments HMRC actually set override the calculated ones", function () {
    hist({ settings: { taxYears: { "2026-27": { poaSet: 3300 } } } });
    return { act: poaTowards(TY).each + "/" + poaTowards(TY).src, exp: "3300/hmrc" }; });
  run("Schedule: a claim to reduce beats HMRC's own figure", function () {
    hist({ settings: { taxYears: { "2026-27": { poaSet: 3300, poaClaim: 1500 } } } });
    return { act: poaTowards(TY).each + "/" + poaTowards(TY).src, exp: "1500/claim" }; });
  /* The whole point of the warning attached to a claim: reducing instalments does not reduce
     the tax, it defers it to January. Every pound taken off the two instalments turns up in the
     balancing payment. */
  run("Schedule: reducing instalments defers, pound for pound, to January", function () {
    hist(); var before = taxSchedule(TY).jan.balancing;
    hist({ settings: { taxYears: { "2026-27": { poaClaim: 0 } } } });
    var after = taxSchedule(TY).jan.balancing;
    return { act: Math.round(after - before), exp: Math.round(poaTowards("2026-27").each * 0 + 2 * (taxLiability("2025-26").poa / 2)), tol: 1,
      note: "instalments were " + Math.round(taxLiability("2025-26").poa / 2) + " each" }; });

  /* =========================================================================
     3c. The payment timeline, assembled by DUE DATE
     ========================================================================= */
  /* Needs two years that differ, or 2025-26 balances to exactly nil and the timeline correctly
     drops the empty half -- which is the case the test below covers instead. */
  run("Timeline: one 31 January carries two different years", function () {
    hist({ settings: { taxYears: { "2025-26": { liability: 7400 } } } });
    var row = taxTimeline().filter(function (r) { return r.iso === "2027-01-31"; })[0];
    var kinds = row ? row.parts.map(function (p) { return p.kind + ":" + p.ty; }).sort().join(",") : "none";
    return { act: kinds, exp: "balancing:2025-26,poa1:2026-27" }; });
  run("Timeline: a year that balances to nil shows only the instalment", function () {
    hist(); var row = taxTimeline().filter(function (r) { return r.iso === "2027-01-31"; })[0];
    return { act: row ? row.parts.map(function (p) { return p.kind; }).join(",") : "none", exp: "poa1" }; });
  run("Timeline: a date totals its own parts", function () {
    hist(); var bad = taxTimeline().filter(function (r) {
      return Math.abs(r.total - r.parts.reduce(function (a, p) { return a + p.amount; }, 0)) > 0.01; });
    return { pass: bad.length === 0, act: bad.length + " mismatched" }; });
  run("Timeline: July only ever carries the second instalment", function () {
    hist(); var julys = taxTimeline().filter(function (r) { return /-07-31$/.test(r.iso); });
    return { pass: julys.length > 0 && julys.every(function (r) {
      return r.parts.length === 1 && r.parts[0].kind === "poa2"; }), act: julys.length + " July dates" }; });
  /* A date the app has no record of is UNKNOWN, not overdue: someone arriving with three years
     of history has almost certainly paid those bills, and counting them would poison the pot. */
  run("Timeline: an old unticked date is 'unknown', not overdue", function () {
    hist(); var row = taxTimeline().filter(function (r) { return r.iso === "2026-01-31"; })[0];
    return { act: row ? row.state + "/" + row.outstanding : "missing", exp: "unknown/0" }; });
  run("Timeline: a recently missed date still counts as owed", function () {
    hist(); var t = today();
    var recent = taxTimeline().filter(function (r) {
      var age = (t - r.due) / 86400000; return age > 0 && age <= 60; });
    return { pass: recent.every(function (r) { return r.state === "owed" && r.outstanding > 0; }),
      act: recent.length + " inside the grace window" }; });
  run("Timeline: ticking a date off clears it", function () {
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 3000 } } } });
    var row = taxTimeline().filter(function (r) { return r.iso === "2027-01-31"; })[0];
    return { act: row.state + "/" + row.outstanding, exp: "paid/0" }; });
  run("Timeline: saying an old date is still owed counts it back in", function () {
    hist({ settings: { taxPaid: { "2026-01-31": { unpaid: true } } } });
    var row = taxTimeline().filter(function (r) { return r.iso === "2026-01-31"; })[0];
    return { pass: row.state === "owed" && row.outstanding === row.total, act: row.state }; });

  /* =========================================================================
     3d. The tax pot
     ========================================================================= */
  /* The regression this exists to catch: the set-aside rate used to be tax-to-date over
     full-year net, so early in a year -- while the personal allowance has swallowed everything
     earned so far -- it read 0% next to a table showing thousands of pounds of projected tax. */
  run("Pot: a rate is still set while tax to date is nil", function () {
    mkState({ basis: "cash", fee: 1200, sessions: mkSessions(10, "2026-04-08", 1200) });
    var toDate = ukTax(tyNet(TY, true), TY).total, p = taxPot();
    return { pass: toDate === 0 && p.rate > 0 && p.projected > 0,
      act: "to date " + Math.round(toDate) + ", rate " + Math.round(p.rate * 100) + "%",
      note: "net to date " + tyNet(TY, true) + " is under the personal allowance" }; });
  run("Pot: the rate is projected tax over projected income", function () {
    mkState({ basis: "cash", fee: 1200, sessions: mkSessions(10, "2026-04-08", 1200) });
    var p = taxPot();
    return { act: p.rate, exp: p.projected / p.projInc, tol: 1e-9 }; });
  run("Pot: setting that share aside all year lands on the projected bill", function () {
    mkState({ basis: "cash", fee: 1200, sessions: mkSessions(10, "2026-04-08", 1200) });
    var p = taxPot();
    return { act: p.rate * p.projInc, exp: p.projected, tol: 1 }; });
  run("Pot: the floor is tax earned plus what earlier years still owe", function () {
    hist(); var p = taxPot();
    return { act: Math.round(p.floor), exp: Math.round(p.earned + p.committed) }; });
  run("Pot: 'earned' is tax on income actually taken, not a share of the forecast", function () {
    hist(); var p = taxPot();
    return { act: Math.round(p.earned), exp: Math.round(ukTax(tyNet(TY, true), TY).total) }; });
  run("Pot: the buffer is a percentage of the floor", function () {
    hist({ settings: { taxPot: { bufferPct: 20 } } });
    var p = taxPot();
    return { act: Math.round(p.buffer) + "/" + Math.round(p.target),
      exp: Math.round(p.floor * 0.2) + "/" + Math.round(p.floor * 1.2) }; });
  run("Pot: a zero buffer asks for exactly the floor", function () {
    hist({ settings: { taxPot: { bufferPct: 0 } } });
    var p = taxPot(); return { act: Math.round(p.target), exp: Math.round(p.floor) }; });
  run("Pot: the year-end target is this year's own tax, buffered", function () {
    hist({ settings: { taxPot: { bufferPct: 10 } } });
    var p = taxPot(); return { act: Math.round(p.yearEnd), exp: Math.round(p.projected * 1.1) }; });
  /* =========================================================================
     3e. What was ACTUALLY paid on account (Dec 2026)
     HMRC's rule: the balancing payment is the year's bill less the payments on account that
     were MADE towards it. The instalments towards 2026-27 (TY) are due 31 Jan 2027 and
     31 Jul 2027. E is the instalment as calculated - half of 2025-26's instalment base.
     ========================================================================= */
  var E = function () { return poaBase(ukTax(36000, "2025-26")) / 2; };
  run("Paid on account: the balancing payment is the bill less what was actually paid", function () {
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 1200, poa: 1200 },
      "2027-07-31": { date: "2027-07-25", amount: 1100 } } } });
    return { act: Math.round(taxSchedule(TY).jan.balancing), exp: Math.round(taxLiability(TY).total - 1200 - 1100), tol: 1 }; });
  run("Paid on account: an instalment not yet recorded still counts at what is due", function () {
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 1200, poa: 1200 } } } });
    return { act: Math.round(taxSchedule(TY).jan.balancing), exp: Math.round(taxLiability(TY).total - 1200 - E()), tol: 1 }; });
  run("Paid on account: a January total with no split changes nothing", function () {
    hist(); var before = taxSchedule(TY).jan.balancing;
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 3000 } } } });
    return { act: Math.round(taxSchedule(TY).jan.balancing), exp: Math.round(before), tol: 1 }; });
  run("Paid on account: paying MORE than due is credited against January", function () {
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2027-01-20", amount: E() + 500, poa: E() + 500 } } } });
    return { act: Math.round(taxSchedule(TY).jan.balancing), exp: Math.round(taxLiability(TY).total - 2 * E() - 500), tol: 1 }; });
  run("Paid on account: the paid instalment shows what was paid on its date", function () {
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 1200, poa: 1200 } } } });
    var row = taxTimeline().filter(function (r) { return r.iso === "2027-01-31"; })[0];
    var p = row && row.parts.filter(function (x) { return x.kind === "poa1"; })[0];
    return { act: p ? p.amount + "/" + p.src : "missing", exp: "1200/paid" }; });
  /* A reduction claim lowers BOTH instalments - so once the first was reduced, the second is
     expected at the reduced figure, not the old one. */
  run("Paid on account: after a reduction the July instalment is expected at the new size", function () {
    hist({ settings: { taxYears: { "2026-27": { poaClaim: 1200 } },
      taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 1200, poa: 1200 } } } });
    var row = taxTimeline().filter(function (r) { return r.iso === "2027-07-31"; })[0];
    return { act: row ? Math.round(row.total) : "missing", exp: 1200 }; });
  run("Paid on account: …and January then wants the bill less the two reduced instalments", function () {
    hist({ settings: { taxYears: { "2026-27": { poaClaim: 1200 } },
      taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 1200, poa: 1200 } } } });
    return { act: Math.round(taxSchedule(TY).jan.balancing), exp: Math.round(taxLiability(TY).total - 2400), tol: 1 }; });
  run("Paid on account: 'just this once' leaves July at the full instalment", function () {
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2027-01-20", amount: 1200, poa: 1200 } } } });
    var row = taxTimeline().filter(function (r) { return r.iso === "2027-07-31"; })[0];
    return { act: row ? Math.round(row.total) : "missing", exp: Math.round(E()) }; });
  run("Pot: instalments already paid towards this year come off what to keep back", function () {
    hist(); var before = taxPot();
    hist({ settings: { taxPaid: { "2027-01-31": { date: "2026-12-01", amount: 1200, poa: 1200 } } } });
    var p = taxPot();
    return { act: Math.round(p.floor), exp: Math.round(Math.max(0, before.earned - 1200) + before.committed), tol: 1,
      note: "paid on account " + p.paidOnAccount }; });
  run("Pot: nothing paid on account leaves the floor as earned plus earlier years", function () {
    hist(); var p = taxPot();
    return { act: p.paidOnAccount + "/" + Math.round(p.floor), exp: "0/" + Math.round(p.earned + p.committed) }; });

  run("Pot: a recorded balance is measured against the target", function () {
    hist({ settings: { taxPot: { bufferPct: 10, balance: 5000 } } });
    var p = taxPot();
    return { act: Math.round(p.over) + "/" + Math.round(p.vsFloor),
      exp: Math.round(5000 - p.target) + "/" + Math.round(5000 - p.floor) }; });
  run("Pot: what is needed by the next date is every outstanding row up to it", function () {
    hist(); var p = taxPot();
    var exp = taxTimeline().filter(function (r) { return r.outstanding > 0 && r.due <= p.next.due; })
      .reduce(function (a, r) { return a + r.outstanding; }, 0);
    return { act: Math.round(p.byNext), exp: Math.round(exp) }; });

  /* =========================================================================
     4. Cash versus accruals
     ========================================================================= */
  var arrears = function () {
    return { sessions: mkSessions(20, "2026-04-08", 60).concat(mkSessions(5, "2027-02-03", 60, { unpaid: true })) }; };

  run("Basis: accruals counts sessions not yet paid for", function () {
    mkState(Object.assign({ basis: "accruals" }, arrears()));
    return { act: tyNet(TY, false), exp: 25 * 60 }; });
  run("Basis: cash excludes them", function () {
    mkState(Object.assign({ basis: "cash" }, arrears()));
    return { act: tyNet(TY, false), exp: 20 * 60 }; });
  run("Basis: cash counts a session in the year it was PAID", function () {
    mkState({ basis: "cash", sessions: [{ _id: "x", client: "AB", num: 1, date: "2027-03-01", time: "10:00",
      location: "At home", room: "-", notes: "Y", roomPaid: "n/a", paidDate: "2027-04-20" }] });
    return { act: tyNet("2026-27", false), exp: 0, note: "lands in 2027-28 = " + tyNet("2027-28", false) }; });
  run("Basis: accruals counts it in the year it was seen", function () {
    mkState({ basis: "accruals", sessions: [{ _id: "x", client: "AB", num: 1, date: "2027-03-01", time: "10:00",
      location: "At home", room: "-", notes: "Y", roomPaid: "n/a", paidDate: "2027-04-20" }] });
    return { act: tyNet("2026-27", false), exp: 60 }; });
  run("Basis: an unticked cost still counts, on its due date", function () {
    mkState({ basis: "cash", expenses: [{ _id: "e1", desc: "Insurance", amount: 200, date: "2026-06-01",
      recurrence: "once", cat: "insurance" }] });
    var b = tyBounds(TY); return { act: ledgerBetween(b.start, b.end, {}).expenses, exp: 200 }; });
  run("Basis: ticking it into the next year moves it out", function () {
    mkState({ basis: "cash", expenses: [{ _id: "e1", desc: "Insurance", amount: 200, date: "2026-06-01",
      recurrence: "once", cat: "insurance" }], paidCharges: { "exp:e1|2026-06-01": "2027-05-02" } });
    var b = tyBounds(TY); return { act: ledgerBetween(b.start, b.end, {}).expenses, exp: 0 }; });

  /* =========================================================================
     5. Ledger, recurrence and tax-year boundaries
     ========================================================================= */
  var B = function () { return tyBounds(TY); };
  run("Ledger: a monthly cost expands to 12", function () {
    mkState({ expenses: [{ _id: "e", desc: "Wifi", amount: 30, date: "2026-04-10", recurrence: "monthly", cat: "phone" }] });
    return { act: ledgerBetween(B().start, B().end, {}).expenses, exp: 360 }; });
  run("Ledger: a weekly cost expands to 52 or 53", function () {
    mkState({ expenses: [{ _id: "e", desc: "Parking", amount: 5, date: "2026-04-08", recurrence: "weekly", cat: "travel" }] });
    var n = ledgerBetween(B().start, B().end, {}).expenses / 5;
    return { pass: n === 52 || n === 53, act: n }; });
  run("Ledger: quarterly expands to 4", function () {
    mkState({ expenses: [{ _id: "e", desc: "Sub", amount: 100, date: "2026-04-15", recurrence: "quarterly", cat: "software" }] });
    return { act: ledgerBetween(B().start, B().end, {}).expenses, exp: 400 }; });
  run("Ledger: annual expands to 1", function () {
    mkState({ expenses: [{ _id: "e", desc: "Insurance", amount: 180, date: "2026-05-01", recurrence: "annually", cat: "insurance" }] });
    return { act: ledgerBetween(B().start, B().end, {}).expenses, exp: 180 }; });
  run("Ledger: an end date stops the series", function () {
    mkState({ expenses: [{ _id: "e", desc: "Old", amount: 10, date: "2026-04-10", recurrence: "monthly",
      endDate: "2026-07-10", cat: "other" }] });
    return { act: ledgerBetween(B().start, B().end, {}).expenses, exp: 40, note: "Apr-Jul inclusive" }; });
  run("Ledger: the 31st clamps in short months without drifting", function () {
    mkState({ expenses: [{ _id: "e", desc: "X", amount: 1, date: "2027-01-31", recurrence: "monthly",
      endDate: "2027-04-30", cat: "other" }] });
    var occ = moneyOccurrences(S.expenses[0], parseD("2027-01-01"), parseD("2027-05-01")).map(function (o) { return isoD(o.date); });
    return { act: occ.join(","), exp: "2027-01-31,2027-02-28,2027-03-31,2027-04-30" }; });
  run("Ledger: 5 April is the old year, 6 April the new", function () {
    mkState({ expenses: [{ _id: "a", desc: "A", amount: 99, date: "2027-04-05", recurrence: "once", cat: "other" },
                         { _id: "b", desc: "B", amount: 77, date: "2027-04-06", recurrence: "once", cat: "other" }] });
    var now = ledgerBetween(B().start, B().end, {}).expenses;
    var nxt = ledgerBetween(tyBounds("2027-28").start, tyBounds("2027-28").end, {}).expenses;
    return { act: now + "/" + nxt, exp: "99/77" }; });
  run("Ledger: separate-work income never enters the practice net", function () {
    mkState({ otherIncome: [{ _id: "i", desc: "Tutoring", amount: 5000, date: "2026-06-01",
      recurrence: "once", scope: "personal", cat: "other" }] });
    var l = ledgerBetween(B().start, B().end, {});
    return { act: l.total, exp: 0, note: "reported separately as " + l.personalIncome }; });
  run("Ledger: monthly practice income Jun-Apr is 11 payments", function () {
    mkState({ otherIncome: [{ _id: "i", desc: "Sublet", amount: 200, date: "2026-06-01",
      recurrence: "monthly", scope: "practice", cat: "sublet" }] });
    return { act: ledgerBetween(B().start, B().end, {}).otherIncome, exp: 2200 }; });

  /* =========================================================================
     6. Use of home
     ========================================================================= */
  run("UoH: nothing is claimed by default", function () { mkState({}); return { act: uohMonthly(TY), exp: 0 }; });
  [[0, 0], [24, 0], [25, 10], [50, 10], [51, 18], [100, 18], [101, 26], [300, 26]].forEach(function (pair) {
    run("UoH: " + pair[0] + " hrs/month = £" + pair[1], function () {
      return { act: uohRate(pair[0]), exp: pair[1] }; });
  });
  run("UoH: actual = costs x room share x business share", function () {
    mkState({ useOfHome: { years: { "2026-27": { method: "actual", rooms: 5, workRooms: 1, businessPct: 60,
      costs: { rent: 9000, councilTax: 1500, gas: 600, electric: 600, water: 300, broadband: 0 },
      appliedAt: "2026-04-06" } } } });
    return { act: uohActualAnnual(uohConfig(TY)), exp: 12000 * (1 / 5) * 0.60 }; });
  run("UoH: it reaches the tax figures", function () {
    mkState({ useOfHome: { years: { "2026-27": { method: "simplified", hours: 60, appliedAt: "2026-04-06" } } } });
    return { act: ledgerBetween(B().start, B().end, {}).useOfHome, exp: 18 * 12 }; });
  run("UoH: a different method in each tax year", function () {
    mkState({ useOfHome: { years: {
      "2025-26": { method: "actual", rooms: 5, workRooms: 1, businessPct: 60, costs: { rent: 12000 }, appliedAt: "2025-04-06" },
      "2026-27": { method: "simplified", hours: 60, appliedAt: "2026-04-06" } } } });
    var a = ledgerBetween(tyBounds("2025-26").start, tyBounds("2025-26").end, {}).useOfHome;
    var c = ledgerBetween(B().start, B().end, {}).useOfHome;
    return { act: Math.round(a) + "/" + Math.round(c), exp: "1440/216" }; });
  run("UoH: a year with no choice carries the last one forward", function () {
    mkState({ useOfHome: { years: { "2026-27": { method: "simplified", hours: 60, appliedAt: "2026-04-06" } } } });
    var f = uohForYear("2027-28");
    return { act: f.cfg.method, exp: "simplified", note: "inherited from " + f.from }; });

  /* =========================================================================
     7. Making Tax Digital
     ========================================================================= */
  run("MTD: the quarters tile the tax year exactly", function () {
    mkState({}); var q = mtdQuarters(TY), b = tyBounds(TY);
    var contiguous = q.slice(1).every(function (x, i) { return Math.round((x.from - q[i].to) / 86400000) === 1; });
    return { pass: isoD(q[0].from) === isoD(b.start) && isoD(q[3].to) === isoD(b.end) && contiguous,
      act: q.map(function (x) { return isoD(x.from) + ".." + isoD(x.to); }).join(" | ") }; });
  run("MTD: room rent to box 21, supervision to box 28", function () {
    mkState({ rooms: [{ _id: "r2", location: "Studio", rate: 0, due: "EOM", billing: "monthly" }],
      roomRateHistory: [{ _id: "h2", location: "Studio", effectiveFrom: "2000-01-01", rate: 0 }],
      roomRentHistory: [{ _id: "m1", location: "Studio", effectiveFrom: "2026-04-01", amount: 300 }],
      supervision: [{ _id: "v1", date: "2026-06-01", supervisor: "J", count: 1, cost: 60, clients: [] }] });
    var bx = mtdExpenseBoxes(B().start, B().end);
    return { act: Math.round(bx[21] || 0) + "/" + Math.round(bx[28] || 0), exp: "3600/60" }; });
  run("MTD: per-session room fees also land in box 21", function () {
    mkState({ rooms: [{ _id: "r2", location: "Rooms", rate: 15, due: "EOM", billing: "session" }],
      roomRateHistory: [{ _id: "h2", location: "Rooms", effectiveFrom: "2000-01-01", rate: 15 }],
      sessions: mkSessions(10, "2026-05-05", 60, { location: "Rooms" }) });
    return { act: mtdExpenseBoxes(B().start, B().end)[21], exp: 150 }; });
  run("MTD: the export has four periods with box totals", function () {
    mkState({ expenses: [{ _id: "e", desc: "Wifi", amount: 30, date: "2026-04-10", recurrence: "monthly", cat: "phone" }] });
    var real = window.download, cap = null;
    window.download = function (n, t) { cap = { n: n, t: t }; };
    mtdExport(TY); window.download = real;
    var j = JSON.parse(cap.t);
    return { pass: j.periods.length === 4 && j.periods[0].expenses.length > 0 && !!j.basis,
      act: j.periods.length + " periods, basis=" + j.basis }; });

  /* --- the export's SHAPE, which is a promise to whoever consumes the file ---
     The rule (see mtdRows): every quarter emits every box in MTD_EXP_BOXES, in box order,
     zeros included, so a mapping worked out once keeps working. Expectation below is the box
     list written out longhand from that rule, not read back off the function. The single Wifi
     cost falls in Q2 alone, so on the pre-fix code - which emitted only boxes that had a
     figure - Q1, Q3 and Q4 differ from Q2 and this fails. */
  run("MTD: every quarter emits the same expense rows in the same order", function () {
    mkState({ expenses: [{ _id: "e", desc: "Wifi", amount: 30, date: "2026-08-10", recurrence: "once", cat: "phone" }] });
    var sig = mtdRows(TY).map(function (p) {
      return p.expenses.map(function (e) { return e.sa103Box; }).join(","); });
    var same = sig.every(function (s) { return s === sig[0]; });
    return { act: same ? sig[0] : sig.join(" | "), exp: "20,21,23,24,26,28,30",
      note: same ? "identical across all four quarters" : "quarters disagree" }; });

  /* A file whose own rows do not add up to its own totals is worse than no file: the reader
     cannot tell which of the two is wrong. Recomputed from the rows, never from mtdPeriod. */
  run("MTD: each quarter's rows add up to its own stated totals", function () {
    mkState({ fee: 60, sessions: mkSessions(20, "2026-04-08", 60),
      expenses: [{ _id: "e", desc: "Wifi", amount: 30, date: "2026-04-10", recurrence: "monthly", cat: "phone" }],
      supervision: [{ _id: "v", date: "2026-06-01", supervisor: "J", count: 1, cost: 60, clients: [] }] });
    var bad = [];
    mtdRows(TY).forEach(function (p) {
      var sum = p.expenses.reduce(function (a, e) { return a + e.amount; }, 0);
      if (Math.abs(sum - p.expenseTotal) > 0.02)
        bad.push("Q" + p.period + " rows " + num(sum) + " vs total " + p.expenseTotal);
      var net = p.income.turnover + p.income.other - p.expenseTotal;
      if (Math.abs(net - p.net) > 0.02)
        bad.push("Q" + p.period + " net " + num(net) + " vs stated " + p.net);
    });
    return { pass: !bad.length, act: bad.length ? bad.join("; ") : "all four quarters add up" }; });

  /* Whoever files has to match each row to a box and to an API property without reading the
     English. A blank in either column is a row they have to guess at. */
  run("MTD: every expense row carries a box, a name and an HMRC field", function () {
    mkState({});
    var miss = [];
    mtdRows(TY).forEach(function (p) { p.expenses.forEach(function (e) {
      if (!e.sa103Box || !e.name || !e.hmrcField) miss.push("Q" + p.period + " box " + e.sa103Box); }); });
    return { pass: !miss.length, act: miss.length ? miss.join(", ") : "every row fully labelled" }; });

  /* The CSV is the one people actually hand on, so check the file itself, not just mtdRows:
     a stable header, and one identical block of rows per quarter (2 income + 7 expense + 2
     total = 11), plus the header line and the trailing note row. */
  run("MTD: the .csv is one identical block of rows per quarter", function () {
    mkState({ expenses: [{ _id: "e", desc: "Wifi", amount: 30, date: "2026-08-10", recurrence: "once", cat: "phone" }] });
    var real = window.download, cap = null;
    window.download = function (n, t) { cap = { n: n, t: t }; };
    mtdExport(TY, "csv"); window.download = real;
    var lines = cap.t.replace(/^\uFEFF/, "").split("\n");
    var head = lines[0];
    var perQ = {};
    lines.slice(1, -1).forEach(function (l) {
      var q = l.split(",")[2]; perQ[q] = (perQ[q] || 0) + 1; });
    var counts = Object.keys(perQ).map(function (k) { return perQ[k]; });
    var even = counts.length === 4 && counts.every(function (n) { return n === 11; });
    return { pass: even && head.indexOf("hmrcField") >= 0 && cap.n.indexOf(".csv") > 0,
      act: counts.join("/") + " rows per quarter, header=" + head,
      note: "expect 11/11/11/11 and an hmrcField column" }; });

  /* =========================================================================
     8. Reconciliation across realistic practice profiles
     The invariant that matters: the breakdown sheet, the four MTD quarters and
     tyNet must always agree. A mismatch means a cost reached one but not another.
     ========================================================================= */
  var profiles = {
    "part-time starter": { sessions: mkSessions(30, "2026-04-08", 45) },
    "established": { fee: 65, sessions: mkSessions(48, "2026-04-08", 65),
      expenses: [{ _id: "e1", desc: "Insurance", amount: 180, date: "2026-05-01", recurrence: "once", cat: "insurance" }] },
    "room-renting": { rooms: [{ _id: "r2", location: "Studio", rate: 0, due: "EOM", billing: "monthly" }],
      roomRateHistory: [{ _id: "h2", location: "Studio", effectiveFrom: "2000-01-01", rate: 0 }],
      roomRentHistory: [{ _id: "m1", location: "Studio", effectiveFrom: "2026-04-01", amount: 400 }],
      sessions: mkSessions(40, "2026-04-08", 70, { location: "Studio" }) },
    "mixed income": { sessions: mkSessions(40, "2026-04-08", 60),
      otherIncome: [{ _id: "i1", desc: "Sublet", amount: 200, date: "2026-05-01", recurrence: "monthly", scope: "practice", cat: "sublet" },
                    { _id: "i2", desc: "Tutoring", amount: 3000, date: "2026-07-01", recurrence: "once", scope: "personal", cat: "other" }] },
    "cash with arrears": { basis: "cash",
      sessions: mkSessions(30, "2026-04-08", 60).concat(mkSessions(8, "2027-01-06", 60, { unpaid: true })) },
    "everything on": { basis: "cash", fee: 70, sessions: mkSessions(45, "2026-04-08", 70, { paidOffsetDays: 14 }),
      supervision: [{ _id: "v", date: "2026-06-01", supervisor: "J", count: 1, cost: 60, clients: [] }],
      peerSupervision: [{ _id: "p", date: "2026-07-01", with: "Group", hours: 1.5, cost: 10 }],
      expenses: [{ _id: "e", desc: "Wifi", amount: 30, date: "2026-04-10", recurrence: "monthly", cat: "phone" }],
      otherIncome: [{ _id: "i", desc: "Sublet", amount: 150, date: "2026-05-01", recurrence: "monthly", scope: "practice", cat: "sublet" }],
      useOfHome: { years: { "2026-27": { method: "simplified", hours: 60, appliedAt: "2026-04-06" } } } }
  };
  Object.keys(profiles).forEach(function (k) {
    run("Reconcile [" + k + "]: breakdown = quarters = tyNet", function () {
      mkState(profiles[k]);
      var b = tyBounds(TY);
      var bd = profitBreakdown(b.start, b.end).net;
      var qs = mtdQuarters(TY).reduce(function (a, q) { return a + mtdPeriod(q).net; }, 0);
      var tn = tyNet(TY, false);
      return { pass: Math.abs(bd - tn) < 1 && Math.abs(qs - tn) < 1,
        act: Math.round(bd) + "/" + Math.round(qs) + "/" + Math.round(tn) };
    });
  });

  /* =========================================================================
     9. Cancellation charging (schema v5, added T9, Aug 2026)
     derive() returns rate = fullRate x cancelPct/100, and cancelPct is read from
     cancelPctFor(s) -- the STAMPED s.cancelCharge, never the live policy. Expected
     values below are worked out longhand (full fee x the stamped percentage), never
     copied from what derive() currently returns.

     The reconciliation fixture (9f) dates its four sessions inside TY (2026-27), like
     every other fixture in this file, so the suite-wide caveat in the file header
     applies here too: it depends on TY being the year IN PROGRESS and needs
     re-anchoring, along with everything else here, once the real date passes
     5 Apr 2027. Not re-anchored now.
     ========================================================================= */

  /* 9a. Stamped charge wins over the full fee */
  run("Cancel: a stamped 50% charge halves an £80 fee", function () {
    mkState({ fee: 80, sessions: [{ _id: "cx1", client: "AB", num: 1, date: "2026-05-05", time: "10:00",
      location: "At home", room: "-", notes: "Y", roomPaid: "n/a", paidDate: "2026-05-05",
      cancelKind: "late", cancelCharge: 50 }] });
    var d = derive(S.sessions[0]);
    /* £80 fee x 50% = £40 */
    return { act: d.rate + "/" + d.fullRate + "/" + d.cancelPct, exp: "40/80/50" }; });

  /* 9b. Absent stamp = full fee (pre-v5 behaviour preserved) */
  run("Cancel: no stamped charge still bills the full fee", function () {
    mkState({ fee: 80, sessions: [{ _id: "cx2", client: "AB", num: 1, date: "2026-05-05", time: "10:00",
      location: "At home", room: "-", notes: "Y", roomPaid: "n/a", paidDate: "2026-05-05" }] });
    return { act: derive(S.sessions[0]).rate, exp: 80 }; });

  /* 9c. A DNA stamped at 0% carries no fee but still counts as cancelled */
  run("Cancel: a DNA at 0% carries no fee but is still excluded as cancelled", function () {
    mkState({ fee: 60, sessions: [{ _id: "cx3", client: "AB", num: 1, date: "2026-05-05", time: "10:00",
      location: "At home", room: "-", notes: "Y", roomPaid: "n/a", paidDate: "2026-05-05",
      cancelKind: "dna", cancelCharge: 0 }] });
    var s = S.sessions[0], d = derive(s);
    return { pass: d.rate === 0 && isCancelled(s) === true && isFinite(tyNet(TY, false)),
      act: d.rate + " / isCancelled=" + isCancelled(s) }; });

  /* 9d. Editing the policy afterwards never reaches back and rewrites a stamped session */
  run("Cancel: a later policy change leaves an already-stamped session alone", function () {
    var sess = { _id: "cx4", client: "AB", num: 1, date: "2026-05-05", time: "10:00",
      location: "At home", room: "-", notes: "Y", roomPaid: "n/a", paidDate: "2026-05-05",
      cancelKind: "late", cancelCharge: 50 };
    mkState({ fee: 80, sessions: [sess] });
    var before = derive(S.sessions[0]).rate;
    mkState({ fee: 80, sessions: [sess],
      settings: { cancelRules: { window: [{ hoursBefore: 1000, chargePct: 90 }], dnaChargePct: 10 } } });
    var after = derive(S.sessions[0]).rate;
    /* £80 x 50% = £40, both before and after the policy edit */
    return { act: before + "/" + after, exp: "40/40" }; });

  /* 9e. Policy resolution: longest-notice window that clears wins; no notice or no
     clearing window charges in full; a DNA never consults the windows at all. */
  mkState({ settings: { cancelRules: {
    window: [{ hoursBefore: 48, chargePct: 0 }, { hoursBefore: 24, chargePct: 50 }],
    dnaChargePct: 75 } } });
  run("Cancel policy: 72h notice clears the 48h window", function () {
    return { act: cancelPolicyPct("late", 72), exp: 0 }; });
  run("Cancel policy: 30h notice clears the 24h window, not the 48h one", function () {
    return { act: cancelPolicyPct("late", 30), exp: 50 }; });
  run("Cancel policy: 2h notice clears no window, full fee", function () {
    return { act: cancelPolicyPct("late", 2), exp: 100 }; });
  run("Cancel policy: notice never recorded charges in full", function () {
    return { act: cancelPolicyPct("late", null), exp: 100 }; });
  run("Cancel policy: a DNA uses its own rate, not the windows", function () {
    return { act: cancelPolicyPct("dna", 72), exp: 75 }; });

  /* 9f. Reconciliation with mixed charges across all four MTD quarters, plus a
     couple of payments landing in a later quarter than the one they were earned
     in -- the high-value check that a stamped percentage, not just a full or
     unpaid fee, still reaches the breakdown sheet, the quarters and tyNet alike. */
  var cancelFixture = { fee: 100, sessions: [
    /* Q1 (6 Apr - 5 Jul): full fee, paid the same quarter */
    { _id: "rx1", client: "AB", num: 1, date: "2026-05-10", time: "10:00", location: "At home", room: "-",
      notes: "Y", roomPaid: "n/a", paidDate: "2026-05-10", cancelCharge: 100 },
    /* Q2 (6 Jul - 5 Oct): late cancel at 50%, paid two quarters later (Q3) */
    { _id: "rx2", client: "AB", num: 2, date: "2026-08-10", time: "10:00", location: "At home", room: "-",
      notes: "Y", roomPaid: "n/a", paidDate: "2026-11-10", cancelKind: "late", cancelCharge: 50 },
    /* Q3 (6 Oct - 5 Jan): late cancel at 25%, paid the following quarter (Q4) */
    { _id: "rx3", client: "AB", num: 3, date: "2026-11-20", time: "10:00", location: "At home", room: "-",
      notes: "Y", roomPaid: "n/a", paidDate: "2027-02-15", cancelKind: "late", cancelCharge: 25 },
    /* Q4 (6 Jan - 5 Apr): DNA at 0%, never paid */
    { _id: "rx4", client: "AB", num: 4, date: "2027-02-20", time: "10:00", location: "At home", room: "-",
      notes: "Y", roomPaid: "n/a", paidDate: "", cancelKind: "dna", cancelCharge: 0 }
  ] };
  ["cash", "accruals"].forEach(function (basis) {
    run("Reconcile [cancellations, " + basis + "]: breakdown = quarters = tyNet", function () {
      mkState(Object.assign({ basis: basis }, cancelFixture));
      var b = tyBounds(TY);
      var bd = profitBreakdown(b.start, b.end).net;
      var qs = mtdQuarters(TY).reduce(function (a, q) { return a + mtdPeriod(q).net; }, 0);
      var tn = tyNet(TY, false);
      /* £100 (100%) + £50 (50%) + £25 (25%) + £0 (0%) = £175, whichever basis moves
         a payment into a later quarter than the one the session fell in */
      return { pass: Math.abs(bd - tn) < 1 && Math.abs(qs - tn) < 1 && Math.abs(tn - 175) < 1,
        act: Math.round(bd) + "/" + Math.round(qs) + "/" + Math.round(tn) };
    });
  });

  /* 9g. A charged missed session appears on statements/receipts with the reduced
     amount, so the total matches what the client was actually billed. */
  run("Receipts: a charged late cancellation appears with the reduced amount", function () {
    mkState({ fee: 80, sessions: [{ _id: "rc1", client: "AB", num: 1, date: "2026-05-05", time: "10:00",
      location: "At home", room: "-", notes: "Y", roomPaid: "n/a", paidDate: "2026-05-05",
      cancelKind: "late", cancelCharge: 50 }] });
    var client = S.clients.filter(function (c) { return c.code === "AB"; })[0];
    var rows = receiptRows(client, "all").rows;
    var row = rows.filter(function (x) { return x.s._id === "rc1"; })[0];
    return { pass: !!row && row.d.rate === 40 && row.d.cancelPct === 50,
      act: row ? (row.d.rate + "/" + row.d.cancelPct) : "missing" }; });

  /* ---------- restore and report ---------- */
  S = savedState; setPensionPcm(savedPension);
  try { normalize(S); if (typeof go === "function") go("home"); } catch (e) {}

  var passed = results.filter(function (r) { return r.pass; }).length;
  var failed = results.filter(function (r) { return !r.pass; });
  results.forEach(function (r) {
    console.log((r.pass ? "PASS  " : "FAIL  ") + r.name +
      (r.exp !== undefined ? ("  exp=" + num(r.exp) + " act=" + num(r.act)) : "") +
      (r.note ? "  [" + r.note + "]" : ""));
  });
  console.log("\n" + passed + "/" + results.length + " passed" + (failed.length ? " - " + failed.length + " FAILED" : ""));
  return { passed: passed, total: results.length,
    failures: failed.map(function (r) { return r.name + ": exp=" + num(r.exp) + " act=" + num(r.act); }) };
})();
