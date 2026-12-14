# Review: Tax and Making Tax Digital, ready for Charlotte's first quarter (Dec 2026)

A read of the Tax tab as Charlotte will use it, against HMRC's MTD for Income Tax rules as they
stand in December 2026.

> **Status (14 Dec 2026):** findings 1–7 and the smaller wording issues are fixed on the
> `claude/mtd-fixes` branch, with an in-app "Am I in Making Tax Digital?" guide for the start-year
> question. Finding 8 is softened in the copy ("safest", "ask your accountant") and still worth
> confirming with her accountant.

## The rules this was checked against

- **Who is in, and when.** Qualifying income (self-employment plus property, **before**
  expenses) over £50,000 from 6 April 2026, over £30,000 from 6 April 2027, over £20,000 from
  6 April 2028. HMRC decides from an **earlier year's tax return** (the 2025-26 return decides
  April 2027), not from how the current year is going.
- **Quarterly updates are running totals.** Each covers **6 April to the end of that quarter**,
  not the quarter alone. Errors in an earlier quarter are corrected by the next one.
- **Deadlines:** 7 August, 7 November, 7 February and 7 May for the standard quarters. Then a
  **final declaration** by 31 January, which replaces the old return.
- **Simplest form:** with turnover under the VAT threshold (£90,000), an update can be just
  **total income and total expenses**, with no box-by-box breakdown.
- **Penalties:** no penalty points for late quarterly updates in a person's first mandated year.
  Late returns and late payments are penalised as normal.
- **Software:** records can stay in a spreadsheet (or here), but a quarterly update has to be sent
  through software HMRC recognises. Software that takes figures from a spreadsheet is called
  bridging software.

## Must fix before her first quarter

### 1. The screen shows each quarter on its own, but HMRC wants the year so far
The table, the quarter detail sheet ("This is what would go on your quarterly update") and both
export files give the figures for **that quarter alone**. HMRC's update for Q2 is **6 April to
5 October**. If Charlotte copies or maps the Q2 row as it stands, she under-reports by everything
in Q1, and the same again in Q3 and Q4.

**Fix:** lead with a "year to date, which is what you send" figure for each quarter. Keep
"this quarter on its own" as the secondary figure. Add year-to-date rows to both exports, and
correct the wording of the detail sheet.

### 2. The year she needs for her May update disappears in April
The screen and the exports only ever show the **current** tax year. Q4 ends 5 April and is due
7 May. From 6 April the screen has already moved on to the new year, so the figures for the
update she is about to send cannot be reached.

**Fix:** a year switch on the screen. Until the Q4 deadline has passed, it should open on the
year whose next update is due.

### 3. The app decides whether she is in MTD, and decides wrongly
Reminders only appear if the **current** year is projected over **£50,000**
(`MTD_INCOME_FLOOR`). That is the wrong figure from April 2027 (£30,000) and the wrong year
(HMRC uses an earlier return). A practice turning over £30,000 to £50,000 that HMRC has signed
up would never be prompted.

**Fix:** ask her. A setting reading "I'm in Making Tax Digital from: 2026-27 / 2027-28 /
not yet / not sure". For "not sure", a helper compares the right earlier year's gross income
against the right threshold, and says to check HMRC's letter. Everything else keys off her answer.

### 4. No deadlines, and no way to record that a quarter has been sent
The quarter table never says when an update is **due**. The status chip "complete" reads like
"done and filed" when it only means the quarter has ended. Nothing records that an update was
sent, so the app cannot tell what is outstanding.

**Fix:**
- Each quarter shows "Due 7 Aug 2027" and a **Sent ✓** tick with the date sent.
- Tax › Now and Home show the next update a week before it is due, and keep showing it until
  it is ticked.
- Rename the chip to "closed · due 7 Aug".

## Should fix, so it is easy rather than merely correct

### 5. Lead with the two numbers she can actually send
If her turnover is under £90,000, she can send just total income and total expenses. The screen
leads with a four-column table and a box-by-box breakdown, which is more than she needs.

**Fix:** for each quarter, a box reading "Send HMRC: income £X, expenses £Y (6 Apr – 5 Oct)".
Keep the box breakdown under it for an accountant, and keep both exports as they are.

### 6. A guided "File quarter 2" walkthrough
It's done four times a year, so nobody will remember the steps. The app already has a guided-flow
engine (used for "after you file" and the new-year review). Steps:

1. **Check the records.** Sessions missing a paid date, costs not ticked off (on the cash basis
   these change the figures), and uncategorised costs.
2. **Here are your figures**, year to date.
3. **Export the .csv**, or note the two numbers.
4. **Send them** in your bridging software (link to HMRC's list).
5. **Mark it as sent.**

### 7. Explain the final declaration
The screen covers the quarterly updates but not that the year still ends with a **final
declaration** by 31 January, which replaces the return she knows. Say so in the "What MTD asks
for" explanation, and link it to the existing "Enter what HMRC said" walkthrough.

### 8. Check one claim with an accountant
The explanation says typing a figure from one screen into another "breaks the digital chain".
That's a fair reading for VAT. For Income Tax, HMRC's guidance mostly discusses spreadsheets with
bridging software, and I couldn't confirm the exact rule. Soften it to "safest", or confirm it
with her accountant.

## Smaller wording and display issues seen on a phone

- Negative quarters print as **"£-63"**. Elsewhere the app writes "−£63" (`moneyShort()`).
- Pot & payments: **"Overpaid on 2026-27 · +£1,119"** sits in a list of bills with a plus sign.
  "HMRC owes you about £1,119" would read more plainly.
- Tax › Now: "Keep in your pot £1,286 – that's about **0%** of everything you're paid" looks
  contradictory when the whole amount is last year's bill. Say where the figure comes from
  when the rate is 0%.
- The quarter table's status column is cut off at the right edge on a 390px phone.

## What is already good and should stay

- The quarters reconcile to the year's tax figures on both counting bases, and a test enforces it.
- The exports have a fixed shape (same rows every quarter, zeros included), name the tax-return
  box, and open correctly in Excel.
- The app is honest that it cannot submit, and points to HMRC's own software list rather than
  naming a product.
- Payments on account now follow what was actually paid (merged this week).

## Before testing with her real data

The eight test practices are dated September 2026, so current-year figures in them are now
misleading. Re-run `npm run testdata` before using them to judge figures.

## One question only Charlotte can answer

Which tax year does HMRC say she starts MTD from? It's in HMRC's sign-up letter or her HMRC
online account. If it is **2026-27**, her first updates were due 7 August and 7 November 2026
(late ones carry no penalty points this year), and fixes 1–4 are urgent. If it is **2027-28**,
the first update is due 7 August 2027, and there is time to do all of the above.
