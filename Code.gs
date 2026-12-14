/**
 * CommutePro: Google Apps Script Backend (Phase 1 - Hardened & Corrected)
 *
 * Connects:
 *   1. Rider Panel (index.html)   -> saves leads, updates steps, logs UTR payments, polls payStatus
 *   2. Admin Panel (admin.html)   -> reads all operational tabs, approves/rejects payments,
 *                                   hands over cabs, tracks 24h payment timers, manages allotments & refunds
 *
 * SETUP (about 5 minutes):
 *   1. Open your Google Sheet, click Extensions > Apps Script.
 *   2. Deploy Code.gs, Routes.gs, Pooling.gs, and Ops.gs together.
 *   3. In Project Settings > Script Properties, set ADMIN_KEY to a rotated secret word
 *      (never hardcode or retain an exposed key in source code).
 *   4. After explicit approval, run setup() once to verify missing tabs/headers
 *      and install the hourly payment timer trigger safely without touching existing data.
 *   5. Click Deploy > Manage deployments > Edit > New version > Deploy.
 *      Web app address ends in /exec.
 */

var TABS = {
  Leads: ['Ref','Name','WhatsApp','Home','Home pin','Home (Google Maps)','Office','Office pin','Office (Google Maps)',
          'Company','Friend Ref','Emergency name','Emergency phone','Login time','Logout time','Days','Other timings',
          'Ride','Seater','Week total','Seat','UTR','Step','Status','Created','Updated'],
  Pools: ['Pool ID','Route','Login time','Seater','Riders','Status','Created'],
  Cabs: ['CabID','PoolID','Leg','Seater','Time','Route','Venue','Price','HandedAt','Status','RidersJSON','AllottedDate'],
  ScheduledCabs: ['CabID','PoolID','Leg','Route','DriverName','DriverPhone','VehiclePlate','CabType','OTPMorning','OTPEvening','StartDate','EndDate','CreatedAt'],
  Zones: ['Zone','Type','Active','Lat','Lng','RadiusKm'],
  Pricing: ['Home zone','Office zone','3 seater','4 seater','6 seater'],
  Payments: ['Ref','Name','Amount','UTR','Submitted','Verified','Verified by'],
  Routes: ['RouteID','Direction','PickupZones','StartLat','StartLng','DistanceMeters','Duration','Polyline','Status','Created','ApprovedBy','RetiredBy','Note'],
  RouteStops: ['RouteID','StopOrder','Zone','Lat','Lng'],
  RideEvents: ['EventID','Ref','Name','Phone','Event','Timestamp','Status']
};

/* Step mapping: 5 and above treated as finished by the admin panel */
var STEP = {
  details: 1, pickup: 2, office: 3, timings: 4, filling: 5,
  confirmed: 5, 'seat chosen': 5, checking: 5, paid: 5, verified: 6, waitlist: 0
};

/* ========================================================================= *
 *  UTILITY & NORMALIZATION HELPERS
 * ========================================================================= */

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function now_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

function nowIso_() {
  return new Date().toISOString();
}

/**
 * Normalizes header names for comparison: removes whitespace, underscores, dashes and lowercases.
 * E.g., 'Cab ID', 'CabID', 'Cab_ID' -> 'cabid'.
 */
function normCol_(h) {
  return String(h || '').replace(/[\s_-]/g, '').toLowerCase();
}

/**
 * Validates that an array of header strings contains no duplicate normalized column names.
 * Detects collisions such as 'Cab ID' vs 'CabID' vs 'Cab_ID'.
 */
function checkDuplicateHeaders_(head) {
  var seen = {};
  for (var i = 0; i < head.length; i++) {
    var raw = head[i];
    if (raw === '' || raw === null || raw === undefined) continue;
    var norm = normCol_(raw);
    if (!norm) continue;
    if (seen[norm] !== undefined) {
      return {
        hasDuplicate: true,
        normalized: norm,
        first: head[seen[norm]],
        second: raw,
        firstIndex: seen[norm],
        secondIndex: i
      };
    }
    seen[norm] = i;
  }
  return { hasDuplicate: false };
}

/**
 * Throws a descriptive error if duplicate normalized headers exist.
 */
function assertNoDuplicateHeaders_(head, sheetName) {
  var dup = checkDuplicateHeaders_(head);
  if (dup.hasDuplicate) {
    var nameStr = sheetName ? (' in sheet "' + sheetName + '"') : '';
    throw new Error('Duplicate normalized header detected' + nameStr + ': "' + dup.first + '" and "' + dup.second + '". Operation stopped.');
  }
}

/**
 * Returns sheet headers after verifying that no duplicate normalized headers exist.
 */
function headers_(sh) {
  var head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  var sName = sh.getName ? sh.getName() : '';
  assertNoDuplicateHeaders_(head, sName);
  return head;
}

/**
 * Finds index of column by normalized name.
 * Throws if the header row contains duplicate normalized columns.
 */
function findColIdx_(head, name) {
  assertNoDuplicateHeaders_(head);
  var target = normCol_(name);
  for (var i = 0; i < head.length; i++) {
    if (normCol_(head[i]) === target) return i;
  }
  return -1;
}

/**
 * Safely initializes an individual sheet if missing, creating standard headers from TABS schema.
 * DOES NOT call setupTriggers_() or perform multi-sheet setup side effects.
 */
function ensureSheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    var want = TABS[name];
    if (want && want.length > 0) {
      sh.getRange(1, 1, 1, want.length).setValues([want]);
      sh.setFrozenRows(1);
    }
  }
  return sh;
}

/**
 * ensureSheet_ only writes a header row when it creates the sheet, so a tab that
 * already exists never gains a column added to TABS later. Any such column is then
 * silently dropped by routeAppend_ and skipped by routeSetCells_ — the write appears
 * to succeed and the value is nowhere. This appends the missing headers in place,
 * leaving the existing columns and their order untouched. Safe to call repeatedly.
 */
function ensureColumns_(ss, name) {
  var want = TABS[name];
  if (!want || !want.length) return [];
  var sh = ss.getSheetByName(name);
  if (!sh) return [];
  var head = headers_(sh);
  var missing = want.filter(function (w) { return findColIdx_(head, w) < 0; });
  if (!missing.length) return [];
  sh.getRange(1, head.length + 1, 1, missing.length).setValues([missing]);
  if (!sh.getFrozenRows()) sh.setFrozenRows(1);
  return missing;
}

/**
 * One-time migration, safe to re-run: brings every existing tab up to its TABS schema.
 * Run from the Apps Script editor after pasting a new version of these files.
 */
function migrateSchema() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), added = {};
  Object.keys(TABS).forEach(function (name) {
    var cols = ensureColumns_(ss, name);
    if (cols.length) added[name] = cols;
  });
  return { ok: true, added: added };
}

/**
 * Active zones that have no usable circle. The admin panel shows these as a blocking
 * banner, because an active zone with no centre is the difference between "we do not
 * serve you" and "we forgot to fill in a cell".
 */
function zonesMissingGeometry_() {
  var bad = [];
  rows_('Zones').forEach(function (r) {
    if (String(r['Active'] || '').toLowerCase() !== 'yes') return;
    var lat = Number(r['Lat']), lng = Number(r['Lng']), km = Number(r['RadiusKm']);
    if (!isFinite(lat) || !isFinite(lng) || !isFinite(km) || km <= 0 ||
        (lat === 0 && lng === 0) || String(r['Lat']) === '' || String(r['Lng']) === '' || String(r['RadiusKm']) === '') {
      bad.push({ zone: String(r['Zone'] || ''), type: String(r['Type'] || '') });
    }
  });
  return bad;
}

function rows_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  var head = headers_(sh);
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
  var ssTz = (ss.getSpreadsheetTimeZone ? ss.getSpreadsheetTimeZone() : '') || Session.getScriptTimeZone();
  var scriptTz = Session.getScriptTimeZone();
  return vals.filter(function (r) { return r.some(function (c) { return c !== ''; }); })
    .map(function (r) {
      var o = {};
      head.forEach(function (h, i) {
        var v = r[i];
        if (v instanceof Date) {
          if (v.getFullYear() < 1905) {
            o[h] = Utilities.formatDate(v, ssTz, 'h:mm a');
          } else {
            o[h] = Utilities.formatDate(v, scriptTz, 'yyyy-MM-dd HH:mm:ss');
          }
        } else {
          o[h] = v;
        }
      });
      return o;
    });
}

function getAdminSecret_() {
  try {
    var v = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY');
    return v ? String(v).trim() : '';
  } catch (e) {
    return '';
  }
}

function checkAuth_(p) {
  var expected = getAdminSecret_();
  if (!expected) return false;
  var k = String((p && (p.key || p.secret || p.ADMIN_KEY)) || '').trim();
  return k !== '' && k === expected;
}

/* ========================================================================= *
 *  SETUP & TRIGGER INSTALLATION
 * ========================================================================= */

/**
 * Admin setup function: initializes missing tabs, adds missing headers,
 * validates duplicate headers, and configures the hourly trigger.
 */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var want = TABS[name];
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, want.length).setValues([want]);
      sh.setFrozenRows(1);
    } else {
      var have = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
      assertNoDuplicateHeaders_(have, name);
      var haveNorm = have.map(function (h) { return normCol_(h); });
      want.forEach(function (h) {
        var hNorm = normCol_(h);
        if (haveNorm.indexOf(hNorm) < 0) {
          sh.getRange(1, sh.getLastColumn() + 1).setValue(h);
          haveNorm.push(hNorm);
        }
      });
    }
  });

  // Install hourly background timer trigger safely without creating duplicates
  return setupTriggers_();
}

/**
 * Configures the hourly trigger for checkExpiredTimers.
 * Detects pre-existing duplicates for this handler without deleting unrelated triggers.
 */
function setupTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  var handlerName = 'checkExpiredTimers';
  var matchingTriggers = [];
  var unrelatedCount = 0;

  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === handlerName) {
      matchingTriggers.push(triggers[i]);
    } else {
      unrelatedCount++;
    }
  }

  var duplicatesDetected = 0;
  if (matchingTriggers.length > 1) {
    duplicatesDetected = matchingTriggers.length - 1;
    // Remove extra duplicate triggers of checkExpiredTimers only
    for (var d = 1; d < matchingTriggers.length; d++) {
      if (typeof ScriptApp.deleteTrigger === 'function') {
        ScriptApp.deleteTrigger(matchingTriggers[d]);
      }
    }
  } else if (matchingTriggers.length === 0) {
    ScriptApp.newTrigger(handlerName).timeBased().everyHours(1).create();
  }

  return {
    ok: true,
    handler: handlerName,
    installed: true,
    duplicatesDetected: duplicatesDetected,
    unrelatedPreserved: unrelatedCount
  };
}

/* ========================================================================= *
 *  REQUEST DISPATCHERS (doGet and doPost)
 * ========================================================================= */

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    return handleDispatch_(p, p.fn);
  } catch (err) {
    return json_({ ok: false, error: err.message || String(err) });
  }
}

function doPost(e) {
  var d = {};
  try {
    d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'Bad JSON: ' + String(err) });
  }

  if (d.fn === 'rideEvent') {
    return json_(recordRideEvent_(d));
  }

  // Rider Panel registration and step submission (no explicit fn parameter)
  if (!d.fn) {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      saveLead_(d);
      var ref = String(d.ref || d.Ref || d.refId || d.id || '');
      if (d.utr) {
        savePayment_(ref, d);
        syncRiderPaymentToCabs_(ref, d.utr);
      }
      return json_({ ok: true, ref: ref });
    } catch (err) {
      return json_({ ok: false, error: err.message || String(err) });
    } finally {
      lock.releaseLock();
    }
  }

  try {
    return handleDispatch_(d, d.fn);
  } catch (err) {
    return json_({ ok: false, error: err.message || String(err) });
  }
}

function handleDispatch_(p, fn) {
  // Public endpoints (no admin key required)
  if (fn === 'waitCount') {
    var area = String(p.area || '').toLowerCase();
    var n = rows_('Leads').filter(function (r) {
      return String(r['Status']) === 'waitlist' &&
             (!area || String(r['Home'] || '').toLowerCase().indexOf(area) >= 0);
    }).length;
    return json_({ ok: true, count: n });
  }

  if (fn === 'payStatus') {
    return json_({ ok: true, status: payStatus_(String(p.ref || '')) });
  }

  if (fn === 'riderStatus') {
    return json_(riderStatus_(p));
  }

  if (fn === 'rideEvent') {
    return json_(recordRideEvent_(p));
  }

  // Admin endpoints (strictly enforce ScriptProperties ADMIN_KEY)
  if (!getAdminSecret_()) {
    return json_({ ok: false, error: 'Admin secret is not configured in Script Properties (ADMIN_KEY).' });
  }
  if (!checkAuth_(p)) {
    return json_({ ok: false, error: 'Wrong or missing secret word.' });
  }

  if (fn === 'ping') return json_({ ok: true });

  if (fn === 'approvePayment') {
    return json_(decidePayment_(String(p.ref || ''), String(p.utr || ''), true, String(p.by || 'Admin')));
  }

  if (fn === 'rejectPayment') {
    return json_(decidePayment_(String(p.ref || ''), String(p.utr || ''), false, String(p.by || 'Admin')));
  }

  if (fn === 'adminPools') {
    return json_({
      ok: true,
      leads: rows_('Leads'),
      pools: rows_('Pools'),
      cabs: rows_('Cabs'),
      scheduledCabs: rows_('ScheduledCabs'),
      zones: rows_('Zones'),
      /* Active zones with no usable circle. The panel shows this as a blocking banner
         instead of quietly marking every rider "out of zone". */
      zonesMissingGeometry: zonesMissingGeometry_(),
      pricing: rows_('Pricing'),
      payments: rows_('Payments'),
      routes: rows_('Routes'),
      routeStops: rows_('RouteStops'),
      rideEvents: rows_('RideEvents'),
      /* The owner's own fleet registers, read only. Absent or malformed tabs come back
         as an empty list plus a note, so every other tab still loads. */
      drivers: readFleetTabSafe_('Drivers'),
      vehicles: readFleetTabSafe_('Vehicles'),
      fleetNotes: fleetTabNotes_()
    });
  }

  // Routes & Pooling Engine
  if (fn === 'listRoutes') return json_(listRoutes_(p));
  if (fn === 'proposeRoute') return json_(proposeRoute_(p));
  if (fn === 'approveRoute') return json_(approveRoute_(p));
  if (fn === 'retireRoute') return json_(retireRoute_(p));
  if (fn === 'poolPlan') return json_(poolPlan_(p));
  if (fn === 'createPool') return json_(createPool_(p));

  // Operations Module (Ops.gs)
  if (fn === 'handoverPool') return json_(handoverPool_(p));
  if (fn === 'setWaitlist') return json_(setWaitlist_(p));
  if (fn === 'setZone') return json_(setZone_(p));
  if (fn === 'setPrice') return json_(setPrice_(p));
  if (fn === 'triggerStatus') return json_(triggerStatus_());

  // Phase 1 Admin Backend Operations
  if (fn === 'handoverCab') return json_(handoverCab_(p));
  if (fn === 'updateCabSeat') return json_(updateCabSeat_(p));
  if (fn === 'takeOutRider') return json_(takeOutRider_(p));
  if (fn === 'dismissCab') return json_(dismissCab_(p));
  if (fn === 'saveAllotment') return json_(saveAllotment_(p));
  if (fn === 'savePools') return json_(savePools_(p));
  if (fn === 'checkExpiredTimers') return json_(checkExpiredTimers_());

  return json_({ ok: false, error: 'Unknown function: ' + fn });
}

/* ========================================================================= *
 *  RIDER PANEL & PAYMENT LOGIC
 * ========================================================================= */

function saveLead_(d) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Leads') || ensureSheet_(ss, 'Leads');
  var head = headers_(sh);

  function col(name) {
    var i = findColIdx_(head, name);
    if (i < 0) {
      sh.getRange(1, sh.getLastColumn() + 1).setValue(name);
      head = headers_(sh);
      i = head.length - 1;
    }
    return i;
  }

  var ref = String(d.ref || d.Ref || d.refId || d.id || '');
  if (!ref) ref = 'R' + Math.floor(100000 + Math.random() * 900000);

  var row = -1, cur = head.map(function () { return ''; });
  if (sh.getLastRow() >= 2) {
    var refCol = findColIdx_(head, 'Ref');
    var refs = sh.getRange(2, refCol + 1, sh.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < refs.length; i++) {
      if (String(refs[i][0]) === ref) {
        row = i + 2;
        cur = sh.getRange(row, 1, 1, head.length).getValues()[0];
        break;
      }
    }
  }

  function put(h, val) {
    if (val !== undefined && val !== null && val !== '') cur[col(h)] = val;
  }

  put('Ref', ref);
  put('Name', d.name || d.Name);
  put('WhatsApp', d.phone || d.whatsapp || d.WhatsApp);
  put('Home', d.pickup || d.Home);
  put('Home pin', d.pickupPin || d['Home pin']);
  put('Home (Google Maps)', d.pickupLink || d['Home (Google Maps)']);
  put('Office', d.office || d.Office);
  put('Office pin', d.officePin || d['Office pin']);
  put('Office (Google Maps)', d.officeLink || d['Office (Google Maps)']);
  put('Company', d.company || d.Company);
  put('Friend Ref', d.refBy || d['Friend Ref']);
  put('Emergency name', d.ecName || d['Emergency name']);
  put('Emergency phone', d.ecPhone || d['Emergency phone']);
  put('Login time', d.reach || d['Login time']);
  put('Logout time', d.leave || d['Logout time']);
  put('Days', d.days || d.Days);
  put('Other timings', d.other || d['Other timings']);
  put('Ride', d.ride || d.Ride);
  put('Seater', d.seater || d.Seater);
  put('Week total', d.week || d['Week total']);
  put('Seat', d.seat || d.Seat);
  put('UTR', d.utr || d.UTR);

  var status = String(d.status || d.Status || '');
  var newStep = (d.step !== undefined && d.step !== '') ? Number(d.step) : (STEP[status] || 0);
  var oldStep = Number(cur[col('Step')]) || 0;
  cur[col('Step')] = Math.max(oldStep, newStep);
  if (status) cur[col('Status')] = status;
  if (!cur[col('Created')]) cur[col('Created')] = now_();
  cur[col('Updated')] = now_();

  if (row > 0) {
    sh.getRange(row, 1, 1, head.length).setValues([cur]);
  } else {
    sh.appendRow(cur);
    row = sh.getLastRow();
  }

  ['WhatsApp', 'Home pin', 'Office pin', 'Emergency phone', 'UTR', 'Login time', 'Logout time'].forEach(function (h) {
    var cIdx = findColIdx_(head, h);
    if (cIdx >= 0) sh.getRange(row, cIdx + 1).setNumberFormat('@');
  });

  var waCol = findColIdx_(head, 'WhatsApp');
  if (waCol >= 0) sh.getRange(row, waCol + 1).setValue(String(cur[waCol]));
  var epCol = findColIdx_(head, 'Emergency phone');
  if (epCol >= 0) sh.getRange(row, epCol + 1).setValue(String(cur[epCol]));
  var utrCol = findColIdx_(head, 'UTR');
  if (utrCol >= 0) sh.getRange(row, utrCol + 1).setValue(String(cur[utrCol]));
}

function payStatus_(ref) {
  if (!ref) return 'none';
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Payments');
  if (!sh || sh.getLastRow() < 2) return 'none';
  var head = headers_(sh), vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
  var rc = findColIdx_(head, 'Ref'), vc = findColIdx_(head, 'Verified');
  if (rc < 0 || vc < 0) return 'none';
  for (var i = vals.length - 1; i >= 0; i--) {
    if (String(vals[i][rc]) === ref) {
      var v = String(vals[i][vc] || '').trim();
      return v === '' ? 'pending' : (v.toLowerCase() === 'rejected' ? 'rejected' : 'verified');
    }
  }
  return 'none';
}

function decidePayment_(ref, utr, ok, by) {
  if (!ref) return { ok: false, error: 'No ref.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Payments');
    if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'No payments yet.' };
    var head = headers_(sh), vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
    var rc = findColIdx_(head, 'Ref'), uc = findColIdx_(head, 'UTR'), vc = findColIdx_(head, 'Verified'), bc = findColIdx_(head, 'Verified by');
    var row = -1;
    for (var i = vals.length - 1; i >= 0; i--) {
      if (String(vals[i][rc]) === ref && (!utr || String(vals[i][uc]) === utr)) { row = i + 2; break; }
    }
    if (row < 0) return { ok: false, error: 'No payment found for that rider.' };
    sh.getRange(row, vc + 1).setValue(ok ? now_() : 'rejected');
    if (bc >= 0) sh.getRange(row, bc + 1).setValue(by);

    // Update rider's status in Leads
    var lead = ss.getSheetByName('Leads');
    if (lead && lead.getLastRow() >= 2) {
      var lh = headers_(lead), lrefCol = findColIdx_(lh, 'Ref');
      if (lrefCol >= 0) {
        var refs = lead.getRange(2, lrefCol + 1, lead.getLastRow() - 1, 1).getValues();
        for (var j = 0; j < refs.length; j++) {
          if (String(refs[j][0]) === ref) {
            var r = j + 2;
            var stCol = findColIdx_(lh, 'Status');
            if (stCol >= 0) lead.getRange(r, stCol + 1).setValue(ok ? 'verified' : 'payment not matched');
            var stepCol = findColIdx_(lh, 'Step');
            if (ok && stepCol >= 0) lead.getRange(r, stepCol + 1).setValue(6);
            var updCol = findColIdx_(lh, 'Updated');
            if (updCol >= 0) lead.getRange(r, updCol + 1).setValue(now_());
            break;
          }
        }
      }
    }

    // Also update matching Cab seat if cab exists
    var cabsSh = ss.getSheetByName('Cabs');
    if (cabsSh && cabsSh.getLastRow() >= 2) {
      var ch = headers_(cabsSh), rjCol = findColIdx_(ch, 'RidersJSON');
      if (rjCol >= 0) {
        var cabVals = cabsSh.getRange(2, 1, cabsSh.getLastRow() - 1, ch.length).getValues();
        for (var k = 0; k < cabVals.length; k++) {
          var rjStr = String(cabVals[k][rjCol] || '');
          if (rjStr && rjStr.indexOf(ref) >= 0) {
            try {
              var riders = JSON.parse(rjStr);
              var changed = false;
              riders.forEach(function (x) {
                if (x.cus === ref) {
                  x.st = ok ? 'verified' : 'nomatch';
                  x.by = by;
                  x.timerStart = ''; // Option A: timer stops; seat held until corrected UTR or manual admin Take out
                  changed = true;
                }
              });
              if (changed) {
                cabsSh.getRange(k + 2, rjCol + 1).setValue(JSON.stringify(riders));
              }
            } catch (e) {}
          }
        }
      }
    }

    return { ok: true, status: ok ? 'verified' : 'rejected' };
  } finally {
    lock.releaseLock();
  }
}

function savePayment_(ref, d) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Payments') || ensureSheet_(ss, 'Payments');
  var head = headers_(sh);
  var u = findColIdx_(head, 'UTR');
  if (u < 0) { u = head.length; sh.getRange(1, u + 1).setValue('UTR'); head = headers_(sh); }

  var utrStr = String(d.utr || '').trim();
  if (sh.getLastRow() >= 2) {
    var seen = sh.getRange(2, u + 1, sh.getLastRow() - 1, 1).getValues();
    var rc = findColIdx_(head, 'Ref');
    var refVals = rc >= 0 ? sh.getRange(2, rc + 1, sh.getLastRow() - 1, 1).getValues() : [];
    for (var i = 0; i < seen.length; i++) {
      if (String(seen[i][0]).trim() === utrStr) {
        var existingRef = refVals.length > i ? String(refVals[i][0]).trim() : '';
        if (existingRef && existingRef !== ref) {
          throw new Error('Duplicate UTR: This UTR has already been submitted by another rider (' + existingRef + ').');
        }
        var vcol = findColIdx_(head, 'Verified');
        if (vcol >= 0 && String(sh.getRange(i + 2, vcol + 1).getValue()).toLowerCase() === 'rejected') {
          sh.getRange(i + 2, vcol + 1).setValue('');
        }
        syncRiderPaymentToCabs_(ref, utrStr);
        return;
      }
    }
  }

  var o = {
    'Ref': ref,
    'Name': d.name || '',
    'Amount': d.week || '',
    'UTR': utrStr,
    'Submitted': now_(),
    'Verified': '',
    'Verified by': ''
  };
  var row = head.map(function (h) { return o[h] !== undefined ? o[h] : ''; });
  sh.appendRow(row);
  sh.getRange(sh.getLastRow(), u + 1).setNumberFormat('@').setValue(utrStr);

  syncRiderPaymentToCabs_(ref, utrStr);
}

/**
 * Synchronizes submitted/corrected UTR directly to any active Cab matching this passenger.
 * Critical for Rider Panel sync('checking') flow:
 *   - Updates matching seat in RidersJSON with submitted UTR.
 *   - Transitions payment state to 'pending'.
 *   - Clears 24-hour timerStart immediately.
 */
function syncRiderPaymentToCabs_(ref, utr) {
  if (!ref || !utr) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cabsSh = ss.getSheetByName('Cabs');
  if (!cabsSh || cabsSh.getLastRow() < 2) return;

  var head = headers_(cabsSh);
  var rjCol = findColIdx_(head, 'RidersJSON');
  var stCol = findColIdx_(head, 'Status');
  if (rjCol < 0) return;

  var vals = cabsSh.getRange(2, 1, cabsSh.getLastRow() - 1, head.length).getValues();
  for (var i = 0; i < vals.length; i++) {
    var cabStatus = stCol >= 0 ? String(vals[i][stCol] || '').toLowerCase() : '';
    if (cabStatus === 'dismissed') continue;

    var rjStr = String(vals[i][rjCol] || '');
    if (rjStr && rjStr.indexOf(ref) >= 0) {
      try {
        var riders = JSON.parse(rjStr);
        var changed = false;
        riders.forEach(function (r) {
          if (r.cus === ref) {
            r.utr = String(utr).trim();
            r.st = 'pending';
            r.timerStart = ''; // Clear timer immediately upon UTR submission
            changed = true;
          }
        });
        if (changed) {
          cabsSh.getRange(i + 2, rjCol + 1).setValue(JSON.stringify(riders));
        }
      } catch (e) {}
    }
  }
}

/* ========================================================================= *
 *  HARDENED ADMIN OPERATIONS
 * ========================================================================= */

/**
 * 1. handoverCab: Moves a full pool into a persistent Cab record with 24h timer initialized.
 */
function handoverCab_(p) {
  var cabId = String(p.cabId || p.id || '').trim();
  var poolId = String(p.poolId || p.pool || '').trim();
  if (!cabId || !poolId) return { ok: false, error: 'CabID and PoolID are required.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Cabs') || ensureSheet_(ss, 'Cabs');
    var head = headers_(sh);
    var cidCol = findColIdx_(head, 'CabID');

    // Prevent duplicate CabIDs
    if (sh.getLastRow() >= 2 && cidCol >= 0) {
      var ids = sh.getRange(2, cidCol + 1, sh.getLastRow() - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) {
        if (String(ids[i][0]) === cabId) {
          return { ok: false, error: 'Cab ' + cabId + ' already exists.' };
        }
      }
    }

    var handedAt = p.handedAt || nowIso_();
    var rawRiders = p.riders;
    var riders = [];
    if (typeof rawRiders === 'string') {
      try { riders = JSON.parse(rawRiders); } catch (e) { riders = []; }
    } else if (Array.isArray(rawRiders)) {
      riders = rawRiders;
    }

    // Ensure each unpaid rider has timerStart initialized to handedAt
    riders.forEach(function (r) {
      if (r.st === 'none' && !r.timerStart) {
        r.timerStart = handedAt;
      }
    });

    var o = {
      'CabID': cabId,
      'PoolID': poolId,
      'Leg': p.leg || 'login',
      'Seater': p.seater || 4,
      'Time': p.time || p.at || '',
      'Route': p.route || '',
      'Venue': p.venue || p.dest || '',
      'Price': p.price || 0,
      'HandedAt': handedAt,
      'Status': 'handed',
      'RidersJSON': JSON.stringify(riders),
      'AllottedDate': ''
    };

    var row = head.map(function (h) {
      for (var k in o) {
        if (normCol_(k) === normCol_(h)) return o[k];
      }
      return '';
    });

    sh.appendRow(row);

    // Update pool status in Pools tab if present
    var poolSh = ss.getSheetByName('Pools');
    if (poolSh && poolSh.getLastRow() >= 2) {
      var ph = headers_(poolSh), pidCol = findColIdx_(ph, 'Pool ID'), pstCol = findColIdx_(ph, 'Status');
      if (pidCol >= 0 && pstCol >= 0) {
        var pids = poolSh.getRange(2, pidCol + 1, poolSh.getLastRow() - 1, 1).getValues();
        for (var j = 0; j < pids.length; j++) {
          if (String(pids[j][0]) === poolId) {
            poolSh.getRange(j + 2, pstCol + 1).setValue('handed');
            break;
          }
        }
      }
    }

    return { ok: true, cabId: cabId, handedAt: handedAt };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 2. updateCabSeat: Updates payment/seat state on a Cab, stopping the timer on UTR submission.
 */
function updateCabSeat_(p) {
  var cabId = String(p.cabId || '').trim();
  var cusId = String(p.cusId || p.ref || '').trim();
  if (!cabId || !cusId) return { ok: false, error: 'CabID and CusID/Ref are required.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Cabs');
    if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'No cabs found.' };
    var head = headers_(sh);
    var cidCol = findColIdx_(head, 'CabID'), rjCol = findColIdx_(head, 'RidersJSON');
    if (cidCol < 0 || rjCol < 0) return { ok: false, error: 'Cabs sheet missing required columns.' };

    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
    var rowIdx = -1;
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][cidCol]) === cabId) { rowIdx = i + 2; break; }
    }
    if (rowIdx < 0) return { ok: false, error: 'Cab ' + cabId + ' not found.' };

    var riders = [];
    try { riders = JSON.parse(vals[rowIdx - 2][rjCol]); } catch (e) { riders = []; }

    var found = false;
    riders.forEach(function (r) {
      if (r.cus === cusId) {
        found = true;
        if (p.status) r.st = p.status;
        if (p.utr) r.utr = p.utr;
        if (p.timerStart) r.timerStart = p.timerStart;
        if (p.by) r.by = p.by;
        // Submitting UTR or verification stops unpaid timer
        if (r.st === 'pending' || r.st === 'verified') {
          r.timerStart = '';
        }
      }
    });

    if (!found) return { ok: false, error: 'Rider ' + cusId + ' not found in Cab ' + cabId };

    sh.getRange(rowIdx, rjCol + 1).setValue(JSON.stringify(riders));
    return { ok: true, cabId: cabId, cusId: cusId, status: p.status || '' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 3. takeOutRider: Removes a rider from a Cab and returns them to pooling (no Refunds workflow).
 */
function takeOutRider_(p) {
  var cabId = String(p.cabId || '').trim();
  var cusId = String(p.cusId || p.ref || '').trim();
  if (!cabId || !cusId) return { ok: false, error: 'CabID and CusID/Ref are required.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Cabs');
    if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'No cabs found.' };
    var head = headers_(sh);
    var cidCol = findColIdx_(head, 'CabID'), rjCol = findColIdx_(head, 'RidersJSON');

    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
    var rowIdx = -1;
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][cidCol]) === cabId) { rowIdx = i + 2; break; }
    }
    if (rowIdx < 0) return { ok: false, error: 'Cab ' + cabId + ' not found.' };

    var riders = [];
    try { riders = JSON.parse(vals[rowIdx - 2][rjCol]); } catch (e) { riders = []; }

    var targetRider = null;
    riders.forEach(function (r) {
      if (r.cus === cusId) targetRider = r;
    });

    if (!targetRider) return { ok: false, error: 'Rider ' + cusId + ' not in Cab ' + cabId };

    // Unassign seat
    targetRider.cus = '';
    targetRider.name = '';
    targetRider.st = 'vacant';
    targetRider.utr = '';
    targetRider.timerStart = '';

    sh.getRange(rowIdx, rjCol + 1).setValue(JSON.stringify(riders));

    // Reset rider status in Leads
    var lead = ss.getSheetByName('Leads');
    if (lead && lead.getLastRow() >= 2) {
      var lh = headers_(lead), lrefCol = findColIdx_(lh, 'Ref');
      if (lrefCol >= 0) {
        var refs = lead.getRange(2, lrefCol + 1, lead.getLastRow() - 1, 1).getValues();
        for (var j = 0; j < refs.length; j++) {
          if (String(refs[j][0]) === cusId) {
            var r = j + 2;
            var stCol = findColIdx_(lh, 'Status');
            if (stCol >= 0) lead.getRange(r, stCol + 1).setValue('filling');
            var seatCol = findColIdx_(lh, 'Seat');
            if (seatCol >= 0) lead.getRange(r, seatCol + 1).setValue('');
            var updCol = findColIdx_(lh, 'Updated');
            if (updCol >= 0) lead.getRange(r, updCol + 1).setValue(now_());
            break;
          }
        }
      }
    }

    return {
      ok: true,
      cabId: cabId,
      cusId: cusId
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 4. dismissCab: Dismisses an entire cab idempotently, returning riders to filling and reopening the pool.
 */
function dismissCab_(p) {
  var cabId = String(p.cabId || '').trim();
  if (!cabId) return { ok: false, error: 'CabID is required.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Cabs');
    if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'No cabs found.' };
    var head = headers_(sh);
    var cidCol = findColIdx_(head, 'CabID'), rjCol = findColIdx_(head, 'RidersJSON'),
        stCol = findColIdx_(head, 'Status'), pidCol = findColIdx_(head, 'PoolID');

    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
    var rowIdx = -1;
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][cidCol]) === cabId) { rowIdx = i + 2; break; }
    }
    if (rowIdx < 0) return { ok: false, error: 'Cab ' + cabId + ' not found.' };

    var alreadyDismissed = stCol >= 0 && String(vals[rowIdx - 2][stCol] || '').toLowerCase() === 'dismissed';
    var riders = [];
    try { riders = JSON.parse(vals[rowIdx - 2][rjCol]); } catch (e) { riders = []; }
    var poolId = (pidCol >= 0 ? vals[rowIdx - 2][pidCol] : '') || '';

    var ridersReset = 0;
    var lead = ss.getSheetByName('Leads');
    var lh = lead ? headers_(lead) : [];
    var lrefCol = findColIdx_(lh, 'Ref');

    if (!alreadyDismissed) {
      riders.forEach(function (r) {
        if (!r.cus) return;
        // Return rider to filling in Leads
        if (lead && lrefCol >= 0) {
          var refs = lead.getRange(2, lrefCol + 1, lead.getLastRow() - 1, 1).getValues();
          for (var j = 0; j < refs.length; j++) {
            if (String(refs[j][0]) === r.cus) {
              var rowNum = j + 2;
              var lstCol = findColIdx_(lh, 'Status');
              if (lstCol >= 0) lead.getRange(rowNum, lstCol + 1).setValue('filling');
              var seatCol = findColIdx_(lh, 'Seat');
              if (seatCol >= 0) lead.getRange(rowNum, seatCol + 1).setValue('');
              var updCol = findColIdx_(lh, 'Updated');
              if (updCol >= 0) lead.getRange(rowNum, updCol + 1).setValue(now_());
              ridersReset++;
              break;
            }
          }
        }
      });

      if (stCol >= 0) sh.getRange(rowIdx, stCol + 1).setValue('dismissed');

      // Reset pool state if pool exists
      if (poolId) {
        var poolSh = ss.getSheetByName('Pools');
        if (poolSh && poolSh.getLastRow() >= 2) {
          var ph = headers_(poolSh), pIdCol = findColIdx_(ph, 'Pool ID'), pStCol = findColIdx_(ph, 'Status');
          if (pIdCol >= 0 && pStCol >= 0) {
            var pids = poolSh.getRange(2, pIdCol + 1, poolSh.getLastRow() - 1, 1).getValues();
            for (var k = 0; k < pids.length; k++) {
              if (String(pids[k][0]) === poolId) {
                poolSh.getRange(k + 2, pStCol + 1).setValue('open');
                break;
              }
            }
          }
        }
      }
    }

    return {
      ok: true,
      cabId: cabId,
      status: 'dismissed',
      alreadyDismissed: alreadyDismissed,
      ridersReset: ridersReset
    };
  } finally {
    lock.releaseLock();
  }
}

/* ========================================================================= *
 *  FLEET REGISTER READERS (the owner's own Drivers and Vehicles tabs)
 *
 *  These tabs are NOT part of the TABS schema and are never created, seeded or
 *  modified by this script. They are read-only inputs owned by the spreadsheet
 *  owner. If a tab is absent, empty or missing a required column, the caller is
 *  told exactly what is missing and nothing is written anywhere.
 * ========================================================================= */

var FLEET_TABS_ = {
  Drivers:  { required: ['DriverName'],   optional: ['DriverPhone', 'Active'] },
  Vehicles: { required: ['VehiclePlate', 'Seats'], optional: ['Active', 'CabType'] }
};

/**
 * Reads a fleet register tab strictly.
 * Returns { ok:true, rows:[...] } or { ok:false, error:'...' }.
 * Never creates the tab and never writes to it.
 */
/**
 * A short id that is guaranteed not to already exist in the given tab/column.
 *
 * Date.now() alone is not unique: two records created inside the same millisecond
 * get the same id. That produced two Pools rows sharing one Pool ID, after which
 * handing over one pool silently handed over the other and the second pool became
 * unreachable. This checks the sheet and adds a suffix until the id is free.
 */
function uniqueId_(prefix, tabName, colName) {
  var taken = {};
  try {
    rows_(tabName).forEach(function (r) { taken[String(r[colName] || '').trim()] = true; });
  } catch (e) {}
  var base = prefix + Date.now().toString(36).toUpperCase();
  if (!taken[base]) return base;
  for (var n = 2; n < 1000; n++) {
    var cand = base + '-' + n;
    if (!taken[cand]) return cand;
  }
  return base + '-' + Math.floor(Math.random() * 1e6);
}

function readFleetTab_(name) {
  var spec = FLEET_TABS_[name];
  if (!spec) return { ok: false, error: 'Unknown fleet tab: ' + name };

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    return { ok: false, error: 'The "' + name + '" tab does not exist in this spreadsheet. ' +
      'Create it yourself with the columns ' + spec.required.concat(spec.optional).join(', ') +
      ' and fill in your own records. Nothing was saved.' };
  }
  if (sh.getLastRow() < 1) {
    return { ok: false, error: 'The "' + name + '" tab is completely empty (no header row). ' +
      'It needs the columns ' + spec.required.concat(spec.optional).join(', ') + '. Nothing was saved.' };
  }

  var head = headers_(sh);
  var missing = [];
  spec.required.forEach(function (c) { if (findColIdx_(head, c) < 0) missing.push(c); });
  if (missing.length) {
    return { ok: false, error: 'The "' + name + '" tab is missing the column(s): ' + missing.join(', ') +
      '. Add them and fill in your own records. Nothing was saved.' };
  }

  var rows = rows_(name);
  if (!rows.length) {
    return { ok: false, error: 'The "' + name + '" tab has no records yet. ' +
      'Add your own ' + name.toLowerCase() + ' before allotting a cab. Nothing was saved.' };
  }
  return { ok: true, rows: rows, head: head };
}

/**
 * Reads a fleet register for display. Never throws and never creates a tab:
 * an absent, empty or malformed tab simply yields an empty list.
 */
function readFleetTabSafe_(name) {
  try {
    var r = readFleetTab_(name);
    return r.ok ? r.rows : [];
  } catch (e) {
    return [];
  }
}

/** One short note per fleet register that cannot be used, for the admin panel to show. */
function fleetTabNotes_() {
  var notes = [];
  ['Drivers', 'Vehicles'].forEach(function (n) {
    try {
      var r = readFleetTab_(n);
      if (!r.ok) notes.push({ tab: n, problem: r.error });
    } catch (e) {
      notes.push({ tab: n, problem: 'The "' + n + '" tab could not be read: ' + (e.message || String(e)) });
    }
  });
  return notes;
}

function fleetVal_(row, head, name) {
  var i = findColIdx_(head, name);
  if (i < 0) return undefined;
  return row[head[i]];
}

function isActiveFlag_(v) {
  // Absent/blank Active column means active. Only an explicit no/false/0/inactive blocks.
  if (v === undefined || v === null || String(v).trim() === '') return true;
  return !/^(no|false|0|inactive|n)$/i.test(String(v).trim());
}

function last10_(v) {
  return String(v === undefined || v === null ? '' : v).replace(/\D/g, '').slice(-10);
}

/** Parses a date cell to a day number, or null when unreadable/blank. */
function dayNum_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  if (!s) return null;
  var t = Date.parse(s);
  if (!isNaN(t)) return Math.floor(t / 86400000);
  var m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (m) {
    var t2 = Date.parse(m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2));
    if (!isNaN(t2)) return Math.floor(t2 / 86400000);
  }
  return null;
}

/** True when two date windows overlap. An unreadable or blank bound counts as overlap. */
function datesOverlap_(aStart, aEnd, bStart, bEnd) {
  var as = dayNum_(aStart), ae = dayNum_(aEnd), bs = dayNum_(bStart), be = dayNum_(bEnd);
  if (as === null || ae === null || bs === null || be === null) return true;
  return as <= be && bs <= ae;
}

/**
 * 5. saveAllotment: attaches one of the owner's own drivers and one of the owner's own
 *    vehicles to a handed-over cab, writing to ScheduledCabs and flipping Cabs to allotted.
 *
 *    Everything is validated BEFORE anything is written. On any failure nothing is
 *    written, the cab keeps its current status and the pool is left exactly as it was.
 */
function saveAllotment_(p) {
  var cabId = String(p.cabId || '').trim();
  var driverName = String(p.driverName || p.driver || '').trim();
  var vehiclePlate = String(p.vehiclePlate || p.plate || '').trim();
  if (!cabId || !driverName || !vehiclePlate) {
    return { ok: false, error: 'CabID, DriverName and VehiclePlate are required.' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    /* ---- 1. The cab must exist and be at a stage that can be allotted ---- */
    var cabsSh = ss.getSheetByName('Cabs');
    if (!cabsSh) return { ok: false, error: 'There is no Cabs tab, so there is nothing to allot. Nothing was saved.' };
    var cab = rows_('Cabs').filter(function (c) { return String(c['CabID']) === cabId; })[0];
    if (!cab) return { ok: false, error: 'Cab ' + cabId + ' does not exist. Nothing was saved.' };
    var cabStatus = String(cab['Status'] || '').toLowerCase();
    if (cabStatus !== 'handed' && cabStatus !== 'allotted') {
      return { ok: false, error: 'Cab ' + cabId + ' is "' + cab['Status'] +
        '". Only a handed-over or already-allotted cab can be allotted. Nothing was saved.' };
    }

    /* ---- 2. Every seated rider must have a verified payment ---- */
    var seated = [];
    try {
      JSON.parse(String(cab['RidersJSON'] || '[]')).forEach(function (r) {
        if (r && r.cus && String(r.cus).trim() && String(r.st || '').toLowerCase() !== 'vacant') {
          seated.push(String(r.cus).trim());
        }
      });
    } catch (e) {
      return { ok: false, error: 'The rider list on cab ' + cabId + ' is unreadable. Nothing was saved.' };
    }
    if (!seated.length) {
      return { ok: false, error: 'Cab ' + cabId + ' has no riders seated on it. Nothing was saved.' };
    }
    var unpaid = seated.filter(function (ref) { return payStatus_(ref) !== 'verified'; });
    if (unpaid.length) {
      return { ok: false, error: 'These riders on cab ' + cabId +
        ' do not have a verified payment yet: ' + unpaid.join(', ') + '. Nothing was saved.' };
    }

    var seater = Number(cab['Seater']) || 0;
    var cabLeg = String(cab['Leg'] || '').toLowerCase();
    var cabTime = normTimeStr_(String(cab['Time'] || ''));

    /* ---- 3. The driver must be one of the owner's own, and active ---- */
    var drvTab = readFleetTab_('Drivers');
    if (!drvTab.ok) return { ok: false, error: drvTab.error };
    var drvHead = drvTab.head;
    var drvMatches = drvTab.rows.filter(function (r) {
      return String(fleetVal_(r, drvHead, 'DriverName') || '').trim().toLowerCase() === driverName.toLowerCase();
    });
    if (!drvMatches.length) {
      return { ok: false, error: 'Driver "' + driverName + '" is not in your Drivers tab. Nothing was saved.' };
    }
    if (drvMatches.length > 1) {
      return { ok: false, error: 'Your Drivers tab has more than one driver named "' + driverName +
        '". Make the names unique so the right person is allotted. Nothing was saved.' };
    }
    var drv = drvMatches[0];
    var drvSheetPhone = fleetVal_(drv, drvHead, 'DriverPhone');
    var givenPhone = String(p.driverPhone || p.phone || '').trim();
    if (givenPhone && last10_(givenPhone) !== last10_(drvSheetPhone)) {
      return { ok: false, error: 'The phone number given for "' + driverName +
        '" does not match the number in your Drivers tab. Nothing was saved.' };
    }
    if (!isActiveFlag_(fleetVal_(drv, drvHead, 'Active'))) {
      return { ok: false, error: 'Driver "' + driverName + '" is marked not active in your Drivers tab. Nothing was saved.' };
    }

    /* ---- 4. The vehicle must be one of the owner's own, active, and big enough ---- */
    var vehTab = readFleetTab_('Vehicles');
    if (!vehTab.ok) return { ok: false, error: vehTab.error };
    var vehHead = vehTab.head;
    var vehMatches = vehTab.rows.filter(function (r) {
      return String(fleetVal_(r, vehHead, 'VehiclePlate') || '').replace(/\s/g, '').toUpperCase() ===
             vehiclePlate.replace(/\s/g, '').toUpperCase();
    });
    if (!vehMatches.length) {
      return { ok: false, error: 'Vehicle "' + vehiclePlate + '" is not in your Vehicles tab. Nothing was saved.' };
    }
    if (vehMatches.length > 1) {
      return { ok: false, error: 'Your Vehicles tab lists the plate "' + vehiclePlate +
        '" more than once. Remove the duplicate. Nothing was saved.' };
    }
    var veh = vehMatches[0];
    if (!isActiveFlag_(fleetVal_(veh, vehHead, 'Active'))) {
      return { ok: false, error: 'Vehicle "' + vehiclePlate + '" is marked not active in your Vehicles tab. Nothing was saved.' };
    }
    var seats = Number(fleetVal_(veh, vehHead, 'Seats'));
    if (!(seats > 0)) {
      return { ok: false, error: 'Vehicle "' + vehiclePlate +
        '" has no usable Seats value in your Vehicles tab. Nothing was saved.' };
    }
    if (seater > 0 && seats < seater) {
      return { ok: false, error: 'Vehicle "' + vehiclePlate + '" seats ' + seats +
        ', but cab ' + cabId + ' is a ' + seater + ' seater. Nothing was saved.' };
    }

    /* CabType is taken from your own Vehicles tab only. It is never guessed. */
    var cabType = String(fleetVal_(veh, vehHead, 'CabType') || '').trim();

    /* ---- 5. No double-booking of the same driver or vehicle ---- */
    var startDate = String(p.startDate || p.start || '').trim();
    var endDate = String(p.endDate || p.end || '').trim();
    var allCabs = rows_('Cabs');
    var clashes = [];
    rows_('ScheduledCabs').forEach(function (s) {
      var otherCabId = String(s['CabID'] || '').trim();
      if (!otherCabId || otherCabId === cabId) return;

      var otherCab = allCabs.filter(function (c) { return String(c['CabID']) === otherCabId; })[0];
      if (otherCab && String(otherCab['Status'] || '').toLowerCase() === 'dismissed') return;

      var otherLeg = String((otherCab && otherCab['Leg']) || s['Leg'] || '').toLowerCase();
      var otherTime = normTimeStr_(String((otherCab && otherCab['Time']) || ''));
      if (otherLeg !== cabLeg || otherTime !== cabTime) return;
      if (!datesOverlap_(startDate, endDate, s['StartDate'], s['EndDate'])) return;

      var sameDriver = String(s['DriverName'] || '').trim().toLowerCase() === driverName.toLowerCase();
      var samePlate = String(s['VehiclePlate'] || '').replace(/\s/g, '').toUpperCase() ===
                      vehiclePlate.replace(/\s/g, '').toUpperCase();
      if (sameDriver) clashes.push('driver "' + driverName + '" is already on cab ' + otherCabId);
      if (samePlate) clashes.push('vehicle "' + vehiclePlate + '" is already on cab ' + otherCabId);
    });
    if (clashes.length) {
      return { ok: false, error: 'Clash at ' + (cabLeg || 'this leg') + ' ' + (cab['Time'] || '') + ': ' +
        clashes.join('; ') + ' over overlapping dates. Nothing was saved.' };
    }

    /* ---- 6. Everything checked out. Now write. ---- */
    var sh = ss.getSheetByName('ScheduledCabs') || ensureSheet_(ss, 'ScheduledCabs');
    var head = headers_(sh);
    var cidCol = findColIdx_(head, 'CabID');

    var rowIdx = -1;
    if (sh.getLastRow() >= 2 && cidCol >= 0) {
      var ids = sh.getRange(2, cidCol + 1, sh.getLastRow() - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) {
        if (String(ids[i][0]) === cabId) { rowIdx = i + 2; break; }
      }
    }

    var o = {
      'CabID': cabId,
      'PoolID': cab['PoolID'] || '',
      'Leg': cab['Leg'] || '',
      'Route': cab['Route'] || '',
      'DriverName': String(fleetVal_(drv, drvHead, 'DriverName') || '').trim(),
      'DriverPhone': drvSheetPhone === undefined ? '' : String(drvSheetPhone),
      'VehiclePlate': String(fleetVal_(veh, vehHead, 'VehiclePlate') || '').trim(),
      'CabType': cabType,
      'OTPMorning': p.otpMorning || p.otpMorn || '',
      'OTPEvening': p.otpEvening || p.otpEve || '',
      'StartDate': startDate,
      'EndDate': endDate,
      'CreatedAt': now_()
    };

    var row = head.map(function (h) {
      for (var k in o) {
        if (normCol_(k) === normCol_(h)) return o[k];
      }
      return '';
    });

    if (rowIdx > 0) {
      sh.getRange(rowIdx, 1, 1, head.length).setValues([row]);
    } else {
      sh.appendRow(row);
    }

    var ch = headers_(cabsSh), ccidCol = findColIdx_(ch, 'CabID'),
        cstCol = findColIdx_(ch, 'Status'), calCol = findColIdx_(ch, 'AllottedDate');
    if (cabsSh.getLastRow() >= 2 && ccidCol >= 0) {
      var cids = cabsSh.getRange(2, ccidCol + 1, cabsSh.getLastRow() - 1, 1).getValues();
      for (var j = 0; j < cids.length; j++) {
        if (String(cids[j][0]) === cabId) {
          var cRow = j + 2;
          if (cstCol >= 0) cabsSh.getRange(cRow, cstCol + 1).setValue('allotted');
          if (calCol >= 0) cabsSh.getRange(cRow, calCol + 1).setValue(startDate || now_());
          break;
        }
      }
    }

    return {
      ok: true,
      cabId: cabId,
      status: 'allotted',
      driverName: o.DriverName,
      vehiclePlate: o.VehiclePlate,
      cabType: cabType,
      seats: seats,
      riders: seated.length
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 6. savePools: Persists current active pool groupings.
 *    Identifies stale/removed pools and marks them as 'closed' to maintain audit history.
 */
function savePools_(p) {
  var raw = p ? p.pools : undefined;
  var pools = null;
  var isValidArray = false;

  if (Array.isArray(raw)) {
    pools = raw;
    isValidArray = true;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        pools = parsed;
        isValidArray = true;
      }
    } catch (e) {
      return { ok: false, error: 'Malformed JSON in pools payload.' };
    }
  }

  // Reject missing, null, undefined, object, or non-array inputs safely
  if (!isValidArray || pools === null) {
    return { ok: false, error: 'Invalid or missing pools array in request.' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Pools') || ensureSheet_(ss, 'Pools');
    var head = headers_(sh);
    var pidCol = findColIdx_(head, 'Pool ID'), pstCol = findColIdx_(head, 'Status');

    var submittedPoolIds = pools.map(function (po) {
      return po.id || po['Pool ID'] || '';
    }).filter(Boolean);

    var closedCount = 0;
    // 1. Mark existing pools that are no longer in active submission as 'closed' (preserve history)
    if (sh.getLastRow() >= 2 && pidCol >= 0 && pstCol >= 0) {
      var existingVals = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
      for (var e = 0; e < existingVals.length; e++) {
        var exPid = String(existingVals[e][pidCol]);
        var exStatus = String(existingVals[e][pstCol] || '').toLowerCase();
        if (exPid && submittedPoolIds.indexOf(exPid) < 0 && (exStatus === 'open' || exStatus === 'active')) {
          sh.getRange(e + 2, pstCol + 1).setValue('closed');
          closedCount++;
        }
      }
    }

    // Explicit empty list submission []: marks all active pools closed, preserves all rows, returns success
    if (pools.length === 0) {
      return { ok: true, count: 0, closed: closedCount };
    }

    // 2. Upsert submitted active pools
    pools.forEach(function (poolObj) {
      var poolId = poolObj.id || poolObj['Pool ID'] || '';
      if (!poolId) return;

      var o = {
        'Pool ID': poolId,
        'Route': poolObj.route || (poolObj.area + ' → ' + poolObj.dest) || '',
        'Login time': poolObj.at || poolObj['Login time'] || '',
        'Seater': poolObj.seater || 4,
        'Riders': typeof poolObj.riders === 'object' ? JSON.stringify(poolObj.riders) : String(poolObj.riders || ''),
        'Status': poolObj.state || poolObj['Status'] || 'open',
        'Created': poolObj.created || now_()
      };

      var rowIdx = -1;
      if (sh.getLastRow() >= 2 && pidCol >= 0) {
        var pids = sh.getRange(2, pidCol + 1, sh.getLastRow() - 1, 1).getValues();
        for (var i = 0; i < pids.length; i++) {
          if (String(pids[i][0]) === poolId) { rowIdx = i + 2; break; }
        }
      }

      var rowVals = head.map(function (h) {
        for (var k in o) {
          if (normCol_(k) === normCol_(h)) return o[k];
        }
        return '';
      });

      if (rowIdx > 0) {
        sh.getRange(rowIdx, 1, 1, head.length).setValues([rowVals]);
      } else {
        sh.appendRow(rowVals);
      }
    });

    return { ok: true, count: pools.length };
  } finally {
    lock.releaseLock();
  }
}

/* ========================================================================= *
 *  CORRIDOR, DESTINATION & WORKING-DAY VALIDATION ENGINE
 * ========================================================================= */

// Canonical CommutePro pickup service hubs (Do not add/remove/invent areas)
var SERVICE_PICKUP_HUBS = ['uppal', 'ghatkesar', 'pocharam', 'boduppal', 'peerzadiguda', 'medipally'];

function normTimeStr_(t) {
  if (!t) return '';
  var s = String(t).trim().toLowerCase().replace(/[\s:]/g, '');
  if (s.charAt(0) === '0' && s.length > 4) s = s.substring(1);
  return s;
}

/**
 * Resolves pickup location strictly against the 6 canonical service hubs using word boundaries.
 * Rejects ambiguous input matching multiple hubs.
 */
function findPickupHub_(locStr) {
  if (!locStr) return '';
  var s = String(locStr).toLowerCase();
  var matched = [];
  for (var i = 0; i < SERVICE_PICKUP_HUBS.length; i++) {
    var hub = SERVICE_PICKUP_HUBS[i];
    var re = new RegExp('(?:^|[^a-z0-9])' + hub + '(?:$|[^a-z0-9])', 'i');
    if (re.test(s)) matched.push(hub);
  }
  // Require exactly one unambiguous hub match
  if (matched.length === 1) return matched[0];
  return '';
}

/**
 * Resolves destination location strictly against supported office corridors.
 * Supported IT corridors: Hitech City, Madhapur, Gachibowli, Financial District, Kondapur.
 * Non-corridor destinations (e.g. Jubilee Hills, Banjara Hills, Secunderabad) are intentionally
 * unsupported and strictly rejected without guessing or inventing new zones.
 * Reject ambiguous (multiple zones matched) or unsupported destinations (0 matched).
 */
function findOfficeHub_(locStr) {
  if (!locStr) return '';
  var s = String(locStr).toLowerCase();

  var zonePatterns = [
    { zone: 'hitech', re: /(?:^|[^a-z0-9])(?:hitech|hi-tech|cyber\s*towers|hitex|shilparamam|hitec)(?:$|[^a-z0-9])/i },
    { zone: 'madhapur', re: /(?:^|[^a-z0-9])(?:madhapur|mindspace|raheja|inorbit)(?:$|[^a-z0-9])/i },
    { zone: 'gachibowli', re: /(?:^|[^a-z0-9])(?:gachibowli|waverock|wipro(?:\s*circle)?|dlf)(?:$|[^a-z0-9])/i },
    { zone: 'financial district', re: /(?:^|[^a-z0-9])(?:financial\s*district|financialdistrict|isb|q\s*city|nanakramguda)(?:$|[^a-z0-9])/i },
    { zone: 'kondapur', re: /(?:^|[^a-z0-9])kondapur(?:$|[^a-z0-9])/i }
  ];

  var matchedZones = [];
  for (var i = 0; i < zonePatterns.length; i++) {
    if (zonePatterns[i].re.test(s)) {
      matchedZones.push(zonePatterns[i].zone);
    }
  }

  // Reject ambiguous destinations (multiple zones matched) or unsupported destinations (0 matched)
  if (matchedZones.length === 1) {
    return matchedZones[0];
  }
  return '';
}

/**
 * Parses working days strings into a canonical day set (e.g. { mon: true, tue: true, ... }).
 * Supports ranges like 'Monday to Friday', 'Mon - Fri', and comma lists.
 */
function parseDaysToSet_(daysStr) {
  if (!daysStr) return null;
  var s = String(daysStr).toLowerCase().trim();
  if (!s) return null;

  var daysMap = {
    'mon': 'mon', 'monday': 'mon',
    'tue': 'tue', 'tues': 'tue', 'tuesday': 'tue',
    'wed': 'wed', 'wednesday': 'wed',
    'thu': 'thu', 'thur': 'thu', 'thurs': 'thu', 'thursday': 'thu',
    'fri': 'fri', 'friday': 'fri',
    'sat': 'sat', 'saturday': 'sat',
    'sun': 'sun', 'sunday': 'sun'
  };

  var dayOrder = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

  // Range pattern e.g. "Monday to Friday", "Mon - Fri", "Monday - Saturday"
  var rangeMatch = s.match(/([a-z]+)\s*(?:to|-)\s*([a-z]+)/);
  if (rangeMatch && daysMap[rangeMatch[1]] && daysMap[rangeMatch[2]]) {
    var startIdx = dayOrder.indexOf(daysMap[rangeMatch[1]]);
    var endIdx = dayOrder.indexOf(daysMap[rangeMatch[2]]);
    if (startIdx >= 0 && endIdx >= 0 && startIdx <= endIdx) {
      var rangeSet = {};
      for (var i = startIdx; i <= endIdx; i++) {
        rangeSet[dayOrder[i]] = true;
      }
      return rangeSet;
    }
  }

  // Comma, space, or slash separated individual days
  var tokens = s.split(/[\s,+/&]+/);
  var listSet = {};
  var count = 0;
  for (var j = 0; j < tokens.length; j++) {
    var t = tokens[j].trim();
    if (daysMap[t]) {
      listSet[daysMap[t]] = true;
      count++;
    }
  }
  return count > 0 ? listSet : null;
}

/**
 * Compares two day sets for exact equivalence.
 */
function areDaySetsEqual_(setA, setB) {
  if (!setA || !setB) return false;
  var keysA = Object.keys(setA).sort();
  var keysB = Object.keys(setB).sort();
  if (keysA.length !== keysB.length) return false;
  for (var i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return false;
  }
  return true;
}

/**
 * Validates candidate compatibility against the target cab.
 * ALL criteria must match strictly:
 *   1. Pickup location (strict hub match, word boundaries, no partial cross-matching)
 *   2. Drop-off location (strict office zone match, rejects ambiguous/unsupported)
 *   3. Travel direction (morning/login vs evening/logout)
 *   4. Scheduled time (exact normalized match, no invented tolerance)
 *   5. Working days (exact matching of canonical day sets)
 *   6. Seater capacity (exact match)
 *   7. Passenger status (filling or confirmed only, no existing seat)
 *   8. Pending UTR & Payment protection (no submitted UTR, no pending/rejected/verified payment in Payments sheet)
 *   9. Not reserved in-execution or already assigned in active cab/pool
 */
function isCandidateCompatible_(cand, cabInfo, origDays, reservedPassengerRefs, paymentsByRef) {
  if (!cand) return false;
  var cRef = String(cand['Ref'] || '');
  if (!cRef) return false;

  // 1. In-execution reservation check
  if (reservedPassengerRefs[cRef]) return false;

  // 2. Status & seat validation: must be 'filling' or 'confirmed' and without an existing seat
  var candStatus = String(cand['Status'] || '').toLowerCase();
  var invalidStatuses = ['waitlist', 'declined', 'verified', 'paid', 'seat chosen', 'submitted', 'pending', 'payment not matched', 'nomatch', 'rejected'];
  if (invalidStatuses.indexOf(candStatus) >= 0) return false;
  if (candStatus !== 'filling' && candStatus !== 'confirmed') return false;
  if (cand['Seat'] && String(cand['Seat']).trim() !== '') return false;

  // 3. Pending payment & UTR protection:
  // A passenger who has submitted a UTR or has pending/rejected/verified payment must NOT be selected as replacement
  if (cand['UTR'] && String(cand['UTR']).trim() !== '') return false;

  if (paymentsByRef && paymentsByRef[cRef]) {
    var candPayments = paymentsByRef[cRef];
    if (candPayments.length > 0) return false;
  }

  // 4. Travel Direction and Location resolution
  var cabLeg = String(cabInfo.cabLeg || 'login').toLowerCase();
  var candDep = '';
  var candArr = '';
  var candTime = '';

  if (cabLeg === 'login') {
    // Morning: Home -> Office
    candDep = String(cand['Home'] || '').trim();
    candArr = String(cand['Office'] || '').trim();
    candTime = String(cand['Login time'] || '').trim();
  } else {
    // Evening: Office -> Home
    candDep = String(cand['Office'] || '').trim();
    candArr = String(cand['Home'] || '').trim();
    candTime = String(cand['Logout time'] || '').trim();
  }

  if (candDep.length < 3 || candArr.length < 3) return false;

  // Parse cab route into origin and destination
  var cabRoute = String(cabInfo.route || '');
  var routeParts = cabRoute.split(/→|->/);
  var cabOrigin = routeParts.length >= 1 ? routeParts[0].trim() : '';
  var cabDest = routeParts.length >= 2 ? routeParts[1].trim() : (cabInfo.cabVenue || '');

  var candPickupHub = cabLeg === 'login' ? findPickupHub_(candDep) : findPickupHub_(candArr);
  var candDropHub = cabLeg === 'login' ? findOfficeHub_(candArr) : findOfficeHub_(candDep);

  var cabPickupHub = cabLeg === 'login' ? findPickupHub_(cabOrigin) : findPickupHub_(cabDest);
  var cabDropHub = cabLeg === 'login' ? (findOfficeHub_(cabDest) || findOfficeHub_(cabInfo.cabVenue)) : (findOfficeHub_(cabOrigin) || findOfficeHub_(cabInfo.cabVenue));

  if (!candPickupHub || !cabPickupHub || candPickupHub !== cabPickupHub) return false;
  if (!candDropHub || !cabDropHub || candDropHub !== cabDropHub) return false;

  // 5. Time compatibility: exact normalized match (no invented tolerance)
  var normCandTime = normTimeStr_(candTime);
  var normCabTime = normTimeStr_(cabInfo.cabTime);
  if (!normCandTime || !normCabTime || normCandTime !== normCabTime) return false;

  // 6. Working days compatibility: exact matching of canonical day sets
  var candDaysStr = String(cand['Days'] || '').trim();
  if (origDays) {
    var origSet = parseDaysToSet_(origDays);
    var candSet = parseDaysToSet_(candDaysStr);
    if (!origSet || !candSet) return false;
    if (!areDaySetsEqual_(origSet, candSet)) return false;
  }

  // 7. Seater capacity match
  var candSeater = Number(cand['Seater']) || 4;
  var cabSeater = Number(cabInfo.seater) || 4;
  if (candSeater !== cabSeater) return false;

  return true;
}

/* ========================================================================= *
 *  AUTOMATIC 24-HOUR PAYMENT TIMER EXPIRY ENGINE
 * ========================================================================= */

/**
 * Public trigger handler entrypoint.
 */
function checkExpiredTimers() {
  return checkExpiredTimers_();
}

/**
 * Sweeps all active cabs for unpaid riders whose 24-hour timer has expired.
 * Option A & Safety Rules:
 *   - Riders with st === 'nomatch' (rejected UTR) are IMMUNE to 24-hour expiration.
 *   - Verified riders and pending UTR riders are IMMUNE to expiration.
 *   - Only unpaid riders (st === 'none' and no UTR) with elapsed timer >= 24h are expired.
 *   - Excluded from replacement: pending UTR, unverified/rejected payment, waitlisted, seated, declined.
 *   - Strict matching on hubs, direction, exact time, exact day sets, and seater.
 *   - In-execution reservation prevents double-booking.
 *   - Safe vacant fallback if no eligible candidate found.
 */
function checkExpiredTimers_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var cabsSh = ss.getSheetByName('Cabs');
    if (!cabsSh || cabsSh.getLastRow() < 2) return { ok: true, expired: [], replaced: [] };

    var head = headers_(cabsSh);
    var cidCol = findColIdx_(head, 'CabID'), rjCol = findColIdx_(head, 'RidersJSON'),
        stCol = findColIdx_(head, 'Status'), rtCol = findColIdx_(head, 'Route'),
        tmCol = findColIdx_(head, 'Time'), seatCol = findColIdx_(head, 'Seater'),
        legCol = findColIdx_(head, 'Leg'), venCol = findColIdx_(head, 'Venue');

    var cabsVals = cabsSh.getRange(2, 1, cabsSh.getLastRow() - 1, head.length).getValues();
    var leads = rows_('Leads');
    var leadSh = ss.getSheetByName('Leads');
    var lh = leadSh ? headers_(leadSh) : [];
    var lrefCol = findColIdx_(lh, 'Ref');

    // Index all payment records by Ref for candidate verification checks
    var payments = rows_('Payments');
    var paymentsByRef = {};
    payments.forEach(function (pRec) {
      var pRef = String(pRec['Ref'] || '').trim();
      if (pRef) {
        if (!paymentsByRef[pRef]) paymentsByRef[pRef] = [];
        paymentsByRef[pRef].push(pRec);
      }
    });

    var nowTime = Date.now();
    var expiryLimitMs = 24 * 3600 * 1000;
    var expiredList = [];
    var replacedList = [];

    // In-execution reservation set to prevent assigning the same passenger multiple times
    var reservedPassengerRefs = {};

    // Collect all passengers already assigned to any active cab
    for (var a = 0; a < cabsVals.length; a++) {
      var aStatus = String(cabsVals[a][stCol] || '').toLowerCase();
      if (aStatus === 'dismissed') continue;
      try {
        var aRiders = JSON.parse(cabsVals[a][rjCol]);
        aRiders.forEach(function (ar) {
          if (ar.cus) reservedPassengerRefs[ar.cus] = true;
        });
      } catch (e) {}
    }

    // Also collect all passengers in active pools
    var poolSh = ss.getSheetByName('Pools');
    if (poolSh && poolSh.getLastRow() >= 2) {
      var pHead = headers_(poolSh);
      var pRidersCol = findColIdx_(pHead, 'Riders');
      var pStCol = findColIdx_(pHead, 'Status');
      if (pRidersCol >= 0) {
        var pVals = poolSh.getRange(2, 1, poolSh.getLastRow() - 1, pHead.length).getValues();
        for (var b = 0; b < pVals.length; b++) {
          var pStatus = String(pVals[b][pStCol] || '').toLowerCase();
          if (pStatus === 'closed' || pStatus === 'inactive' || pStatus === 'dismissed') continue;
          try {
            var prData = JSON.parse(pVals[b][pRidersCol]);
            if (Array.isArray(prData)) {
              prData.forEach(function (pr) {
                var cId = typeof pr === 'object' ? pr.cus : pr;
                if (cId) reservedPassengerRefs[cId] = true;
              });
            }
          } catch (e) {}
        }
      }
    }

    for (var i = 0; i < cabsVals.length; i++) {
      var cabStatus = String(cabsVals[i][stCol] || '').toLowerCase();
      if (cabStatus === 'dismissed') continue;

      var cabId = String(cabsVals[i][cidCol]);
      var route = String(cabsVals[i][rtCol] || '');
      var cabTime = String(cabsVals[i][tmCol] || '');
      var seater = Number(cabsVals[i][seatCol]) || 4;
      var cabLeg = String(cabsVals[i][legCol] || 'login').toLowerCase();
      var cabVenue = String(cabsVals[i][venCol] || '').toLowerCase();

      var riders = [];
      try { riders = JSON.parse(cabsVals[i][rjCol]); } catch (e) { riders = []; }
      var cabModified = false;

      riders.forEach(function (r) {
        // Option A: nomatch riders are IMMUNE to 24h timer expiration
        if (r.st === 'nomatch') return;

        // Defensive check 1: A passenger with UTR in cab record must NEVER be expired
        if (r.utr && String(r.utr).trim() !== '') {
          r.timerStart = '';
          if (r.st === 'none') r.st = 'pending';
          cabModified = true;
          return;
        }

        // Defensive check 2: Check if passenger submitted a UTR in Leads
        var matchingLead = null;
        for (var el0 = 0; el0 < leads.length; el0++) {
          if (String(leads[el0]['Ref'] || '') === r.cus) {
            matchingLead = leads[el0];
            break;
          }
        }
        if (matchingLead && matchingLead['UTR'] && String(matchingLead['UTR']).trim() !== '') {
          r.utr = String(matchingLead['UTR']).trim();
          r.timerStart = '';
          if (r.st === 'none') r.st = 'pending';
          cabModified = true;
          return;
        }

        // Defensive check 3: Check if passenger has any payment record in Payments
        if (paymentsByRef[r.cus] && paymentsByRef[r.cus].length > 0) {
          var pRec = paymentsByRef[r.cus][0];
          var vRaw = String(pRec['Verified'] || '').trim().toLowerCase();
          r.timerStart = '';
          if (vRaw === 'rejected' || vRaw === 'nomatch') {
            r.st = 'nomatch';
          } else if (vRaw !== '' && vRaw !== 'pending' && vRaw !== 'unverified') {
            r.st = 'verified';
          } else {
            r.st = 'pending';
          }
          if (pRec['UTR'] && !r.utr) r.utr = String(pRec['UTR']).trim();
          cabModified = true;
          return;
        }

        // Only unpaid riders with no UTR are eligible for expiry
        if (r.st === 'none' && r.timerStart && r.cus) {
          var startMs = Date.parse(r.timerStart);
          if (!isNaN(startMs) && (nowTime - startMs) >= expiryLimitMs) {
            var expiredCus = r.cus;
            expiredList.push({ cabId: cabId, cus: expiredCus, seat: r.seat });

            // Remove expired rider from reservation set
            delete reservedPassengerRefs[expiredCus];

            // Reset expired rider in Leads
            if (leadSh && lrefCol >= 0) {
              var lrefs = leadSh.getRange(2, lrefCol + 1, leadSh.getLastRow() - 1, 1).getValues();
              for (var j = 0; j < lrefs.length; j++) {
                if (String(lrefs[j][0]) === expiredCus) {
                  var rNum = j + 2;
                  var lstCol = findColIdx_(lh, 'Status');
                  if (lstCol >= 0) leadSh.getRange(rNum, lstCol + 1).setValue('filling');
                  var lseatCol = findColIdx_(lh, 'Seat');
                  if (lseatCol >= 0) leadSh.getRange(rNum, lseatCol + 1).setValue('');
                  var lupdCol = findColIdx_(lh, 'Updated');
                  if (lupdCol >= 0) leadSh.getRange(rNum, lupdCol + 1).setValue(now_());
                  break;
                }
              }
            }

            // Fetch expired lead details to cross-verify days and preferences
            var expLead = null;
            for (var el = 0; el < leads.length; el++) {
              if (String(leads[el]['Ref'] || '') === expiredCus) {
                expLead = leads[el];
                break;
              }
            }
            var origDays = expLead ? String(expLead['Days'] || '').trim() : '';

            // Find an eligible compatible replacement from Leads
            var replacement = null;
            var cabInfo = {
              route: route,
              cabTime: cabTime,
              seater: seater,
              cabLeg: cabLeg,
              cabVenue: cabVenue
            };

            for (var m = 0; m < leads.length; m++) {
              var cand = leads[m];
              if (!cand || String(cand['Ref'] || '') === expiredCus) continue;

              if (isCandidateCompatible_(cand, cabInfo, origDays, reservedPassengerRefs, paymentsByRef)) {
                replacement = cand;
                break;
              }
            }

            if (replacement) {
              // Reserve candidate immediately to prevent duplicate assignment in this run
              reservedPassengerRefs[replacement['Ref']] = true;

              r.cus = replacement['Ref'];
              r.name = replacement['Name'] || '';
              r.st = 'none';
              r.utr = '';
              r.timerStart = nowIso_(); // Restart 24h timer for the replacement

              replacedList.push({ cabId: cabId, oldCus: expiredCus, newCus: replacement['Ref'], seat: r.seat });

              // Mark replacement's seat in Leads
              if (leadSh && lrefCol >= 0) {
                var lrefs2 = leadSh.getRange(2, lrefCol + 1, leadSh.getLastRow() - 1, 1).getValues();
                for (var j2 = 0; j2 < lrefs2.length; j2++) {
                  if (String(lrefs2[j2][0]) === replacement['Ref']) {
                    var rNum2 = j2 + 2;
                    var lstCol2 = findColIdx_(lh, 'Status');
                    if (lstCol2 >= 0) leadSh.getRange(rNum2, lstCol2 + 1).setValue('seat chosen');
                    var lseatCol2 = findColIdx_(lh, 'Seat');
                    if (lseatCol2 >= 0) leadSh.getRange(rNum2, lseatCol2 + 1).setValue(r.seat);
                    var lupdCol2 = findColIdx_(lh, 'Updated');
                    if (lupdCol2 >= 0) leadSh.getRange(rNum2, lupdCol2 + 1).setValue(now_());
                    break;
                  }
                }
              }
            } else {
              // Leave seat vacant safely
              r.cus = '';
              r.name = '';
              r.st = 'vacant';
              r.utr = '';
              r.timerStart = '';
            }

            cabModified = true;
          }
        }
      });

      if (cabModified) {
        cabsSh.getRange(i + 2, rjCol + 1).setValue(JSON.stringify(riders));
      }
    }

    return { ok: true, expired: expiredList, replaced: replacedList };
  } finally {
    lock.releaseLock();
  }
}
