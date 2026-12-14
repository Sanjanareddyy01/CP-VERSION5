/**
 * ============================================================================
 *  TestSeed.gs  —  TEST PROJECT ONLY.  DO NOT PASTE THIS FILE INTO PRODUCTION.
 * ============================================================================
 *
 *  Fills a TEST spreadsheet with clearly-labelled records so the whole workflow
 *  can be exercised end to end before any genuine customer data exists.
 *
 *  TWO INDEPENDENT SAFETY INTERLOCKS. Both must pass or nothing is written:
 *
 *    1. The Script Property CP_ENV must be exactly "test".
 *       Production has no CP_ENV, so even if this file is pasted there by
 *       mistake, every function in it refuses immediately.
 *
 *    2. The spreadsheet must contain no non-TEST rider. If a single Leads row
 *       has a Ref that does not begin with "TEST-", these functions refuse.
 *       This catches the case where CP_ENV was set to "test" on the wrong
 *       project.
 *
 *  Nothing here is called by doGet, doPost or any trigger. These functions run
 *  only when you pick them by name in the Apps Script editor and press Run.
 *
 *  Every record below is fictional. Phone numbers start with 5, so they are ten
 *  digits long but are NOT valid Indian mobile numbers (those start 6-9): a
 *  mis-clicked WhatsApp link cannot reach a real person. Leading zeros are avoided
 *  on purpose, because Google Sheets strips them and the stored number would then
 *  no longer match what the rider panel sends. Replace one with your own number
 *  only on the rider you actually want to message.
 */

var TEST_PREFIX = 'TEST-';

/* ---------------------------------------------------------------- interlocks */

function assertTestEnv_() {
  var env = String(PropertiesService.getScriptProperties().getProperty('CP_ENV') || '').trim().toLowerCase();
  if (env !== 'test') {
    throw new Error(
      'REFUSED: this is not a test project. seedTest() and clearTest() only run when the ' +
      'Script Property CP_ENV is exactly "test". Set it under Project Settings in your TEST ' +
      'spreadsheet only. Nothing was changed.');
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Leads');
  if (sh && sh.getLastRow() > 1) {
    var head = headers_(sh);
    var refCol = findColIdx_(head, 'Ref');
    if (refCol >= 0) {
      var refs = sh.getRange(2, refCol + 1, sh.getLastRow() - 1, 1).getValues();
      for (var i = 0; i < refs.length; i++) {
        var r = String(refs[i][0] || '').trim();
        if (r && r.indexOf(TEST_PREFIX) !== 0) {
          throw new Error(
            'REFUSED: this spreadsheet contains a rider that is not test data (Ref "' + r + '"). ' +
            'That means it is probably your real sheet. Nothing was changed.');
        }
      }
    }
  }
  return true;
}

/** Reports what the interlocks see, without writing anything. Safe to run anywhere. */
function testEnvCheck() {
  var env = String(PropertiesService.getScriptProperties().getProperty('CP_ENV') || '').trim();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var out = {
    spreadsheetName: ss.getName(),
    spreadsheetId: ss.getId(),
    CP_ENV: env || '(not set)',
    seedingAllowed: false,
    reason: ''
  };
  try {
    assertTestEnv_();
    out.seedingAllowed = true;
    out.reason = 'Both interlocks pass. seedTest() will run here.';
  } catch (e) {
    out.reason = e.message;
  }
  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

/* ------------------------------------------------------------------ helpers */

/** Creates a tab with explicit headers if it is missing. Test sheet only. */
function testEnsureTab_(name, head) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
    return sh;
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/** Deletes rows whose given column starts with TEST-. */
function testDeleteByPrefix_(tabName, colName) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return 0;
  var head = headers_(sh);
  var c = findColIdx_(head, colName);
  if (c < 0) return 0;
  var vals = sh.getRange(2, c + 1, sh.getLastRow() - 1, 1).getValues();
  var killed = 0;
  for (var i = vals.length - 1; i >= 0; i--) {
    if (String(vals[i][0] || '').trim().indexOf(TEST_PREFIX) === 0) {
      sh.deleteRow(i + 2);
      killed++;
    }
  }
  return killed;
}

/** Deletes rows that mention any TEST- reference anywhere in the row. */
function testDeleteByMention_(tabName) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return 0;
  var rng = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
  var killed = 0;
  for (var i = rng.length - 1; i >= 0; i--) {
    var joined = rng[i].join(' \u0001 ');
    if (joined.indexOf(TEST_PREFIX) >= 0 || joined.indexOf('[TEST]') >= 0) {
      sh.deleteRow(i + 2);
      killed++;
    }
  }
  return killed;
}

function testAppend_(tabName, obj) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh) throw new Error('Tab "' + tabName + '" does not exist. Run setup() in this test project first.');
  var head = headers_(sh);
  sh.appendRow(head.map(function (h) {
    for (var k in obj) if (normCol_(k) === normCol_(h)) return obj[k];
    return '';
  }));
}

/* --------------------------------------------------------------- the dataset */

var TEST_DROP_ZONE = 'Hitech City';
var TEST_DROP_PIN = '17.4435, 78.3772';
var TEST_PICKUP_A = 'Uppal X Roads';
var TEST_PICKUP_B = 'AS Rao Nagar';

/**
 * Wipes previous TEST records, then seeds the inputs for a full workflow run.
 *
 * Deliberately does NOT create pools, cabs, scheduled cabs or ride events.
 * Those must be produced by the real workflow, or the test proves nothing.
 */
function seedTest() {
  assertTestEnv_();
  var report = { cleared: clearTest_(), seeded: {} };

  /* --- Zones: two pickup zones and one drop zone ------------------------- */
  var zones = [
    { 'Zone': TEST_PICKUP_A, 'Type': 'Pickup', 'Active': 'Yes', 'Lat': 17.4012, 'Lng': 78.5590, 'RadiusKm': 3.5 },
    { 'Zone': TEST_PICKUP_B, 'Type': 'Pickup', 'Active': 'Yes', 'Lat': 17.4902, 'Lng': 78.5589, 'RadiusKm': 3.5 },
    { 'Zone': TEST_DROP_ZONE, 'Type': 'Drop', 'Active': 'Yes', 'Lat': 17.4435, 'Lng': 78.3772, 'RadiusKm': 3.0 }
  ];
  SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Zones') && ensureColumns_(SpreadsheetApp.getActiveSpreadsheet(), 'Zones');
  var zsh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Zones');
  var existingZones = zsh ? rows_('Zones').map(function (z) { return String(z['Zone']); }) : [];
  zones.forEach(function (z) { if (existingZones.indexOf(z.Zone) < 0) testAppend_('Zones', z); });
  report.seeded.Zones = zones.length;

  /* --- Pricing for both zone pairs -------------------------------------- */
  var prices = [
    { 'Home zone': TEST_PICKUP_A, 'Office zone': TEST_DROP_ZONE, '3 seater': 1500, '4 seater': 1200, '6 seater': 1000 },
    { 'Home zone': TEST_PICKUP_B, 'Office zone': TEST_DROP_ZONE, '3 seater': 1600, '4 seater': 1300, '6 seater': 1100 }
  ];
  var existingPrices = rows_('Pricing').map(function (p) { return String(p['Home zone']) + '|' + String(p['Office zone']); });
  prices.forEach(function (p) {
    if (existingPrices.indexOf(p['Home zone'] + '|' + p['Office zone']) < 0) testAppend_('Pricing', p);
  });
  report.seeded.Pricing = prices.length;

  /* --- Routes: one already approved, one left proposed ------------------ *
   * Route A is approved so pooling works straight away.
   * Route B is left "proposed" on purpose, so you can watch rider TEST-0006
   * sit excluded, approve the route, and watch them become poolable.
   * Distance and duration are plausible fixtures, not Google Routes output.  */
  testAppend_('Routes', {
    'RouteID': 'TEST-RT-A', 'Direction': 'login', 'PickupZones': TEST_PICKUP_A,
    'StartLat': 17.4012, 'StartLng': 78.5590,
    'DistanceMeters': 22000, 'Duration': '3000s', 'Polyline': '',
    'Status': 'approved', 'Created': now_(), 'ApprovedBy': '[TEST] Seed',
    'Note': '[TEST] fixture route, approved so pooling can run'
  });
  testAppend_('Routes', {
    'RouteID': 'TEST-RT-B', 'Direction': 'login', 'PickupZones': TEST_PICKUP_B,
    'StartLat': 17.4902, 'StartLng': 78.5589,
    'DistanceMeters': 26000, 'Duration': '3400s', 'Polyline': '',
    'Status': 'proposed', 'Created': now_(),
    'Note': '[TEST] fixture route, left UNAPPROVED on purpose'
  });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-A', 'StopOrder': 1, 'Zone': TEST_DROP_ZONE, 'Lat': 17.4435, 'Lng': 78.3772 });
  testAppend_('RouteStops', { 'RouteID': 'TEST-RT-B', 'StopOrder': 1, 'Zone': TEST_DROP_ZONE, 'Lat': 17.4435, 'Lng': 78.3772 });
  report.seeded.Routes = 2;
  report.seeded.RouteStops = 2;

  /* --- Riders ------------------------------------------------------------ *
   * 0001-0003  verified, Mon-Fri, 9:00 AM  -> with 0004 they fill a 4 seater
   * 0004       SAME group but payment NOT verified -> allotment must refuse
   * 0005       Mon/Tue/Wed, 10:00 AM       -> partial pool, handover must refuse
   * 0006       on the unapproved route B   -> excluded until you approve it
   * 0007       Sat/Sun                     -> excluded, incompatible days
   * 0008       pin ~8 km off the corridor  -> excluded, detour exceeded        */
  var riders = [
    { ref: 'TEST-0001', nm: '[TEST] Rider One',   ph: '5000000001', home: TEST_PICKUP_A, pin: '17.4012, 78.5590', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0002', nm: '[TEST] Rider Two',   ph: '5000000002', home: TEST_PICKUP_A, pin: '17.4015, 78.5585', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0003', nm: '[TEST] Rider Three', ph: '5000000003', home: TEST_PICKUP_A, pin: '17.4008, 78.5600', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0004', nm: '[TEST] Rider Four',  ph: '5000000004', home: TEST_PICKUP_A, pin: '17.4020, 78.5575', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0005', nm: '[TEST] Rider Five',  ph: '5000000005', home: TEST_PICKUP_A, pin: '17.4010, 78.5592', at: '10:00 AM', days: 'Mon, Tue, Wed' },
    { ref: 'TEST-0006', nm: '[TEST] Rider Six',   ph: '5000000006', home: TEST_PICKUP_B, pin: '17.4902, 78.5589', at: '9:00 AM',  days: 'Mon to Fri' },
    { ref: 'TEST-0007', nm: '[TEST] Rider Seven', ph: '5000000007', home: TEST_PICKUP_A, pin: '17.4012, 78.5590', at: '9:00 AM',  days: 'Sat, Sun' },
    { ref: 'TEST-0008', nm: '[TEST] Rider Eight', ph: '5000000008', home: TEST_PICKUP_A, pin: '17.3500, 78.5000', at: '9:00 AM',  days: 'Mon to Fri' }
  ];
  riders.forEach(function (r) {
    testAppend_('Leads', {
      'Ref': r.ref, 'Name': r.nm, 'WhatsApp': r.ph,
      'Home': r.home, 'Home pin': r.pin,
      'Office': TEST_DROP_ZONE, 'Office pin': TEST_DROP_PIN,
      'Company': '[TEST] Company', 'Emergency name': '[TEST] Contact', 'Emergency phone': '5000000000',
      'Login time': r.at, 'Logout time': '6:30 PM',
      'Days': r.days, 'Other timings': '',
      'Ride': 'two', 'Seater': 4, 'Week total': 1200, 'Seat': 'Window',
      'Step': 5, 'Status': 'filling', 'Created': now_(), 'Updated': now_()
    });
  });
  report.seeded.Leads = riders.length;

  /* --- Payments: 0004 is left unverified on purpose --------------------- */
  var pays = [
    { ref: 'TEST-0001', utr: 'TESTUTR0001', verified: true },
    { ref: 'TEST-0002', utr: 'TESTUTR0002', verified: true },
    { ref: 'TEST-0003', utr: 'TESTUTR0003', verified: true },
    { ref: 'TEST-0004', utr: 'TESTUTR0004', verified: false },
    { ref: 'TEST-0005', utr: 'TESTUTR0005', verified: true }
  ];
  pays.forEach(function (p) {
    var who = riders.filter(function (r) { return r.ref === p.ref; })[0];
    testAppend_('Payments', {
      'Ref': p.ref, 'Name': who ? who.nm : p.ref, 'Amount': 1200, 'UTR': p.utr,
      'Submitted': now_(),
      'Verified': p.verified ? now_() : '',
      'Verified by': p.verified ? '[TEST] Seed' : ''
    });
  });
  report.seeded.Payments = pays.length;

  /* --- Fleet registers -------------------------------------------------- *
   * These two tabs are NOT part of the production schema and production code
   * never creates them. Only this test-only file does, to save you typing.   */
  testEnsureTab_('Drivers', ['DriverName', 'DriverPhone', 'Active']);
  testEnsureTab_('Vehicles', ['VehiclePlate', 'Seats', 'Active', 'CabType']);
  testAppend_('Drivers', { 'DriverName': '[TEST] Driver One', 'DriverPhone': '5000000101', 'Active': 'Yes' });
  testAppend_('Drivers', { 'DriverName': '[TEST] Driver Two', 'DriverPhone': '5000000102', 'Active': 'No' });
  testAppend_('Vehicles', { 'VehiclePlate': 'TEST-AA-01', 'Seats': 6, 'Active': 'Yes', 'CabType': '[TEST] 6-seater MPV' });
  testAppend_('Vehicles', { 'VehiclePlate': 'TEST-AA-02', 'Seats': 3, 'Active': 'Yes', 'CabType': '[TEST] 3-seater Hatch' });
  testAppend_('Vehicles', { 'VehiclePlate': 'TEST-AA-03', 'Seats': 6, 'Active': 'No',  'CabType': '[TEST] 6-seater MPV' });
  report.seeded.Drivers = 2;
  report.seeded.Vehicles = 3;

  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

/* ------------------------------------------------------------------ cleanup */

function clearTest_() {
  var out = {};
  out.Leads = testDeleteByPrefix_('Leads', 'Ref');
  out.Payments = testDeleteByPrefix_('Payments', 'Ref');
  out.Routes = testDeleteByPrefix_('Routes', 'RouteID');
  out.RouteStops = testDeleteByPrefix_('RouteStops', 'RouteID');
  out.Drivers = testDeleteByMention_('Drivers');
  out.Vehicles = testDeleteByMention_('Vehicles');
  /* Pools, Cabs, ScheduledCabs and RideEvents carry backend-generated ids, so
     they are matched by any TEST- reference appearing anywhere in the row. */
  out.Pools = testDeleteByMention_('Pools');
  out.Cabs = testDeleteByMention_('Cabs');
  out.ScheduledCabs = testDeleteByMention_('ScheduledCabs');
  out.RideEvents = testDeleteByMention_('RideEvents');
  /* Zones and Pricing are configuration, not records. They are left in place
     and re-seeding them is idempotent. */
  return out;
}

/** Removes every TEST record, leaving Zones and Pricing alone. */
function clearTest() {
  assertTestEnv_();
  var out = clearTest_();
  Logger.log(JSON.stringify(out, null, 2));
  return out;
}
