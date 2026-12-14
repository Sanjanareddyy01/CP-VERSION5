/**
 * CommutePro — Phase 1 End-to-End Route-Based Pooling & Audit Test Suite
 *
 * Verifies:
 *   1. Independent morning and evening evaluation
 *   2. Route direction and stop order compatibility
 *   3. Composite pickup area splitting
 *   4. Enforced 2.5 km corridor distance detour vs warning-only travel time
 *   5. Duplicate UTR rejection & fraud prevention
 *   6. Rider status Ref + Phone authentication & OTP privacy
 *   7. Option A protection & manual removal
 *   8. Cross-tab synchronization & duplicate header prevention
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

console.log('--- RUNNING COMMUTEPRO PHASE 1 AUDIT TEST SUITE ---');

// Set up clean GAS sandbox
const sandbox = {
  console: console,
  Utilities: {
    formatDate: function (d, tz, fmt) { return new Date().toISOString(); }
  },
  Session: {
    getScriptTimeZone: function () { return 'Asia/Kolkata'; }
  },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: function (txt) {
      return {
        setMimeType: function () { return this; },
        getContent: function () { return txt; }
      };
    }
  },
  PropertiesService: {
    getScriptProperties: function () {
      return {
        getProperty: function (k) {
          if (k === 'ADMIN_KEY') return 'TEST_ROTATED_ADMIN_KEY';
          if (k === 'ROUTES_API_KEY') return 'test_key';
          if (k === 'ROUTE_APPROVERS') return 'Teertha K., Prathima';
          return null;
        }
      };
    }
  },
  LockService: {
    getScriptLock: function () {
      return {
        waitLock: function () {},
        releaseLock: function () {}
      };
    }
  },
  ScriptApp: {
    getProjectTriggers: function () { return []; }
  }
};

// Spreadsheet Mock
const sheets = {};

function mockSheet(name, headers, rows) {
  const data = [headers.slice()].concat(rows.map(r => r.slice()));
  return {
    getName: function () { return name; },
    getLastRow: function () { return data.length; },
    getLastColumn: function () { return data[0] ? data[0].length : 0; },
    getRange: function (row, col, numRows, numCols) {
      numRows = numRows || 1;
      numCols = numCols || 1;
      return {
        getValues: function () {
          const res = [];
          for (let r = 0; r < numRows; r++) {
            const rowArr = [];
            const rIdx = row - 1 + r;
            for (let c = 0; c < numCols; c++) {
              const cIdx = col - 1 + c;
              rowArr.push(data[rIdx] && data[rIdx][cIdx] !== undefined ? data[rIdx][cIdx] : '');
            }
            res.push(rowArr);
          }
          return res;
        },
        getValue: function () {
          const rIdx = row - 1;
          const cIdx = col - 1;
          return data[rIdx] && data[rIdx][cIdx] !== undefined ? data[rIdx][cIdx] : '';
        },
        setValue: function (val) {
          const rIdx = row - 1;
          const cIdx = col - 1;
          while (data.length <= rIdx) data.push([]);
          data[rIdx][cIdx] = val;
          return this;
        },
        setValues: function (vals) {
          for (let r = 0; r < vals.length; r++) {
            const rIdx = row - 1 + r;
            while (data.length <= rIdx) data.push([]);
            for (let c = 0; c < vals[r].length; c++) {
              data[rIdx][col - 1 + c] = vals[r][c];
            }
          }
          return this;
        },
        setNumberFormat: function () { return this; }
      };
    },
    appendRow: function (rowArr) {
      data.push(rowArr.slice());
    },
    setFrozenRows: function () {}
  };
}

sandbox.SpreadsheetApp = {
  getActiveSpreadsheet: function () {
    return {
      getSheetByName: function (name) { return sheets[name] || null; },
      insertSheet: function (name) {
        sheets[name] = mockSheet(name, sandbox.TABS[name] || [], []);
        return sheets[name];
      }
    };
  }
};

// Load code files in context
const codeDir = __dirname;
const codeGs = fs.readFileSync(path.join(codeDir, 'Code.gs'), 'utf8');
const routesGs = fs.readFileSync(path.join(codeDir, 'Routes.gs'), 'utf8');
const poolingGs = fs.readFileSync(path.join(codeDir, 'Pooling.gs'), 'utf8');
const opsGs = fs.readFileSync(path.join(codeDir, 'Ops.gs'), 'utf8');

vm.createContext(sandbox);
vm.runInContext(codeGs, sandbox);
vm.runInContext(routesGs, sandbox);
vm.runInContext(poolingGs, sandbox);
vm.runInContext(opsGs, sandbox);

let passed = 0;
let total = 0;

function test(name, fn) {
  total++;
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}:`, err.message);
  }
}

function makeLeadRow(obj) {
  return sandbox.TABS.Leads.map(h => obj[h] !== undefined ? obj[h] : '');
}

// Initialize standard mock data
function initMockData() {
  sheets['Leads'] = mockSheet('Leads', sandbox.TABS.Leads, [
    makeLeadRow({ Ref: 'R101', Name: 'Arun Kumar', WhatsApp: '+919876543210', Home: 'Uppal', 'Home pin': '17.4000, 78.5600', Office: 'Hitec City', 'Office pin': '17.4400, 78.3800', Company: 'TCS', 'Login time': '9:00 AM', 'Logout time': '6:30 PM', Days: 'Mon, Tue, Wed, Thu, Fri', Ride: 'both', Seater: '4', 'Week total': '1200', Seat: 'Seat 1', UTR: 'UTR101', Step: '5', Status: 'filling', Created: '2026-11-20' }),
    makeLeadRow({ Ref: 'R102', Name: 'Bhavana R.', WhatsApp: '+919876543211', Home: 'Boduppal', 'Home pin': '17.4100, 78.5700', Office: 'Hitec City', 'Office pin': '17.4400, 78.3800', Company: 'TCS', 'Login time': '9:00 AM', 'Logout time': '6:30 PM', Days: 'Mon, Tue, Wed, Thu, Fri', Ride: 'both', Seater: '4', 'Week total': '1200', Seat: 'Seat 2', UTR: 'UTR102', Step: '5', Status: 'filling', Created: '2026-11-20' }),
    makeLeadRow({ Ref: 'R103', Name: 'Charan Teja', WhatsApp: '+919876543212', Home: 'Uppal / Boduppal', 'Home pin': '17.4050, 78.5650', Office: 'DLF Gachibowli', 'Office pin': '17.4450, 78.3600', Company: 'Microsoft', 'Login time': '9:00 AM', 'Logout time': '6:30 PM', Days: 'Mon, Tue, Wed, Thu, Fri', Ride: 'both', Seater: '4', 'Week total': '1200', Seat: 'Seat 3', UTR: 'UTR103', Step: '5', Status: 'filling', Created: '2026-11-20' }),
    makeLeadRow({ Ref: 'R104', Name: 'Deepa S.', WhatsApp: '+919876543213', Home: 'Uppal', 'Home pin': '17.4010, 78.5610', Office: 'Financial District', 'Office pin': '17.4200, 78.3400', Company: 'Amazon', 'Login time': '9:00 AM', 'Logout time': '6:30 PM', Days: 'Mon, Tue, Wed, Thu, Fri', Ride: 'both', Seater: '4', 'Week total': '1200', Seat: 'Seat 4', UTR: 'UTR104', Step: '5', Status: 'filling', Created: '2026-11-20' }),
    makeLeadRow({ Ref: 'R105', Name: 'Far Off Rider', WhatsApp: '+919876543214', Home: 'Uppal', 'Home pin': '17.4000, 78.5600', Office: 'Hitec City', 'Office pin': '17.5500, 78.2000', Company: 'Other', 'Login time': '9:00 AM', 'Logout time': '6:30 PM', Days: 'Mon, Tue, Wed, Thu, Fri', Ride: 'both', Seater: '4', 'Week total': '1200', Seat: '', UTR: '', Step: '5', Status: 'filling', Created: '2026-11-20' }),
    makeLeadRow({ Ref: 'R106', Name: 'Weekend Rider', WhatsApp: '+919876543215', Home: 'Uppal', 'Home pin': '17.4000, 78.5600', Office: 'Hitec City', 'Office pin': '17.4400, 78.3800', Company: 'TCS', 'Login time': '9:00 AM', 'Logout time': '6:30 PM', Days: 'Sat, Sun', Ride: 'both', Seater: '4', 'Week total': '1200', Seat: '', UTR: '', Step: '5', Status: 'filling', Created: '2026-11-20' }),
    makeLeadRow({ Ref: 'R107', Name: 'Different Shift', WhatsApp: '+919876543216', Home: 'Uppal', 'Home pin': '17.4000, 78.5600', Office: 'Hitec City', 'Office pin': '17.4400, 78.3800', Company: 'TCS', 'Login time': '11:00 AM', 'Logout time': '8:00 PM', Days: 'Mon, Tue, Wed, Thu, Fri', Ride: 'both', Seater: '4', 'Week total': '1200', Seat: '', UTR: '', Step: '5', Status: 'filling', Created: '2026-11-20' })
  ]);

  sheets['Routes'] = mockSheet('Routes', sandbox.TABS.Routes, [
    ['RT-MORN-01', 'login', 'Uppal|Boduppal', '17.4000', '78.5600', '28500', '55 mins', '', 'approved', '2026-11-20', 'Teertha K.', '', 'Morning corridor'],
    ['RT-EVE-01', 'logout', 'Hitec City|DLF Gachibowli', '17.4400', '78.3800', '28500', '58 mins', '', 'approved', '2026-11-20', 'Teertha K.', '', 'Evening corridor']
  ]);

  sheets['RouteStops'] = mockSheet('RouteStops', sandbox.TABS.RouteStops, [
    ['RT-MORN-01', '1', 'Hitec City', '17.4400', '78.3800'],
    ['RT-MORN-01', '2', 'DLF Gachibowli', '17.4450', '78.3600'],
    ['RT-MORN-01', '3', 'Financial District', '17.4200', '78.3400'],
    ['RT-EVE-01', '1', 'Uppal', '17.4000', '78.5600'],
    ['RT-EVE-01', '2', 'Boduppal', '17.4100', '78.5700']
  ]);

  sheets['Zones'] = mockSheet('Zones', sandbox.TABS.Zones, [
    ['Uppal', 'Pickup', 'Yes'],
    ['Boduppal', 'Pickup', 'Yes'],
    ['Pocharam', 'Pickup', 'Yes'],
    ['Ghatkesar', 'Pickup', 'Yes'],
    ['Hitec City', 'Drop', 'Yes'],
    ['DLF Gachibowli', 'Drop', 'Yes'],
    ['Financial District', 'Drop', 'Yes']
  ]);

  sheets['Pricing'] = mockSheet('Pricing', sandbox.TABS.Pricing, [
    ['Uppal', 'Hitec City', '350', '240', '180'],
    ['Boduppal', 'Hitec City', '360', '250', '190'],
    ['Uppal', 'DLF Gachibowli', '370', '260', '200'],
    ['Boduppal', 'DLF Gachibowli', '380', '270', '210'],
    ['Uppal', 'Financial District', '390', '280', '220'],
    ['Boduppal', 'Financial District', '400', '290', '230']
  ]);

  sheets['Pools'] = mockSheet('Pools', sandbox.TABS.Pools, []);
  sheets['Cabs'] = mockSheet('Cabs', sandbox.TABS.Cabs, []);
  sheets['ScheduledCabs'] = mockSheet('ScheduledCabs', sandbox.TABS.ScheduledCabs, []);
  sheets['Payments'] = mockSheet('Payments', sandbox.TABS.Payments, [
    ['R101', 'Arun Kumar', '1200', 'UTR101', '2026-11-20 10:00:00', '2026-11-20 11:00:00', 'Teertha K.'],
    ['R102', 'Bhavana R.', '1200', 'UTR102', '2026-11-20 10:00:00', '', '']
  ]);
  sheets['RideEvents'] = mockSheet('RideEvents', sandbox.TABS.RideEvents, []);
}

initMockData();

// Test 1: Composite Pickup Area Splitting
test('Composite pickup label splits into actual service zones', () => {
  const zLists = sandbox.routeZoneLists_();
  const matched = JSON.parse(JSON.stringify(sandbox.zonesFromLabel_('Uppal / Boduppal', zLists.pickup)));
  assert.deepStrictEqual(matched.sort(), ['Boduppal', 'Uppal'].sort());
  
  const lead103 = sandbox.rows_('Leads').find(l => l['Ref'] === 'R103');
  const routeMorn = sandbox.rows_('Routes').find(r => r['RouteID'] === 'RT-MORN-01');
  const rm = sandbox.checkRouteMatch_(lead103, 'login', routeMorn, zLists, sandbox.routeLimits_());
  assert.strictEqual(rm.ok, true, 'Composite zone rider must match login route');
});

// Test 2: Stop Order Compatibility (multiple destinations along the corridor)
test('Riders with different destinations along corridor match stop sequence', () => {
  const zLists = sandbox.routeZoneLists_();
  const routeMorn = sandbox.rows_('Routes').find(r => r['RouteID'] === 'RT-MORN-01');
  const leadHitec = sandbox.rows_('Leads').find(l => l['Ref'] === 'R101'); // Stop 1
  const leadDLF = sandbox.rows_('Leads').find(l => l['Ref'] === 'R103');   // Stop 2
  const leadFin = sandbox.rows_('Leads').find(l => l['Ref'] === 'R104');   // Stop 3

  assert.strictEqual(sandbox.checkRouteMatch_(leadHitec, 'login', routeMorn, zLists, {}).ok, true);
  assert.strictEqual(sandbox.checkRouteMatch_(leadDLF, 'login', routeMorn, zLists, {}).ok, true);
  assert.strictEqual(sandbox.checkRouteMatch_(leadFin, 'login', routeMorn, zLists, {}).ok, true);
});

// Test 3: Unknown locations rejected with clear reason
test('Unknown or unserviceable locations are rejected with distinct reasons', () => {
  const zLists = sandbox.routeZoneLists_();
  const routeMorn = sandbox.rows_('Routes').find(r => r['RouteID'] === 'RT-MORN-01');
  
  const unkHome = { Home: 'Kondapur Residential', Office: 'Hitec City' };
  const resHome = sandbox.checkRouteMatch_(unkHome, 'login', routeMorn, zLists, {});
  assert.strictEqual(resHome.ok, false);
  assert.strictEqual(resHome.reason, 'unknown_pickup_zone');

  const unkOff = { Home: 'Uppal', Office: 'Warangal Highway Outskirts' };
  const resOff = sandbox.checkRouteMatch_(unkOff, 'login', routeMorn, zLists, {});
  assert.strictEqual(resOff.ok, false);
  assert.strictEqual(resOff.reason, 'unknown_destination_zone');
});

// Test 4: Enforced 2.5 km Corridor Distance
test('Enforced 2.5 km corridor distance excludes distant pins (>2.5 km)', () => {
  const plan = sandbox.poolPlan_({});
  assert.strictEqual(plan.ok, true);
  
  // R105 has pin 17.5500, 78.2000 which is > 20 km away from any stop
  const r105Excl = plan.excluded.find(e => e.ref === 'R105');
  assert.ok(r105Excl, 'Rider with >2.5 km corridor distance must be excluded');
  assert.strictEqual(r105Excl.reason, 'route_mismatch');
});

// Test 5: Incompatible Working Days & Shift Times
test('Incompatible days (Sat-Sun) and shift times are not lumped together', () => {
  const plan = sandbox.poolPlan_({});
  const r106Excl = plan.excluded.find(e => e.ref === 'R106');
  assert.ok(r106Excl, 'Weekend rider must be excluded from Mon-Fri pool schedule');
  assert.strictEqual(r106Excl.reason, 'incompatible_days');

  // R107 has 11:00 AM shift; verify groups are split by shift time into distinct buckets
  const morn9am = plan.groups.find(g => g.routeId === 'RT-MORN-01' && g.time === '9:00 AM');
  const morn11am = plan.groups.find(g => g.routeId === 'RT-MORN-01' && g.time === '11:00 AM');
  assert.ok(morn9am, '9:00 AM morning group must exist');
  assert.ok(morn11am, '11:00 AM morning group must exist');
  assert.strictEqual(morn9am.members.some(m => m.ref === 'R107'), false, '11:00 AM rider must not be packed into 9:00 AM cab');
  assert.strictEqual(morn11am.members.some(m => m.ref === 'R107'), true, '11:00 AM rider belongs in 11:00 AM group');
});

// Test 6: Independent Morning vs Evening Evaluation
test('Morning match does not imply evening match and operates independently', () => {
  const plan = sandbox.poolPlan_({});
  const mornGroup = plan.groups.find(g => g.leg === 'login');
  const eveGroup = plan.groups.find(g => g.leg === 'logout');
  
  assert.ok(mornGroup, 'Morning pool group must exist');
  assert.strictEqual(mornGroup.leg, 'login');
  assert.strictEqual(mornGroup.time, '9:00 AM');
  
  if (eveGroup) {
    assert.strictEqual(eveGroup.leg, 'logout');
    assert.strictEqual(eveGroup.time, '6:30 PM');
  }
});

// Test 7: Duplicate UTR Protection
test('Duplicate UTR submission by different rider is rejected to prevent fraud', () => {
  initMockData();
  // R101 already submitted UTR101. Now R104 attempts to submit the same UTR101.
  assert.throws(() => {
    sandbox.savePayment_('R104', { name: 'Deepa S.', week: '1200', utr: 'UTR101' });
  }, /Duplicate UTR/i);

  // But if R101 re-submits their own UTR101, it must be accepted safely
  assert.doesNotThrow(() => {
    sandbox.savePayment_('R101', { name: 'Arun Kumar', week: '1200', utr: 'UTR101' });
  });
});

// Test 8: Public Rider Status Authentication & Privacy
test('riderStatus validates both Ref AND phone; never exposes other riders or OTPs to strangers', () => {
  initMockData();
  // Assign cab & driver allotment to R101
  const schedSh = sheets['ScheduledCabs'];
  schedSh.appendRow(['CB-01', 'PL-01', 'login', 'Uppal -> Hitec City', 'Mahesh Driver', '+919988776655', 'TS08AB9999', 'Ertiga 4S', 'OTP4411', 'OTP5522', '2026-11-20', '2026-11-27', '2026-11-20']);
  const cabSh = sheets['Cabs'];
  cabSh.appendRow(['CB-01', 'PL-01', 'login', '4', '9:00 AM', 'Uppal -> Hitec City', 'Hitec City', '4800', '2026-11-20', 'handed', JSON.stringify([
    { cus: 'R101', seat: 'Seat 1', st: 'verified', utr: 'UTR101' },
    { cus: 'R102', seat: 'Seat 2', st: 'pending', utr: 'UTR102', timerStart: '2026-11-20T10:00:00Z' }
  ]), '2026-11-20']);

  // Valid credentials: Ref R101 and registered WhatsApp phone 9876543210
  const validResp = sandbox.riderStatus_({ ref: 'R101', phone: '9876543210' });
  assert.strictEqual(validResp.ok, true);
  assert.strictEqual(validResp.ref, 'R101');
  assert.strictEqual(validResp.cabs.length, 1);
  assert.strictEqual(validResp.cabs[0].allotment.driverName, 'Mahesh Driver');
  assert.strictEqual(validResp.cabs[0].allotment.otpMorning, 'OTP4411');

  // Invalid phone number: Ref R101 but wrong phone
  const wrongPhone = sandbox.riderStatus_({ ref: 'R101', phone: '9111111111' });
  assert.strictEqual(wrongPhone.ok, false);
  assert.strictEqual(wrongPhone.error, 'No matching rider');

  // Privacy: R101 status must NOT contain R102's seat details or timer
  assert.strictEqual(validResp.cabs[0].seat, 'Seat 1');
  assert.strictEqual(JSON.stringify(validResp).indexOf('R102'), -1, 'Never expose other riders');
});

// Test 9: Option A Protection & Manual Removal
test('Option A: nomatch rider remains seated; manual Take Out queues 0 refund', () => {
  initMockData();
  const cabSh = sheets['Cabs'];
  cabSh.appendRow(['CB-02', 'PL-02', 'login', '4', '9:00 AM', 'Uppal -> Hitec City', 'Hitec City', '4800', '2026-11-20', 'handed', JSON.stringify([
    { cus: 'R102', seat: 'Seat 2', st: 'nomatch', utr: 'WRONG_UTR', timerStart: '' }
  ]), '']);

  // Expiry sweep must NOT remove nomatch rider
  const sweep = sandbox.checkExpiredTimers_();
  assert.strictEqual(sweep.ok, true);
  const cabAfter = sandbox.rows_('Cabs').find(c => c['CabID'] === 'CB-02');
  const riders = JSON.parse(cabAfter['RidersJSON']);
  assert.strictEqual(riders.some(r => r.cus === 'R102'), true, 'nomatch rider must remain seated');

  // Manual Take Out (no refunds in scope)
  const takeOut = sandbox.takeOutRider_({ cabId: 'CB-02', ref: 'R102', by: 'Admin' });
  assert.strictEqual(takeOut.ok, true);
  assert.ok(!sheets['Refunds'], 'Refunds sheet must not be created');
});

// Test 10: Detour Limits Reporting & Owner Decision Flag
test('poolPlan reports enforced limits and owner decision flag for duration detour', () => {
  const plan = sandbox.poolPlan_({});
  const lim = plan.limits;
  assert.strictEqual(lim.enforced.length, 2);
  assert.strictEqual(lim.notEnforced.length, 2);
  assert.ok(lim.warningOnly, 'warningOnly limits must exist');
  assert.strictEqual(lim.warningOnly[0].limit, 'Travel-time detour duration threshold');
  assert.ok(/owner decision/i.test(lim.warningOnly[0].reason), 'Missing travel-time threshold must be flagged for owner decision');
});

// Test 11: Route Direction Consistency Enforcement
test('createPool enforces route direction consistency (rejects mismatching leg)', () => {
  // RT-MORN-01 is 'login', attempt to create pool with leg='logout'
  const res = sandbox.createPool_({
    leg: 'logout',
    routeId: 'RT-MORN-01',
    time: '9:00 AM',
    seater: 4,
    refs: 'R101'
  });
  assert.strictEqual(res.ok, false);
  assert.ok(/direction mismatch/i.test(res.error), 'Must reject mismatching direction');
});

// Test 12: Inside-the-lock Rider Status and Allocation Validation
test('createPool validates rider status is filling and rejects already-allocated rider', () => {
  // R106 is a filling rider (weekend, but route match check fails for days or status)
  // Let's create a lead with waitlist status
  sandbox.routeAppend_(sandbox.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Leads'), {
    'Ref': 'R_WAIT_TEST',
    'Name': 'Wait Rider',
    'WhatsApp': '9876543299',
    'Home': 'Uppal',
    'Office': 'Hitec City',
    'Status': 'waitlist'
  });
  const resWait = sandbox.createPool_({
    leg: 'login',
    routeId: 'RT-MORN-01',
    time: '9:00 AM',
    seater: 4,
    refs: 'R_WAIT_TEST'
  });
  assert.strictEqual(resWait.ok, false);
  assert.ok(/must be filling/i.test(resWait.error), 'Must reject non-filling rider');
});

// Test 13: Rider Check-in and Check-out Persistence
test('recordRideEvent persists check-in and check-out events in RideEvents sheet', () => {
  const checkinRes = sandbox.recordRideEvent_({
    ref: 'R101',
    phone: '9876543210',
    event: 'checkin'
  });
  assert.strictEqual(checkinRes.ok, true);
  assert.strictEqual(checkinRes.event, 'checkin');
  assert.ok(checkinRes.eventId.startsWith('EV-'));

  const checkoutRes = sandbox.recordRideEvent_({
    ref: 'R101',
    phone: '9876543210',
    event: 'checkout'
  });
  assert.strictEqual(checkoutRes.ok, true);
  assert.strictEqual(checkoutRes.event, 'checkout');

  const evRows = sandbox.rows_('RideEvents');
  assert.ok(evRows.length >= 2);
  const r101Events = evRows.filter(e => e['Ref'] === 'R101');
  assert.strictEqual(r101Events.length, 2);
  assert.strictEqual(r101Events[0]['Event'], 'checkin');
  assert.strictEqual(r101Events[1]['Event'], 'checkout');
});

// Test 14: Distinguish origin/stop radius from polyline corridor validation
test('poolPlan distinguishes point-to-stop distance from polyline corridor validation', () => {
  const plan = sandbox.poolPlan_({});
  const enforced = plan.limits.enforced;
  assert.ok(enforced.some(e => /start pin|origin distance/i.test(e.description)), 'Enforced limits must explicitly describe origin start pin distance');
  assert.ok(enforced.some(e => /distinguishes point-to-stop from polyline corridor/i.test(e.description)), 'Enforced limits must distinguish stop radius from polyline corridor');
  const warningOnly = plan.limits.warningOnly;
  assert.ok(warningOnly.some(w => /cross-track corridor/i.test(w.limit)), 'WarningOnly limits must state full route polyline cross-track corridor validation');
});

// Test 15: Missing GPS pins must be explicitly excluded/rejected (never silently skipped)
test('poolPlan and createPool explicitly flag missing_gps_pin instead of skipping GPS check', () => {
  const leadsSh = sheets['Leads'];
  const head = leadsSh.getRange(1, 1, 1, leadsSh.getLastColumn()).getValues()[0];
  const makeRow = (obj) => head.map(h => obj[h] !== undefined ? obj[h] : '');
  leadsSh.appendRow(makeRow({
    Ref: 'R_NOPIN', Name: 'No Pin Rider', WhatsApp: '+919876543299',
    Home: 'Uppal', 'Home pin': '', Office: 'Hitec City', 'Office pin': '17.4400, 78.3800',
    Company: 'TCS', 'Login time': '8:30 AM', 'Logout time': '5:30 PM',
    Days: 'Mon, Tue, Wed, Thu, Fri', Ride: 'both', Seater: '4', 'Week total': '1200',
    Seat: '', UTR: '', Step: '5', Status: 'filling', Created: '2026-11-20'
  }));

  const plan = sandbox.poolPlan_({ routeId: 'RT-MORN-01', leg: 'login', time: '8:30 AM', seater: 4 });
  const excludedNoPin = (plan.excluded || []).find(e => e.ref === 'R_NOPIN');
  assert.ok(excludedNoPin, 'Rider with missing Home pin must appear in excluded list');
  assert.strictEqual(excludedNoPin.reason, 'missing_gps_pin', 'Exclusion reason must be missing_gps_pin');

  const cpRes = sandbox.createPool_({
    routeId: 'RT-MORN-01',
    leg: 'login',
    time: '8:30 AM',
    seater: 4,
    refs: 'R_NOPIN'
  });
  assert.strictEqual(cpRes.ok, false, 'createPool must reject rider with missing GPS pin');
  assert.ok(/missing_gps_pin|missing/i.test(cpRes.error || ''), 'Rejection error must name missing GPS pin');
});

console.log(`\n=============================================`);
console.log(`PHASE 1 AUDIT TEST SUITE: ${passed} / ${total} PASSED`);
console.log(`=============================================`);
if (passed === total) {
  process.exit(0);
} else {
  process.exit(1);
}
