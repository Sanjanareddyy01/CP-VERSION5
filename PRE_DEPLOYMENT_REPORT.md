# CommutePro — Pre-Deployment Repair, Audit & Integration Report

**Date:** 2026-12-01  
**Mode:** Repair, Hardening & Verification Only (No Live Mutation / No Unauthorized Deployment)  
**Original Web App URL (Masked):** `https://script.google.com/macros/s/AKfycbzY...KLeu_/exec`

---

## 1. Original Project Identification & Access Status

- **Original Web App URL Identified From:** Original `commutepro-admin-backup-2026-11-25T06-16-13-416Z/admin.html` (`LIVE.url`) and original `index.html`.
- **Masked URL:** `https://script.google.com/macros/s/AKfycbzY...KLeu_/exec` (alternate URL `AKfycbw...I4K` strictly excluded).
- **Spreadsheet Architecture Observed in Original `Code.original.gs`:** Container-bound Apps Script using `SpreadsheetApp.getActiveSpreadsheet()`. No literal Spreadsheet ID or Apps Script `scriptId` is embedded in any local file.
- **Live Backend State Observed on Original Endpoint (Read-Only Probe):**
  - `GET ?fn=ping&key=<original_key>` returned `{ ok: true }`.
  - `GET ?fn=adminPools&key=<original_key>` returned only 6 data keys: `leads` (22), `payments` (10), `pools` (0), `cabs` (0), `zones` (12), `pricing` (36). Keys `scheduledCabs`, `routes`, `routeStops`, and `rideEvents` are **missing** (the live endpoint is still running the pre-Phase-1 `Code.original.gs` script).
  - Phase 1 read endpoints (`riderStatus`, `listRoutes`, `poolPlan`, `triggerStatus`) all returned `{"ok":false,"error":"Unknown request: ..."}`.
- **Missing Environment Access Blocking Automated Deployment:**
  - `clasp` CLI is not installed and `~/.clasprc.json` does not exist.
  - No Google Workspace / Apps Script plugin is connected (`list_plugin_accounts` returned none).
  - Because Apps Script editor access and Google Sheet container ownership are unavailable from this environment, **current Apps Script Project ID, bound Spreadsheet ID, and live Deployment Version Number cannot be inspected automatically**, and pushing updated `.gs` files + creating a new Web App version on the original `/exec` deployment requires the repository owner to run the deployment steps below (or authorize `clasp` / Apps Script editor access).

---

## 2. Backup Confirmation

A complete pre-repair backup of all 14 project files was created on `2026-12-01` at:
`C:\Users\SANJANA REDDY\.gemini\antigravity\scratch\claude_zip_backup_2026-12-01`

---

## 3. Summary of Repairs Implemented (Code + UI + Tests)

### A. Refunds Permanently Removed (Out of Scope)
- **`Code.gs`:** Removed `Refunds` from `TABS` (now strictly **10 operational tabs**: `Leads`, `Pools`, `Cabs`, `ScheduledCabs`, `Zones`, `Pricing`, `Payments`, `Routes`, `RouteStops`, `RideEvents`). Removed `refunds` from `adminPools` and added `rideEvents: rows_('RideEvents')`. Removed `saveRefund`, `updateRefundStatus`, `findVerifiedPassengerPayment_`, and refund record generation inside `takeOutRider_()` and `dismissCab_()` — both now unseat/dismiss riders cleanly and reset lead statuses to `filling` (and reopen the pool on cab dismissal) with **zero refunds**.
- **`Ops.gs`:** Removed `Refunds` sheet read and `refunds` property from `riderStatus_()`. Wrapped `recordRideEvent_()` in `LockService.getScriptLock()`.
- **`admin.html`:** Removed `REFUNDS` global array, `refundsTab()`, `refundPlan()`, Refunds sub-tab under New Cabs, and refund action buttons (`data-rfdone`, `data-rffail`). Updated `finishDismiss`, `dismissFlow`, `finishSolo`, and `soloFlow` so riders return to `filling` pooling queues with zero refund prompts or records.
- **`index.html`:** Removed `window.RIDER_STATUS.refunds` UI block and refund guarantee wording.

### B. Security & Credential Hardening
- **`Code.gs`:** Removed hardcoded `var SECRET = 'CP2026byTK'`. Implemented fail-closed `getAdminSecret_()` reading `PropertiesService.getScriptProperties().getProperty('ADMIN_KEY')` with **no fallback to `'CP2026byTK'` or `'change-me'`**.
- **`admin.html` & `index.html`:** Verified zero hardcoded admin secrets (`CP2026byTK` absent) and zero hardcoded production Web App URLs (`DEFAULT_URL = ''`, `DEFAULT_KEY = ''` in `admin.html`; `localStorage.getItem('cp_endpoint') || ''` in `index.html`).

### C. Demo Data Elimination & Leftover UI Fixes
- **`admin.html`:** Emptied leftover hardcoded demo arrays (`SCHED`, `DRIVERS`, `VEHS`, `PAIRS`, `TRIPS`, `SOS`, `REBOOK`, `REGS`, `REG`, `ZONES`, `PRICE`, `OLDCABS`, `ALLOT`, `RIDESTART`, `NOSHOW`, `PAUSES`, `CABSPELLS`, `ALSORUNS`, `WEEKS`, `MONTHS`, `NOTES`, `CABCHG`, `CUS`, `POOLS`, `CABS`), and ensured `syncLiveSheetData()` clears `SCHED`, `DRIVERS`, `VEHS`, `TRIPS`, and `REG` unconditionally even when optional tabs are omitted by older payloads. Removed fake fallbacks in `saveAllotment` (`Assigned Driver`, `TS08AB1234`, `4827`, `3961`). Added empty-state guards to `mtDemand()`, `mtFunnel()`, and `mtPerf()`. Updated `SCRtoday()` and `SCRconn()` copy.

### D. Real-Data Compatibility & Bug Repairs
- **Time Serialization (`1899-12-30` / `1899-12-31` Fix):** Updated `rows_()` in `Code.gs` to format Sheet Date cells with `getFullYear() < 1905` using `ss.getSpreadsheetTimeZone()` and `'h:mm a'`, added `'Login time'` and `'Logout time'` to `setNumberFormat('@')` in `saveLead_()`, and applied `fmtSheetTime()` across `admin.html` (`syncLiveSheetData`, `SCRregs`, `SCRrides`, `SCRusers`, and cab/pool renderers).
- **`New Cabs -> Payments` Badge / List Mismatch (`0` vs `9` on Live Sheet):** Updated `paymentsTab()` and `SCRcabs()` in `admin.html` to include standalone rows from `LIVE.data.payments` alongside cab-linked rider payments so unpooled/legacy UTRs are visible in both `Today` (`9`) and `New Cabs -> Payments` (`9`).
- **Pooling Missing GPS Pin Explicit Handling:** Updated `poolPlan_()` and `createPool_()` in `Pooling.gs` to explicitly exclude (`missing_gps_pin`) or reject missing/invalid pickup or drop GPS pins instead of silently skipping corridor checks.

---

## 4. Real-Data Integrity Report (Read-Only Snapshot from Live Spreadsheet)

**Zero live rows were edited or deleted.** The anomalies below were observed in the read-only `adminPools` snapshot (`22` `Leads`, `10` `Payments`, `12` `Zones`, `36` `Pricing`) and await explicit owner approval before cleanup:

| Ref(s) | Tab | Problem Observed | Operational Risk | Recommended Correction |
|---|---|---|---|---|
| `ABHI1223`, `SANJ8963`, `FEFE1210` | `Leads`, `Payments` | Shared UTR `468503432101` appears on all 3 leads (`pickup`, `confirmed`, `office`), while `Payments` only lists `468503432101` under `SANJ8963` (₹1,800, blank `Verified`). | Fraud/cross-credit risk and pooling state confusion. | Confirm which rider legitimately paid `468503432101`; clear/replace UTR on the other 2 rows. |
| `ABHI1223` | `Leads`, `Payments` | `Leads` has `UTR=468503432101`, `Status=pickup`; `Payments` has 3 different unverified rows (`746526232001` ₹1920, `789456123026` ₹1740, `889632589514` ₹1400). | Reconciles to wrong amount/UTR during verification or pooling. | Audit `ABHI1223` payment history; archive superseded payment attempts and align status. |
| `EXAMPLE1`, `SANJ3623`, `SANJ_TEST`, `TEST3519`, `AUTO1636`, `RAJU5076`, `TEST5679` | `Leads`, `Payments` | Marked `confirmed` or `paid` in `Leads` with **0 rows in `Payments`** (`EXAMPLE1`, `SANJ3623`, `RAJU5076` also have blank `UTR`). | Admin thinks riders are paid/confirmed when `Payments` has no audit trail. | Reset stale test rows or insert verified `Payments` rows if payment occurred manually. |
| `SANJ8963`, `SAIX3003` | `Leads`, `Payments` | Marked `confirmed` in `Leads`, while `Payments.Verified` is blank. | Payment appears confirmed in `Leads` yet stays pending in `Today`/`Payments`. | Verify UTR in bank statement via `approvePayment` or revert `Leads.Status`. |
| `CP008490`, `FEFE1210`, `ABHI1223` | `Leads`, `Payments` | Incomplete step/status (`Step=1`/`details`, `Step=3`/`office`, `pickup`) while `UTR` is populated (`CP008490` also has blank `Payments.Amount`). | Partial submissions trigger false open payment items. | Clear test UTRs or move incomplete rows back to proper funnel step. |
| `SANJ_TEST`, `CP008490`, `ABHI1223`, `SANJ1223` | `Leads` | Shared phone `9849011223` across 4 Refs. | `riderStatus` / lookups by phone become ambiguous. | Archive test records (`SANJ_TEST`, `CP008490`) and ensure unique production phones. |
| `TEST3519`, `TEST5679` | `Leads` | Shared phone `9849055443`, name `Pooja Reddy`, and shared `UTR998877665544` with `0` `Payments` rows. | Duplicate synthetic `confirmed` accounts inflate demand. | Archive/remove test rows from live `Leads`. |
| `PRIY8797`, `FEFE1210` | `Leads` | Non-standard phone numbers (`1534948797`, `4541121210`). | WhatsApp/phone notifications and rider lookup fail. | Confirm valid 10-digit WhatsApp numbers with riders / archive `FEFE1210` test row. |
| `TEST9999`, `TEST`, `TEST0001`, `SANJ_TEST`, `CP008490`, `TEST3519`, `AUTO1636`, `TEST5679`, `EXAMPLE1` | `Leads` | Test/example rows mixed with production customer rows. | Pollutes pooling counts (`22` leads total) and demand metrics. | Export backup and remove/archive confirmed synthetic test rows with owner sign-off. |
| `SAIX3003`, `SAIX6220` | `Leads` | Non-standard / out-of-zone `Office` (`sara companies` with `confirmed`, `Sayeedabad Road...` with `waitlist`). | Fails route corridor matching (`unserviceable`). | Keep `SAIX6220` in `waitlist`; review `SAIX3003` actual drop zone before pooling. |
| 18 `Leads` rows | `Leads` | Raw Google Sheets epoch Date objects (`1899-12-30` / `1899-12-31` ISO strings) in `Login time` / `Logout time`. | Previously displayed raw `1899-12-3...` strings in Admin UI. | Masked cleanly by `fmtSheetTime()` now; deploying `Code.gs` formats server-side in `h:mm a` without mutating sheet cells. |

---

## 5. Verification Boundary: Offline Simulated vs Live Read-Only Checks

### Offline Simulated Test Results (Local Node.js Sandbox + GAS Mocks)
Executed after final code edits via `node run_all_tests.js`:
- **Suite 1 (`test_code_gs_suite.js`):** **38 / 38 PASSED** (`0` failed, `0` skipped) — covers header preservation, rotated `ADMIN_KEY` enforcing rejection of exposed `CP2026byTK`, `doPost` UTR pending protection, 10-tab `adminPools` (no `Refunds`), `saveRefund`/`updateRefundStatus` removal, `1899` Date formatting, triggers, and timer sweeps.
- **Suite 2 (`test_workflow.js`):** **56 / 56 PASSED** (`0` failed) — covers routes propose/approve/retire, pooling, cab handover, payment approve/reject, dismissal & rider reset without refunds, `riderStatus` OTP isolation, expiry sweep, rejected `CP2026byTK`, and `saveRefund`/`updateRefundStatus` removal.
- **Suite 3 (`test_phase1_audit_suite.js`):** **15 / 15 PASSED** (`0` failed) — covers composite zone splitting, direction & stop-order matching, 2.5 km corridor limit, explicit `missing_gps_pin` exclusion/rejection, duplicate UTR blocking, `riderStatus`, and `RideEvents`.
- **Suite 4 (`test_frontend_suite.js`):** **PASSED** (0 failures across all DOM/VM assertions: `index.html` & `admin.html` compilation, `pollRiderStatus`, `pullSheet`/`syncLiveSheetData`, all 19 Admin screens & sub-views including `New Cabs -> Payments` with direct+cab UTRs and zero `Refunds` UI, operational actions, `1899` time cleanup, and empty demo arrays).

### Live Read-Only Audit Results (`AKfycbzY...KLeu_/exec` Snapshot)
- Verified `orig_adminPools.json` (22 `Leads`, 10 `Payments`, 12 `Zones`, 36 `Pricing`) locally against updated `admin.html`:
  - **17 / 17** primary Admin screens rendered without error.
  - **0** raw `1899-12-3...` timestamps visible across all rendered screens.
  - Open payments aligned across **Today (`9`)** and **New Cabs -> Payments (`9`)**.
  - Demo arrays (`SCHED`, `DRIVERS`, `VEHS`, `TRIPS`) initialized empty (`0`).
- **NOT Tested Live (Blocked by Pre-Phase-1 Deployed Script & Missing Apps Script Editor Access):**
  - `ScheduledCabs`, `Routes`, `RouteStops`, `RideEvents` persistence against the live spreadsheet.
  - Live `riderStatus`, `listRoutes`, `poolPlan`, `createPool`, `recordRideEvent`, `approvePayment`, `rejectPayment`, `handoverCab`, `dismissCab`, `saveAllotment`, `checkExpiredTimers`.

---

## 6. Exact Step-by-Step Deployment Plan (Do Not Auto-Run `setup()` Without Approval)

1. **Confirm Access & Pre-Deploy Sheet Backup:** Open the existing Google Spreadsheet bound to `AKfycbzY...KLeu_` and make a manual spreadsheet copy (`File > Make a copy`) as an additional live snapshot.
2. **Rotate Exposed Secret in Script Properties (CRITICAL):**
   - Generate a new strong secret `NEW_ADMIN_KEY` (never reuse `CP2026byTK`).
   - In Google Sheet: **Extensions > Apps Script > Project Settings (gear icon) > Script Properties > Add script property**:
     - `ADMIN_KEY` = `<NEW_ADMIN_KEY>`
     - `ROUTES_API_KEY` = `<your Google Routes API key>` (if using route proposal API)
     - `ROUTE_APPROVERS` = `<comma-separated owner/admin names>`
3. **Upload Backend Files to the Same Apps Script Project:** Replace/add all four files together (removing any legacy `Refunds` code):
   - `Code.gs`
   - `Routes.gs`
   - `Pooling.gs`
   - `Ops.gs`
4. **Update Existing `/exec` Web App Version (Preserve Original URL):**
   - Click **Deploy > Manage deployments** > select the existing Web App deployment (`AKfycbzY...KLeu_`) > **Edit (pencil) > Version: New version > Deploy**. Do **not** create an unrelated second production deployment.
5. **Owner-Approved Initialization:**
   - Only after explicit approval, run `setup()` once from the Apps Script editor (or trigger menu) to ensure the 4 new additive tabs (`ScheduledCabs`, `Routes`, `RouteStops`, `RideEvents`) exist and install the single hourly `checkExpiredTimers` trigger without modifying any existing rows.
6. **Connect Staged Frontend (`admin.html` & `index.html`):**
   - Configure `cp.url` / `cp_endpoint` with `https://script.google.com/macros/s/AKfycbzY...KLeu_/exec` and enter the rotated `ADMIN_KEY` into the Admin Panel prompt (`cp.key`) instead of committing secrets into HTML.
7. **Post-Deploy Read-Only & Controlled Write Smoke Checks:**
   - Read-only: call `?fn=ping&key=<NEW_ADMIN_KEY>`, `?fn=adminPools&key=<NEW_ADMIN_KEY>`, verify legacy `CP2026byTK` returns unauthorized error, and verify `?fn=triggerStatus&key=<NEW_ADMIN_KEY>`.
   - Controlled test write: run one `proposeRoute` + `approveRoute`, verify `poolPlan`, then run one synthetic test cycle (`doPost` -> `createPool` -> `handoverPool` -> `saveAllotment` -> `riderStatus` -> `rideEvent` -> `dismissCab`) and remove synthetic test rows afterward.
