# CommutePro — Service Zones, Handover and Scoring

Three reported faults, their causes, and what changed. Read the deployment steps at the
bottom before pasting: one of these needs a one-time migration on the spreadsheet.

---

## Issue 1 — every rider read "out of zone"

### Cause

`syncLiveSheetData()` built each zone from the sheet with no coordinates:

```js
ZONES.push({ nm: z['Zone'], ty: ..., km: 2.5, active: ... });   // no lat, no lng
```

but `inZone()` is a geometric test:

```js
ZONES.forEach(function(z){ if(road(hav(ll,[z.lat,z.lng]))<=z.km) ok=true; });
```

`hav(ll,[undefined,undefined])` returns `NaN`, and `NaN <= 2.5` is `false`, so **no pin
was ever inside any circle**. Every registration reported "out of zone", `regZone().ok`
was false, the "Send to pooling" button was replaced by "Move to the waitlist", and
pooling received nobody.

The reason it could not work as written: the `Zones` tab had no geometry at all. Its
schema was `['Zone','Type','Active']`, `setZone_` persisted only those three, and the
latitude / longitude / radius inputs in the Zones tab fell through to a dead branch
(`"Editing is wired in the real panel"`). The backend decided zones by text matching
(`zonesFromLabel_`), the admin panel by circles — two incompatible models, one of them
with no data behind it.

### Fix — the sheet is now the source of truth for geometry

- `Code.gs` — `TABS.Zones` is `['Zone','Type','Active','Lat','Lng','RadiusKm']`.
- `Code.gs` — new `ensureColumns_(ss, name)` appends headers a tab is missing. Needed
  because `ensureSheet_` only writes headers when it *creates* a sheet, so a column added
  to `TABS` later never appeared on an existing tab — and `routeAppend_` silently dropped
  it while `routeSetCells_` silently skipped it. The write looked like it worked and the
  value was nowhere.
- `Code.gs` — new `migrateSchema()`, safe to re-run, brings every tab up to its schema.
- `Ops.gs` — `setZone_` accepts and validates `lat`, `lng`, `radiusKm` and persists them.
  Geometry is optional on the call so an activate/deactivate toggle need not resend it.
  It calls `ensureColumns_` first.
- `Code.gs` — new `zonesMissingGeometry_()`; `adminPools` returns it as
  `zonesMissingGeometry`.
- `admin.html` — the sync reads `Lat`/`Lng`/`RadiusKm` and marks a row with no centre
  `geo:false` instead of inventing one.
- `admin.html` — new `usableZones(ty)`: only an **active** zone with a **real centre and
  radius** is a circle. `zoneOf`/`inZone` go through it, and `zoneSide()` keeps home pins
  from being tested against office circles.
- `admin.html` — the zone editors now save. `data-zn` was handled on **click** and
  assigned the string `"0.lat"` to `ZN`, the object that renders that very tab, so
  touching a latitude box blanked the screen. It is now a `change` listener that
  validates, writes to the sheet, and rolls back on refusal.
- `admin.html` — "Add a pickup zone" asks for the centre and radius up front.
- `admin.html` — an unfilled table no longer blames the rider. `zonesUnconfigured()`
  distinguishes "we do not serve you" from "we left a cell blank"; the card shows
  **zones not set up** and the Zones tab shows a blocking banner.

### Verified

With geometry present: Uppal X Roads, Uppal Metro, Habsiguda and AS Rao Nagar all match;
Nagole (4.8 km from the nearest 3.5 km centre) and Miyapur correctly do not. With
geometry absent, `regZone()` returns `unset:true` and the explanatory message instead of
"out of area".

---

## Issue 2 — handover to New Cabs did nothing

### Cause (two independent faults)

**1. The panel decided before the server did.** The `f.k==='hand'` branch flipped
`p.state='handed'`, pushed a cab into `CABS` and printed success, *then* called
`sheetGet('handoverPool', ...)` — and ended with `.catch(function(){})`, an empty
swallow. The `res.ok === false` case printed nothing either. So a refusal appeared as a
success, and the next `pullSheet()` read the real state back and deleted the cab again.

**2. What was refusing.** `handoverPool_` required
`covered === seater * POOL_DAYS.length` — **seat-days**, not seats. A 4-seater needed 20.
Four riders travelling three days each is 12, so a pool the board correctly showed as
full was refused. Part-week seats are the product, not an incomplete pool.

It also refuses when a rider's status is no longer `filling`, the route is no longer
`approved`, or `priceFor_` finds no single matching price row — all of which were
invisible for the same reason.

### Fix

- `Ops.gs` — fullness is now **every seat taken, with no seat held twice on one day**,
  plus a check that no seat is booked with zero travelling days. The seat-day count is
  still reported (`seatDays` / `seatDaysMax`) for display. Clash messages name the seat
  and the day.
- `admin.html` — live, the server decides first; nothing local moves until it agrees, so
  a failure needs no rollback. Two new flow steps: `sending` ("nothing has moved yet") and
  `error`, which prints the sheet's own reason, lists the usual causes, and offers
  **Try again**. Offline behaviour is unchanged.

### Verified

| Pool | Result |
|---|---|
| 4/4 seats, 11/20 seat-days | hands over |
| 3 of 4 seats taken | refused — `3 of 4 seats taken` |
| Two riders, seat 1, Monday | refused — `seat 1 on Mon` |
| Seat 4 with no travelling days | refused — `Seat 4 has no travelling days booked` |

---

## Issue 3 — the score was only 0/100 or 100/100

### Cause (three faults, compounding)

**1. Rider shape mismatch — the big one.** The backend writes members as
`{ref, seat, days}`; every scoring function in the panel reads `{cus, stop, seat}`. The
sync pushed the backend shape straight through, so `cus(r.cus)` was `undefined` for every
rider in a synced pool:

- `grid()` skipped everyone → `filled/cells = 0/20` → cover **0/30**
- `endsOf()` returned no stops → `maxAlone = 0` → `factor = 2` → dist **0/50**
- `chainCost()` hit its unknown branch, **which had no `settle` key** → `settleSum +=
  undefined` → `NaN` → the whole score was `NaN`

**2. The distance term was a cliff.** `1 - (factor-1)/0.5` gives full marks at a detour
factor of 1.0 and zero by 1.5. Almost no real pool lands in a window that narrow, so the
term returned 50 or 0 and nothing between.

**3. The round-trip term was effectively binary.** `settle` was `1` for one-way and
settled, `0` for no-pool, and `0.15 × coverage` at best for a return still filling — which
rounds to 0 or 3 out of 20.

Two related data faults fed this: `loginDays` and `logoutDays` were both copied from the
single `Days` column regardless of whether the rider booked that leg, inventing an evening
booking for every morning-only rider (so the `one way` tier was unreachable); and
`legs[leg].pool` was set to the literal string `'CAB'`, which is not a pool id, so
`pool('CAB')` was undefined and every rider scored as owing a second cab.

### Fix

- `admin.html` — the pools sync translates members to `{cus, stop, seat, days, t}`,
  resolving `stop` from the rider's Leads row when the pool record omits it.
- `admin.html` — `loginDays`/`logoutDays` are only populated for a leg the rider booked a
  time for.
- `admin.html` — new `reconcileLegPools()` runs after every sync and sets each rider's
  per-leg pool from actual `POOLS` membership, and from `CABS` for riders already running.
- `admin.html` — `chainCost`'s unknown branch returns `settle: 0`; `evalPool` guards both
  accumulators and clamps a non-finite total to 0. A score shown next to a decision is
  never `NaN`.
- `admin.html` — the distance term reaches zero at a detour factor of **2.0**
  (`DIST_FLOOR`), where the cab covers twice the worst-off rider's own journey and sharing
  stops paying for itself. Graded in between.
- `admin.html` — `settle` has a floor for having a return pool at all plus a graded share:
  aligned **0.30–0.70**, mismatched **0.15–0.40**, no pool booked **0.05**. The tiers now
  separate.
- `admin.html` — a pool with no stop coordinates scores dist 0 **and is marked
  infeasible with a stated reason**, rather than silently reading as a terrible route when
  it means an unknown one.

### Verified

| Scenario | Score | dist / cover / round |
|---|---|---|
| Unknown rider in the pool (was `NaN`) | 58 | — |
| Return booked, no cab for it yet | 80 | 49 / 30 / 1 |
| Spread-out homes, one-way, full week | 85 | 35 / 30 / 20 |
| Return pooled, aligned, half full | 89 | 49 / 30 / 10 |
| Part week, one-way (16/20 seat-days) | 93 | 49 / 24 / 20 |
| Tight pool, one-way, full week | 97 | 47 / 30 / 20 |
| Return pooled and already full | 99 | 49 / 30 / 20 |

`DIST_FLOOR` (admin.html, beside `W`) is the one dial worth knowing: raise it to forgive
longer detours, lower it to be stricter.

---

## Deploying

1. Paste `Code.gs`, `Routes.gs`, `Pooling.gs`, `Ops.gs` into the Apps Script project.
2. **Run `migrateSchema()` once from the editor.** This adds `Lat`, `Lng` and `RadiusKm`
   to the existing `Zones` tab. Without it those writes go nowhere and Issue 1 persists —
   existing tabs do not gain columns on their own.
3. Deploy the Web App and publish `admin.html` and `index.html`.
4. Open **Zones and pricing** and fill in a centre and radius for every active zone. Any
   zone still missing one is listed in a banner at the top of that tab, and riders in it
   read as *zones not set up* rather than *out of zone*. Copy centres from Google Maps:
   right-click the middle of the area and click the coordinates.
5. Re-check Registrations. Riders inside a circle now show **In area** with a working
   "Send to pooling" button.

Two notes. Renaming a zone is deliberately refused in the editor — the name is what
Pricing, Routes and the rider link all match on, so a rename is an add plus a retire.
And a zone saved with only part of a centre is kept on screen but not written to the
sheet; a half-circle would make the rider link match against nonsense.

## Still worth doing

- The backend matches zones by **text** (`zonesFromLabel_`) while the panel now matches
  by **circle**. They agree whenever a zone name appears in the rider's typed address,
  which is the common case, but they can disagree. Moving `zonesFromLabel_` onto the
  stored `Home pin` coordinates and the same circles would make one rule for both.
- `Ops.gs` still carries a `STAGING ONLY, not deployed` header while `Code.gs` routes
  `handoverPool`, `setZone` and `setWaitlist` to it. The comment is stale; worth deleting
  so nobody trusts it.
