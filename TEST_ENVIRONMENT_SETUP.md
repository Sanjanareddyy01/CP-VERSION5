# CommutePro — test environment setup

Everything in this document happens in a **new, separate spreadsheet**. Your production
spreadsheet, its script, its properties and its Web App URL are never opened.

**Nothing here has been run yet.** I cannot create an Apps Script project, paste code, set
properties or deploy — those are editor-only actions. Steps 1–8 are yours to click. Once you
give me the test `/exec` URL and the test `ADMIN_KEY`, I will drive your Chrome through the
admin panel and actually exercise the workflow.

---

## Why isolation is structural, not configured

All 22 spreadsheet calls in the backend use `SpreadsheetApp.getActiveSpreadsheet()`. There is
no `openById`, and no spreadsheet ID in any setting or any file. The script can only ever
touch the spreadsheet it physically lives inside.

So there is no switch to set wrongly. A second spreadsheet carries its own copy of the script,
its own properties, its own trigger and its own `/exec` URL. Production cannot be reached from
the test environment even by accident.

Two things to know:
- **Script Properties and triggers do not travel with a copied spreadsheet.** You will set them
  again in the test project. Verify this yourself in the copy's Project Settings rather than
  taking my word for it.
- **`setup()` is additive only.** It creates missing tabs and appends missing header columns.
  It never deletes or rewrites a data row. I confirmed this by reading it.

---

## Step 1 — A new empty spreadsheet

Google Drive → **New → Google Sheets**. Name it clearly, e.g. **`CommutePro TEST SHEET`**.

Do **not** use File → Make a copy of production. A copy brings every real customer row with
it, which puts genuine customer data in a second place and makes test and real records sit side
by side. A blank sheet guarantees neither can happen.

## Step 2 — Paste the code

In the new sheet: **Extensions → Apps Script**. Create a file for each and paste the contents:

- `Code.gs`
- `Routes.gs`
- `Pooling.gs`
- `Ops.gs`
- `TestSeed.gs`  ← **test project only. Never paste this into production.**

Press save.

`TestSeed.gs` is deliberately a separate file so that production simply never receives it.

## Step 3 — Script Properties

**Project Settings** (the gear) → **Script Properties** → add four:

| Property | Value |
|---|---|
| `ADMIN_KEY` | a **new throwaway** secret, different from production |
| `CP_ENV` | `test` — exactly this word, lowercase |
| `ROUTE_APPROVERS` | `[TEST] Approver` |
| `ROUTES_API_KEY` | leave out unless you want to test route *proposal* (see step 9) |

`CP_ENV` is a safety interlock, not a feature. `seedTest()` and `clearTest()` refuse to run
unless it reads exactly `test`. Production has no `CP_ENV`, so even if `TestSeed.gs` were
pasted there by mistake, every function in it refuses immediately and writes nothing.

## Step 4 — Run `setup()` once, in the test project

Function dropdown → `setup` → **Run**. Authorise when asked. This creates the tabs and headers
and installs the hourly timer in the **test** project only.

## Step 5 — Confirm the interlocks before seeding

Function dropdown → `testEnvCheck` → **Run**, then **View → Logs**.

You should see the test spreadsheet's name and ID, `CP_ENV: "test"`, and
`"seedingAllowed": true`. If it says seeding is not allowed, read the reason and fix that before
going further. `testEnvCheck` never writes anything, so it is safe to run anywhere — including
in production, where it should report `seedingAllowed: false`. **Running it in production once
is a worthwhile check that the interlock really holds.**

## Step 6 — Seed the test data

Function dropdown → `seedTest` → **Run**. It creates:

- 3 Zones (`Uppal X Roads`, `AS Rao Nagar` as pickup; `Hitech City` as drop) and 2 Pricing rows
- 2 Routes — `TEST-RT-A` **approved**, `TEST-RT-B` deliberately left **proposed** — and their stops
- 8 riders, `TEST-0001` … `TEST-0008`, all named `[TEST] Rider …`
- 5 Payments — `TEST-0004`'s is **left unverified on purpose**
- a `Drivers` tab with `[TEST] Driver One` (active) and `[TEST] Driver Two` (**inactive**)
- a `Vehicles` tab with `TEST-AA-01` (6 seats, active), `TEST-AA-02` (**3 seats**),
  `TEST-AA-03` (6 seats, **inactive**)

It deliberately creates **no pools, cabs or scheduled cabs**. Those must be produced by the
real workflow, or the test proves nothing.

`seedTest()` is idempotent — running it twice does not duplicate anything. `clearTest()` removes
every TEST record and leaves Zones and Pricing in place.

**On the phone numbers:** every seeded number is ten digits starting with `5`. Indian mobiles
start 6–9, so these are not valid numbers and a mis-clicked WhatsApp link cannot reach a real
person. They avoid leading zeros on purpose, because Google Sheets strips those and the stored
number would then no longer match what the rider panel sends. If you want to test a real
WhatsApp send, change **one** rider's number to your own.

## Step 7 — Deploy the test web app

**Deploy → New deployment** → type **Web app** → *Execute as:* **Me** → *Who has access:*
**Anyone** → **Deploy**. Copy the `/exec` URL.

Use **New deployment**, never `Manage deployments`. `Manage deployments` is the production flow
and is how a URL gets changed by accident.

## Step 8 — Connect the panels, in a separate browser profile

**This is the one real cross-contamination risk.** The admin panel keeps its connection in
`localStorage` under a single pair of keys, `cp.url` and `cp.key`. There is no per-environment
namespacing, so pasting the test URL into the panel in your normal browser **overwrites your
production connection** — and worse, you could later believe you are on test when you are on
production.

So: open a **second Chrome profile** (or a Guest window) and do all test work there.

- Admin panel: open `admin.html` in that profile → **Connect to your sheet** → paste the test
  `/exec` URL and the test `ADMIN_KEY`.
- Rider panel: make a copy called `index-test.html` and set `window.CP_ENDPOINT` near the top to
  the test `/exec` URL. Do not edit your hosted production file.

## Step 9 — Route proposal (optional)

`proposeRoute` calls the Google Routes API. It needs `ROUTES_API_KEY`, the Routes API enabled,
and billing on — and it will consume real quota.

You do **not** need it for most of the testing. `seedTest()` already creates both routes
directly, so route **approval**, approved-route **filtering** and **pooling** can all be tested
without the API. Only proposal itself needs it.

---

## What changed in the code this pass

- **`proposeRoute_` now checks Google's HTTP response.** It previously parsed the body and read
  `data.routes[0]` without looking at the status code, so a bad key, a disabled API or billing
  off produced a route with zero distance and an empty polyline — and reported success. It now
  refuses, passes Google's own message through, and writes nothing. 18 new tests cover 403, 400,
  an unreadable body, a 200 with no route, and an explicit zero-distance route.
- **Pool IDs and Cab IDs are now unique.** See the defect note below.
- **`poolPlan`'s exclusion list no longer contradicts its own groups.** See the defect note below.
- `TestSeed.gs` added (test-only). `mock_gas.js` gained `deleteRow`, `getId`/`getName`, a
  `Logger` and a configurable fetch response so these cases could be tested.

## Two real defects found while building this, both fixed

Both were found by the new tests, and both are reproducible.

**1. Pool IDs collided, and a handover then hit the wrong pool.** `createPool_` built the ID as
`'PL-' + Date.now()`, with no check that it was free. Two pools created in the same millisecond
— an operator double-clicking *Create pool* — got the **same** Pool ID. With the clock frozen,
both calls returned `PL-MITVFG1S`, the Pools tab held two rows with that one ID, and handing
over the *partial* pool actually handed over the *full* one (4 riders, ₹24,000) and created a cab
against the wrong pool. The second pool became permanently unreachable. `CabID` had the same
flaw. Both now go through a new `uniqueId_()` helper that checks the sheet first.

**2. `poolPlan` reported riders as excluded even when they had been pooled.** Exclusions are
recorded per route as the routes are walked, so once you have more than one approved route, a
rider who failed to match route B but was seated on route A appeared in **both** the group and
the `excluded` list. With both test routes approved, all five route-A riders were listed as
`route_mismatch` while sitting in a pool. The Pooling Centre would have shown them as excluded.
Exclusions are now filtered against the groups before the result is returned.

Neither is a change to your business rules — the first stops silent data corruption, the second
stops the panel displaying something self-contradictory. Say the word if you want either reverted.

---

## Offline results

Six suites, **all passing**: 51 + 56 + 15 + frontend + 106 + **112 new** checks.
The 112 new ones cover the route-proposal responses, both seed interlocks, the seeded dataset
driving the full workflow, all four invalid cases, and ID uniqueness under a frozen clock.

**This is offline only.** It is a dress rehearsal against a mock of Google's APIs, not proof
that your deployment works. Nothing below has been verified live.

---

## What I will check in your Chrome, once you send me the test URL and key

Give me the test `/exec` URL and the test `ADMIN_KEY` and I will work through this in a separate
profile, reporting what actually happened at each step:

| # | Action | What must be true afterwards |
|---|---|---|
| 1 | Connect the panel | every tab loads; no tab shows empty where data exists |
| 2 | Registrations tab | all 8 `[TEST]` riders listed with the right status |
| 3 | Register a new rider on `index-test.html` | a new `Leads` row; panel shows it after refresh; panel only advanced **after** the write |
| 4 | Pooling Centre → Check now | a full 9:00 AM group, a partial 10:00 AM group, and exclusion reasons for `TEST-0006/0007/0008` |
| 5 | Verify no rider is both pooled and excluded | the defect-2 fix holds live |
| 6 | Create pool | a `Pools` row, status `open`; plan refreshes with those riders `already_allocated` |
| 7 | Approve `TEST-RT-B` | `Routes.Status` becomes `approved`; `TEST-0006` becomes poolable |
| 8 | Hand over the partial pool | **refused**, "not full"; no `Cabs` row created |
| 9 | Hand over the full pool | `Cabs` row, status `handed`, no driver/vehicle/OTP; no `ScheduledCabs` row |
| 10 | Allot with the unpaid rider aboard | **refused**, naming `TEST-0004`; nothing written |
| 11 | Verify `TEST-0004`'s payment in the panel | `Payments.Verified` filled; panel shows verified |
| 12 | Allot `[TEST] Driver Two` | **refused**, inactive driver |
| 13 | Allot `TEST-AA-02` | **refused**, 3 seats for a 4-seater pool |
| 14 | Allot `TEST-AA-03` | **refused**, inactive vehicle |
| 15 | Allot `[TEST] Driver One` + `TEST-AA-01` | `ScheduledCabs` row; `CabType` = `[TEST] 6-seater MPV`, **not** `4-seater Sedan`; `Cabs.Status` = `allotted` |
| 16 | Allot the same driver to another cab, same leg/time, overlapping dates | **refused**, double booking |
| 17 | Messages tab | tokens fill from real test data; a rider with no allotment gives a **disabled** card naming what is missing |
| 18 | Rider panel on `TEST-0001` | shows the real driver, plate and OTPs; moves itself when the office acts |
| 19 | Tap "I am in the cab" | a `RideEvents` row appears |
| 20 | Every tab, after all of it | correct statuses; no tab silently empty; errors shown as errors |

Two caveats I want on the record before we start:

- **There is still no Routes screen in the admin panel.** You chose the route-bug fix without
  the screen, so step 7 has to be done either from the Apps Script editor or by opening a
  `?fn=approveRoute&...` URL. I can do the latter in Chrome during the run. Say so if you would
  rather I build the screen.
- **`ApprovedAt` and `RetiredAt` are still discarded**, because neither column is in the `Routes`
  schema and `routeSetCells_` skips columns it cannot find. `Status` and `ApprovedBy` do save.
  The test sheet is the right place to try adding those two columns, if you want to.
