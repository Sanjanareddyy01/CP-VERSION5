# CommutePro — targeted integration pass

Nothing in this pass ran against your live spreadsheet or your deployed web app.
Every result below is from the **offline test suites** (`node run_all_tests.js`) or from
**reading the code**. Live verification is still entirely outstanding and is listed at the end.

---

## 1. What I checked, and what I could not check from the zip alone

### Checked (by reading the code and running it offline)
| Area | How |
|---|---|
| `Code.gs`, `Routes.gs`, `Pooling.gs`, `Ops.gs` | read in full; loaded and executed in the offline Apps Script mock |
| `index.html`, `admin.html` | read the relevant regions; every `<script>` block parsed; executed in a VM with a DOM mock |
| Every backend endpoint in `handleDispatch_` | mapped to its caller in `admin.html` / `index.html` |
| Sheet schema (`TABS`) vs. what each function reads and writes | compared column by column |
| `parseDaysFromLead_` | 25 cases, including every example you gave |
| `saveAllotment_` | 14 cases: one success and thirteen rejections |
| `poolPlan_` / `createPool_` with an empty fleet | executed against a spreadsheet with no Cabs, ScheduledCabs, Drivers or Vehicles tabs |
| Registration `doPost` → `Leads` | executed, including duplicates, malformed bodies and duplicate UTRs |
| `handoverPool` seat-day coverage | simulated with eight rider-mix scenarios |

### Could NOT be checked from the zip alone
1. **Whether your deployed `/exec` URL works, and how it is deployed.** The registration fix
   depends on the web app being deployed with *Execute as: Me* and *Who has access: Anyone*.
   If it is set to "Only myself", the rider panel will now show an error where it previously
   showed a false success. That is the correct behaviour, but you must check the setting.
2. **Whether `ADMIN_KEY`, `ROUTE_APPROVERS` and `ROUTES_API_KEY` are set** in Script Properties.
3. **Your real sheet's actual headers.** I worked from the `TABS` schema in `Code.gs`. If your
   live Leads/Cabs tabs have extra or renamed columns, behaviour may differ.
4. **Whether the support number `+91 98490 00112` is a real, connected line.** I searched the
   web and found no public association between that number and CommutePro. I could not
   confirm or deny it. See "Business decisions" below.
5. **Whether you have `Drivers` and `Vehicles` tabs at all.** They are not in the schema, and
   the code never created them. Allotment now depends on them.
6. **Anything requiring a browser**: real CORS behaviour, real WhatsApp links, real geolocation.

---

## 2. Work that was ALREADY DONE before this pass

I am flagging these so you are not told twice that something was fixed.

- `index.html` already moved **Filling up / One leg stuck → Pool full** on a `riderStatus`
  response carrying a cab with payment not yet verified.
- The demo literals `CP008490`, `Abhiram K.`, `98490 11223`, `9849011223`, `Microsoft IDC`
  and `9849077001` were **already absent** from `index.html`.
- `admin.html` already had the **Server pooling plan** card: gated on `liveOn()`, calling
  `poolPlan`, listing route / leg / time / seater / rider count / full-or-partial, listing
  why riders were excluded, with a **Create pool** button calling `createPool` and then
  refreshing both the plan and the sheet data.

---

## 3. Changes made in this pass

### `Pooling.gs`
- **`parseDaysFromLead_` rewritten.** The old version used prefix regexes, so
  `"Mon, Tue, Wed, Thu"` was read as Mon–Wed and `"Wed, Thu, Fri"` as Thu–Fri.
  The new version:
  - splits the text into segments on `·`, `/`, `;` and newlines, because the rider panel
    writes one segment per timing, then unions the segments;
  - treats a span as a **range only** when exactly two day tokens are joined by an explicit
    `to`, `through`, `till`, `until`, `-`, `–` or `—`, so `Mon-Wed-Fri` is Mon, Wed, Fri;
  - never widens a comma list into a range;
  - returns no days for unreadable text, for a reversed range, and for anything naming
    Saturday or Sunday (existing rule kept);
  - keeps "Other timings first **if it names days**, else Days; neither source means Mon–Fri".

### `Code.gs`
- **`saveAllotment_` rewritten to validate everything before writing anything.** It now, in order:
  1. requires the cab to exist with status `handed` or `allotted`;
  2. requires every seated rider to have a **verified** payment (checked against `Payments`);
  3. requires the driver to exist in **your own `Drivers` tab**, to be unique, to be active,
     and — if a phone is supplied — for that phone to match the tab;
  4. requires the vehicle to exist in **your own `Vehicles` tab**, to be unique, active, with
     a usable `Seats` value that is at least the pool seater;
  5. refuses if the same driver or the same vehicle is already on another cab at the same
     **leg and time** over **overlapping dates** — and an unreadable or blank date bound
     counts as an overlap;
  6. only then writes `ScheduledCabs` and flips `Cabs` to `allotted`.
  - **`CabType` no longer defaults to `"4-seater Sedan"`.** It is read from your `Vehicles`
    tab and from nowhere else. Free text in the request is ignored.
  - `DriverName`, `DriverPhone` and `VehiclePlate` are written from the register rows, not
    from the request.
  - On any failure **nothing is written**, the cab keeps its status, and the pool is untouched.
  - New read-only helpers: `readFleetTab_`, `readFleetTabSafe_`, `fleetTabNotes_`,
    `fleetVal_`, `isActiveFlag_`, `last10_`, `dayNum_`, `datesOverlap_`.
    **None of them ever create, seed or write to the `Drivers` or `Vehicles` tabs.**
- **`adminPools` now also returns `drivers`, `vehicles` and `fleetNotes`** (read only). A
  missing, empty or column-short register yields an empty list plus a plain-English note, so
  every other tab still loads. This is what makes the new validation usable from the panel.

### `index.html` (rider panel)
- **Polling window fixed.** `show()` previously called `payPollStop()` on every screen except
  `'10 Checking'`, so the poll died the moment the rider left Filling up. There is now a
  named `POLL_TABS` list covering *Filling up, One leg stuck, Pool full, Confirmed, Pick a
  seat, Pay UTR, Checking*, and the poll is restarted when moving between two polling screens.
- **Registration now believes the backend, not itself.** This was the root cause of
  registrations not appearing in the sheet or the admin panel:
  - the POST used `mode:'no-cors'` with `.catch(function(){})`, which makes the reply
    **unreadable by design**, and `show(byTab('2 Pickup'))` ran unconditionally;
  - `sync()` now returns a promise; the new `cpPostLead()` posts with `Content-Type:
    text/plain` (a simple request, so no CORS preflight), reads the JSON reply, and resolves
    `{ok:false,error:...}` on an HTTP error, an unparseable reply, or `ok:false` from the server;
  - step 1 disables the button, shows "Saving…", and **only advances on a confirmed write**.
    On failure it stays on step 1 and shows the server's own reason;
  - a second tap while a save is in flight is ignored (`REGISTERING` guard);
  - with no endpoint configured it says plainly that nothing was saved, instead of implying success.
- **Check-in / check-out (`rideEvent`) also fixed** — it had the same opaque fire-and-forget
  POST, so a rider tapping "I am in the cab" was never told if it failed. It now reads the
  reply and shows a message if the sheet did not record it.
- **Support helpline is now one named setting**, `window.CP_SUPPORT_PHONE`
  (overridable via `localStorage['cp_support_phone']`), with `CP_SUPPORT_EMAIL` beside it.
  It was hard-coded in five places. Set it to `''` and the call and WhatsApp buttons
  disappear, leaving the email fallback.
- Removed the sample first name from the privacy-toggle copy ("They see Abhiram." → "They see
  only your first name.") and the named people from both emergency-contact placeholders.

### `admin.html` (admin panel)
- **Deleted the seeded fleet**: the `DRIVERS.push` / `VEHS.push` / `PAIRS.push` block
  (Yadagiri Goud, Naresh Kumar, Shankar Rao, plate `TS13RS5521`, `VEH006`, `IC004`).
- **Deleted `REFDEMO`** (`UPL-4821` / `Abhiram K.` / `98490 11223`). The rider-link preview now
  borrows the first real customer; with no customers it shows nothing and leaves message
  tokens visibly unresolved.
- **`cabOpen` no longer defaults to `'CAB001'`**; `ridesCus` no longer defaults to `'CUS007'`;
  `msgWho` no longer defaults to `'CUS001'`; the rides-by-customer screen no longer falls
  back to a hard-coded id.
- **`tplFill` replaced by a real resolver** (`tplResolve` / `tplFillInfo`, with `tplFill` kept
  for the preview). Tokens are filled only from saved data: the customer, the cab they are
  actually seated in, that cab's payment UTR for them, the `ScheduledCabs` allotment, and the
  pool record for seat-day counts. The ops number comes from a setting
  (`CFG.contact.ops` or `localStorage['cp_ops_number']`) and is blank until you set it.
  - **A token that cannot be filled stays unresolved.** No sample driver, plate, UTR, cab id,
    date, amount or ops number is ever substituted.
  - **A send card with an unresolved token is disabled** and states exactly what is missing.
    An unresolved token is never placed in a `wa.me` link.
- **Payment approve / reject now waits for the sheet.** It previously mutated local state,
  fired the request with `.catch(function(){})`, and said "Marked as received" unconditionally.
  It now says "Sending that to the sheet…", and only on `ok` applies the change and refreshes;
  on failure it shows the server's reason and says nothing was changed.
  - It also **fabricated `bank: 'HDFC Bank'`** on approval. That is removed; bank and account
    holder come from the `Payments` tab on refresh.
- **Allotment no longer claims success on failure.** It previously said
  "`<cab>` starts. It is now in Scheduled Cabs." and navigated away even when `saveAllotment`
  had failed or thrown. It now reports the server's reason and stays put.
- **The allotment driver / vehicle lists are now fed from your own `Drivers` and `Vehicles`
  tabs** (via the new `adminPools` fields), which are the same records the server validates
  against. A `Drivers` or `Vehicles` entry derived from `ScheduledCabs` is only added if the
  register did not already supply it, so there are no duplicate rows.
- **Fleet empty-state messages added**: if a register is missing, empty or short of a column,
  the Allotment screen says so in plain English instead of showing an empty dropdown.
- **Fixed sample dates removed.** `'Mon, 27 Oct'` / `'Fri, 31 Oct'` / `'Monday'` / `'Friday'`
  were being written to `StartDate` / `EndDate` and shown as labels. A new `nextWeekWindow()`
  derives the coming Mon–Fri as real ISO dates from today. This matters because the server now
  uses those dates to detect a driver or vehicle double-booking.

### Tests
- `test_code_gs_suite.js` — test 11 rewritten for the new rules, plus **13 new rejection tests**
  (`11a`–`11m`): unknown cab, unverified payment, unknown driver, inactive driver, phone
  mismatch, unknown vehicle, inactive vehicle, too few seats, driver/vehicle overlap, blank
  dates treated as overlap, no `Drivers` tab, empty `Vehicles` tab, missing `Seats` column.
  Expected-count reconciliation updated from 38 to 51.
- `test_integration_suite.js` — **new file, 106 checks** in six sections: weekday parsing;
  pooling with an empty fleet; `adminPools` fleet exposure; registration end to end;
  WhatsApp token resolution; and the rider-panel POST round trip.
- `run_all_tests.js` — registers the new suite.

All driver, vehicle, rider, plate and UTR records in the tests are **synthetic and confined to
the test files**. Nothing synthetic was added to `index.html`, `admin.html` or any `.gs` file.

---

## 4. Before and after — offline tests only

| Suite | Before | After |
|---|---|---|
| Backend Security & Google Sheets Data Integrity | 38 / 38 pass | **51 / 51 pass** |
| Core Operational Workflow & Trigger | 56 / 56 pass | 56 / 56 pass |
| Route-Based Pooling, Detour & Fraud Prevention | 15 / 15 pass | 15 / 15 pass |
| Frontend Panels Integration & DOM Compilation | pass | pass |
| **Integration & Hardening (new)** | — | **106 / 106 pass** |
| **Suites** | **4 / 4** | **5 / 5** |

One intermediate failure is worth recording: immediately after the `saveAllotment_` rewrite,
the old test 11 failed with *"These riders on cab CAB_HANDOVER_TEST do not have a verified
payment yet"*. That was the new validation working correctly against a fixture that had never
paid. The fixture was corrected, not the validation.

---

## 5. Remaining blockers

1. **No route-management interface exists in the admin panel.** `listRoutes`, `proposeRoute`,
   `approveRoute` and `retireRoute` are implemented in `Routes.gs` and reachable over the
   dispatcher, but **`admin.html` never calls any of them**. The only thing it does with route
   data is check `Array.isArray(LIVE.data.routes)` as a "do the Phase 1 tabs exist" probe.
   So: `Routes` and `RouteStops` are empty, there is no way to fill them from the panel, and
   because `poolPlan_` only considers routes with `Status === 'approved'`, **pooling can never
   produce a group until at least one approved route exists**. This is the single biggest
   blocker to the whole system working on live data. Proposal in section 6.
2. **Approval and retirement timestamps are silently discarded.** `approveRoute_` writes
   `ApprovedAt` and `retireRoute_` writes `RetiredAt`, but neither column is in the `Routes`
   schema, and `routeSetCells_` skips any column it cannot find. The `Status` and `ApprovedBy`
   values do save. Fixing this means adding two columns, which is a header change, so I did
   not do it — see section 6.
3. **`createPool_` writes a `Leg` value to the `Pools` tab, which has no `Leg` column**, so
   `routeAppend_` drops it. It happens to work because the leg is also inside the `Riders`
   JSON, which is what `handoverPool_` reads. Worth knowing before anyone relies on that column.
4. **Seven functions are defined twice in `admin.html`**, and in JavaScript the **later
   definition wins**, so the earlier copy is dead code:
   `SCRfleet` (5427, 12972), `SCRtoday` (6009, 14229), `badgeFor` (6000, 14335),
   `bandTag` (6846, 7033), `candRow` (6851, 7038), `crewPicker` (4840, 12809),
   `liveOn` (2107, 13558). `nowIso_` is also defined in both `Code.gs` and `Routes.gs`.
   This is a live trap: a fix applied to the wrong copy has no effect at all. I checked that
   every edit in this pass landed on a single-definition function or on the winning copy.
5. **Endpoints the admin panel never calls**: `ping`, `listRoutes`, `proposeRoute`,
   `approveRoute`, `retireRoute`, `triggerStatus`, `handoverCab`, `updateCabSeat`, `savePools`,
   `checkExpiredTimers`. Some are deliberate (`handoverPool` supersedes `handoverCab`), but
   `triggerStatus` and `checkExpiredTimers` have no operator surface at all, so there is no way
   to see whether the hourly timer is alive without opening the Apps Script editor.
6. **`Ops.gs` still carries a header comment saying "STAGING ONLY, not deployed"**, yet it
   defines `handoverPool_`, `setWaitlist_`, `setZone_`, `setPrice_`, `riderStatus_` and
   `recordRideEvent_`, all of which the dispatcher routes to. It must be deployed. The comment
   is wrong and I left it alone rather than change text you may be using as a marker.

### Remaining hardcoded strings — the complete list you asked for
Everything below is what is left after this pass. In my judgement none of it is operational
data, but it is your call.

**`index.html`**
| Line | Value | What it is |
|---|---|---|
| 1246, 1249 | `919849000112` | the support-number **setting** and its example in the comment above it. One place now, by design. |

**`admin.html`**
| Line | Value | What it is |
|---|---|---|
| 2114 | `CUS001 / P001 / CAB001 / VEH001 / DR001` | a code comment describing the id scheme |
| 3054 | `'CUS001\|logout'` | a code comment describing an object key |
| 8155 | `'P001\|CUS002'` | a code comment describing an object key |
| 6688 | `"90123 45678"` | a code comment explaining the phone-splitting regex |
| 2140, 2160 | `AS Rao Nagar` | a real Hyderabad locality in the geocoding table, not a person |
| 3849, 6785, 7783 | `Teertha K.` / `Prathima` | the two operator display names for the owner and staff roles. **Real people, hard-coded.** See section 6. |

---

## 6. Business decisions that need your approval

### A. `handoverPool` requires all five weekdays, but riders book any days
`handoverPool_` refuses unless every seat × weekday cell is covered. I simulated this with the
real code:

| Pool | Riders grouped | Coverage | Handover |
|---|---|---|---|
| 4 riders, all Mon–Fri, 4 seater | 4 | 20 / 20 | allowed |
| 4 riders, all Mon/Tue/Wed, 4 seater | 4 | **12 / 20** | **blocked** |
| 8 riders, all Mon/Tue/Wed, 4 seater | 4 | **12 / 20** | **blocked** |
| 20 riders, all Mon/Tue/Wed, 4 seater | 4 | **12 / 20** | **blocked** |
| 4 × Mon–Wed + 4 × Thu–Fri, 4 seater | 8 | 20 / 20 | allowed |
| 4 × Mon/Wed/Fri + 4 × Tue/Thu, 4 seater | 8 | 20 / 20 | allowed |
| 6 riders, all Mon/Wed/Fri, 6 seater | 6 | **18 / 30** | **blocked** |

Your diagnosis is confirmed, and it is worse than "hard": adding more Mon–Wed riders **cannot
help**, because Thursday and Friday have no demand to fill them. Such a pool is blocked forever,
and the extra riders are additionally rejected with `no_available_seat`. Only complementary day
sets can ever reach full coverage.

**Three options. I recommend option 2.**

1. **Minimum coverage threshold.** Allow handover at, say, ≥ 70 % of seat-days, with no seat
   double-booked on a day. Simple, one comparison changed. But you would run a cab with idle
   Thursday and Friday seats and absorb the cost.
2. **Price on seat-days actually sold, and allow handover once no further rider can fit.**
   Keep refusing a pool that still has a fillable gap, but allow handover when every remaining
   empty cell is on a weekday for which there is no waiting compatible rider. `priceFor_`
   already charges `perDay × days`, so revenue already tracks days sold; the economics are
   about vehicle cost per day, not per seat-day. This keeps the no-idle-capacity discipline
   while removing the permanent deadlock. It needs a "can anybody still fill this cell?"
   check against the waiting list.
3. **Day-banded pools.** Make the day set part of the pool key, so Mon–Wed riders pool with
   Mon–Wed riders and the pool is "full" at 4 seats × 3 days = 12 / 12. Cleanest conceptually
   and matches how riders actually book, but it is the largest change: `poolPlan_`,
   `createPool_` and `handoverPool_` all need the day band, and a 3-day cab costs you the same
   vehicle as a 5-day one, so pricing must rise for short-week riders.

I have implemented none of these. Tell me which and I will make the change plus tests.

### B. The support number
I could not verify that `+91 98490 00112` is a live line, and found no public association
between it and CommutePro. It is now a single setting that still defaults to that number, so
**behaviour is unchanged until you decide**. Either confirm it, replace it, or set
`window.CP_SUPPORT_PHONE = ''` to hide the call and WhatsApp buttons.

### C. The ops number in WhatsApp templates
`{ops}` was hard-coded as `90000 11223`. It now reads `CFG.contact.ops` or
`localStorage['cp_ops_number']` and is **blank until you set it**, which means every template
using `{ops}` is currently blocked from sending. Set it, or remove `{ops}` from those templates.

### D. Operator names
`Teertha K.` and `Prathima` are hard-coded as the owner and staff display names, and are
written to the `Verified by` column. You asked me to list remaining hard-coded names rather
than remove them, so I left them. Say the word and I will turn them into a setting like the
support number.

### E. "Unreadable days" now excludes a rider
Previously, unreadable day text fell through to Mon–Fri. Now it yields no days, and
`poolPlan_` excludes that rider with `incompatible_days`. This is what you asked for, but it
means a rider whose `Days` cell reads `"flexible"` or `"no days chosen"` will **stop being
pooled** rather than being silently treated as a five-day rider. If you would rather they
default to Mon–Fri, that is one line.

### F. Proposed smallest change for route management (needs approval)
To unblock pooling on live data, the minimum is a **Routes screen in `admin.html`** with:
- a list of `Routes` with their `RouteStops` (data already arrives via `adminPools` — no backend
  change needed for the read);
- an **Approve** button calling `approveRoute` with the operator's name, and a **Retire**
  button calling `retireRoute`;
- a **Propose** form (direction, pickup zones, start lat/lng, ordered stops) calling
  `proposeRoute`.

Two caveats. `proposeRoute_` calls the Google Routes API and will fail without `ROUTES_API_KEY`
and billing enabled, and it has **no error handling on the HTTP response** — a non-200 reply
would be parsed as `{}` and written as a route with zero distance and an empty polyline. I would
fix that at the same time. And `approveRoute_` requires the operator's name to be in
`ROUTE_APPROVERS`, so that property must be set first.

Separately: adding `ApprovedAt` and `RetiredAt` to `TABS.Routes` would stop those timestamps
being discarded. That appends two columns to the `Routes` tab the next time you run `setup()`.
The tab is empty, so it is harmless, but it is a header change and you told me not to make
those. **Approve it and it is a one-line edit.**

---

## 7. Admin panel tab audit

`sheetGet(fn, …)` is the only path to the backend, and `pullSheet` → `adminPools` is the only
read. So every screen renders from the arrays that `syncLiveSheetData()` builds out of one
`adminPools` response.

| Screen | Backend function | Exists? | Reads the right tab? | Handles empty? | Saves to the right tab? | Shows errors? |
|---|---|---|---|---|---|---|
| Today | `adminPools` (read) | yes | Cabs, ScheduledCabs, RideEvents | yes | read only | via the connection banner |
| Registrations / Waitlist | `adminPools`; `setWaitlist` | yes | Leads | yes | Leads | yes |
| Pooling Centre | `adminPools`; `poolPlan`; `createPool` | yes | Leads, Pools, Routes | yes | Pools | **yes** (the one screen that already did this well) |
| New Cabs / Payments | `adminPools`; `approvePayment`; `rejectPayment` | yes | Cabs, Payments | yes | Payments, Leads, Cabs | **yes — fixed in this pass** |
| Allotment | `adminPools`; `saveAllotment` | yes | Cabs, ScheduledCabs, Drivers, Vehicles | **yes — fixed in this pass** | ScheduledCabs, Cabs | **yes — fixed in this pass** |
| Scheduled Cabs | `adminPools` (read) | yes | ScheduledCabs | yes | read only | n/a |
| Ride Day | `adminPools` (read) | yes | RideEvents, Cabs | yes | read only | n/a |
| Rebooking | none | — | local state only | yes | **nothing is persisted** | n/a |
| Rides | `adminPools` (read) | yes | Cabs, Leads | **fixed in this pass** (no longer assumes `CUS007`) | read only | n/a |
| Drivers | `adminPools` (read) | yes | Drivers, Vehicles, ScheduledCabs | **yes — now fed by the registers** | read only | **yes — new banner** |
| Users | none | — | local state only | yes | **nothing is persisted** | n/a |
| The rider link | none | — | `CFG` in the page | yes | **nothing is persisted — copy edits are lost on reload** | n/a |
| Zones and Pricing | `setZone`; `setPrice` | yes | Zones, Pricing | yes | Zones, Pricing | yes (`setPrice` network failure fixed in this pass) |
| Messages | none (opens WhatsApp) | — | Leads, Cabs, ScheduledCabs, Pools | **yes — fixed in this pass** | n/a | **yes — new blocked cards** |
| Metrics | `adminPools` (read) | yes | all tabs | yes | read only | n/a |
| How this works | none | — | static copy | yes | n/a | n/a |
| Connect to your sheet | `adminPools` | yes | n/a | yes | browser `localStorage` only | yes |
| **Routes** | **none — the screen does not exist** | **n/a** | **n/a** | **n/a** | **n/a** | **n/a** |

Two remaining gaps, in priority order: **no Routes screen** (blocks pooling entirely), and
**Rebooking, Users and the rider-link copy editor persist nothing**, so edits made there vanish
on reload.

A correction to my own first draft of this audit: I initially recorded `setWaitlist`, `setZone`
and `setPrice` as not checking their results. That was wrong — I checked the code and all three
do check `r.ok` and show the server's error. The only real gap was `setPrice` swallowing a
network failure with an empty `.catch`, which is fixed in this pass.

---

## 8. Deployment — exactly what to click

Nothing below has been done for you. I did not run `setup()`, did not deploy, and did not
change your Web App URL.

**Step 1 — Put the code in.** Open your Google Sheet → **Extensions → Apps Script**.
For each of `Code.gs`, `Routes.gs`, `Pooling.gs`, `Ops.gs`: open the file in the editor,
select all, delete, paste the new contents, then click the **save** icon. All four must be
updated together.

**Step 2 — Set the Script Properties.** In the editor, **Project Settings** (the gear) →
scroll to **Script Properties** → **Add script property**, three times:
- `ADMIN_KEY` — a brand-new secret word you invent. Do not reuse an old one. You will paste
  this into the admin panel in step 6.
- `ROUTE_APPROVERS` — the names allowed to approve a route, separated by commas. Use the exact
  names the panel sends (currently `Teertha K.` and `Prathima`).
- `ROUTES_API_KEY` — only needed to create routes via the Google Routes API. Leave it out for
  now if you are not creating routes yet.

**Step 3 — Create the two fleet tabs.** This is new and allotment will not work without it.
In the spreadsheet, add two tabs:
- a tab named **`Drivers`** with the header row: `DriverName`, `DriverPhone`, `Active`
- a tab named **`Vehicles`** with the header row: `VehiclePlate`, `Seats`, `Active`, `CabType`

Then type in your own drivers and vehicles. Put `Yes` in `Active` for anyone available.
`Seats` must be a number. The script **only reads** these tabs — it will never add, change or
delete a row in them.

**Step 4 — Run `setup()` once.** In the Apps Script editor, choose `setup` from the function
dropdown and click **Run**. Authorise it if asked. It only adds missing tabs and missing
header columns and installs the hourly timer; it does not touch existing rows.

**Step 5 — Deploy a new version on the SAME deployment.** **Deploy → Manage deployments** →
click the **pencil** on your existing deployment → set **Version** to **New version** →
**Deploy**. Do **not** create a new deployment: that would change your `/exec` URL.
While you are there, confirm **Execute as: Me** and **Who has access: Anyone**. The rider
panel cannot read the reply otherwise, and registration will now show an error instead of a
false success.

**Step 6 — Connect the admin panel.** Open `admin.html` in your browser, go to
**Connect to your sheet**, paste your `/exec` URL and the `ADMIN_KEY` from step 2, and press
connect. These are stored in that browser only, so you must do it again on each computer.

**Step 7 — Host the rider panel.** Open `index.html` in a text editor and find, near the top:

```js
window.CP_ENDPOINT = window.CP_ENDPOINT || (function() { … })();
```

Replace that whole line with your real address:

```js
window.CP_ENDPOINT = 'https://script.google.com/macros/s/XXXXXXXX/exec';
```

A few lines below it, check `window.CP_SUPPORT_PHONE` and either confirm the number, replace
it, or set it to `''`. Then upload `index.html` to your hosting. **Never put `ADMIN_KEY` in
this file** — it is the rider-facing page and anyone can read it.

**Step 8 — Set the ops number.** In the admin panel's browser console, run
`localStorage.setItem('cp_ops_number','<your ops number>')`, or add it to `CFG.contact.ops`.
Until you do, every WhatsApp template using `{ops}` will show as blocked.

---

## 9. Production tests still to run — all of these are yours to do

I have verified none of these. Each one needs the live deployment.

**Registration**
1. Open the hosted rider link, register with a new name and phone, and confirm a new row
   appears in `Leads` with Ref, Name, WhatsApp, Days and Other timings filled in.
2. Confirm the panel only moves to step 2 *after* the save. It should briefly show "Saving…".
3. Break it on purpose: set the deployment to **Who has access: Only myself**, re-deploy, and
   register again. The rider **must** see an error and stay on step 1. Then set it back.
4. Double-tap Continue fast on step 1 and confirm only one `Leads` row appears.
5. Refresh the admin panel and confirm the new registration shows under Registrations.

**Pooling**
6. Create and approve at least one route (today this needs the Apps Script editor — there is
   no panel screen). Then open Pooling Centre → **Check now** and confirm `poolPlan` returns
   groups and exclusion reasons.
7. Press **Create pool** and confirm a row appears in `Pools` with status `open`, and that the
   plan refreshes with those riders now excluded as `already_allocated`.

**Days**
8. Set one rider's `Days` to `Mon, Tue, Wed, Thu` and confirm the plan shows four days, not three.
9. Set another to `Wed, Thu, Fri` and confirm three days, not two.
10. Set a third to `Mon-Wed-Fri` and confirm Mon, Wed, Fri — not four days.

**Allotment**
11. With the `Drivers` and `Vehicles` tabs filled in, allot a fully paid cab and confirm a
    `ScheduledCabs` row appears and `Cabs.Status` becomes `allotted`.
12. Confirm `CabType` matches your `Vehicles` tab and is **not** `4-seater Sedan`.
13. Try to allot the same driver to a second cab at the same leg and time with overlapping
    dates. It must be refused, and nothing must be written.
14. Rename the `Drivers` tab temporarily and try to allot. You must get an error naming the
    missing tab, and no `ScheduledCabs` row.
15. Try to allot a cab where one rider is unpaid. It must be refused by name.

**Messages**
16. Open Messages, paste a real customer's number, pick the "cab is ready" template, and
    confirm every token fills from real data with no curly brackets left.
17. Paste a number belonging to a rider with no allotment yet. The card must be **disabled**
    and say what is missing. Confirm no WhatsApp link opens.

**Rider status**
18. As a rider sitting on Filling up, have the office put them in a cab, and confirm the rider
    panel moves itself to Pool full within about 8 seconds without a refresh.
19. Approve the payment and confirm the rider panel moves to All set and shows the real driver,
    vehicle and OTPs.
20. Tap "I am in the cab" and confirm a `RideEvents` row appears.

**Timer**
21. In the Apps Script editor, run `triggerStatus` and confirm it reports exactly one installed
    hourly trigger.

If you can, do 1–17 against a **copy** of the spreadsheet with its own deployment first, so a
mistake cannot touch live customer rows.

---

## 10. Honest status

The project is **not complete**. Every change in this pass is verified offline only.
The decisive blocker is that **`Routes` and `RouteStops` are empty and the admin panel has no
way to fill them**, and `poolPlan_` only groups riders on an approved route — so on live data
the pooling flow will return zero groups until a route is approved from the Apps Script editor
or the Routes screen in section 6F is built. Registration, payment, allotment and messaging are
now wired honestly and will report their own failures, but none of them has been exercised
against your live deployment.
