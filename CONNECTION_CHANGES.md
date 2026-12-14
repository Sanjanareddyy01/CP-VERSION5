# Rider status and pooling endpoints: what was disconnected and what changed

## What was wrong (found by reading the three layers side by side)
| Endpoint | Backend | Rider panel | Admin panel |
|---|---|---|---|
| `riderStatus` | defined, tested | called, but only from step 10 (Checking), so Filling up and Confirmed never received cab, seat or timer data | n/a |
| `poolPlan` | defined, tested | n/a | **never called** (0 references) |
| `createPool` | defined, tested | n/a | **never called** (0 references) |

The admin Pooling Centre built its pools only in the browser and saved them with `savePools`, so the route and corridor engine on the server was not reachable from the UI.

## Changes
**index.html (rider)**
- Polling of `riderStatus` now starts at step 6 (Filling up), not step 10.
- `updateRiderFromStatus`: if the server reports at least one cab for the rider while they are on Filling up or One leg stuck, the rider moves to Pool full. With no cab, they stay where they are.
- Removed leftover demo identity fallbacks from "Download my data" (test phone, test ID, company, emergency contact).
- Added `window.cpScreen` (read-only current tab and go-to) for tests.

**admin.html**
- Pooling Centre has a "Server pooling plan" card (only when connected to the sheet): Check now calls `poolPlan`, lists each group with route, leg, time, seater and rider count, shows why riders were left out, and Create pool calls `createPool` with that group's riders, then refreshes the plan and the sheet data.

**test_frontend_suite.js**
- Added: rider stays on Filling up with no cab, moves to Pool full when a cab exists; Pooling Centre renders the plan card, group list, Create pool button and left-out reasons.

## Test results (offline)
4 of 4 suites pass; 38 of 38 in the combined run. Not tested live: nothing here was run against the real Web App.

## Still needed before this works for real riders (needs your Apps Script access)
1. Paste Code.gs, Routes.gs, Pooling.gs, Ops.gs into the Apps Script project; set a rotated ADMIN_KEY in Script Properties.
2. Deploy a New version on the existing deployment.
3. Run `setup()` once (adds ScheduledCabs, Routes, RouteStops, RideEvents and the hourly `checkExpiredTimers` trigger).
4. Approve at least one route (`proposeRoute`, then `approveRoute`). `poolPlan` only pools riders onto approved routes, so with no approved route it returns zero groups.
5. Smoke test, read-only first: `?fn=triggerStatus&key=<KEY>`, `?fn=poolPlan&key=<KEY>`, then `?fn=riderStatus&ref=<REF>&phone=<10 digits>`.
