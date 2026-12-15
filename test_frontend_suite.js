const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

console.log('--- TESTING FRONTEND INTEGRATION & SYNTAX ---');

function createMockDom() {
  function createEl(tagName) {
    return {
      tagName: (tagName || 'DIV').toUpperCase(),
      style: {},
      children: [],
      classList: { contains: () => false, add: () => {}, remove: () => {} },
      appendChild: () => {},
      setAttribute: () => {},
      getAttribute: () => null,
      insertAdjacentHTML: () => {},
      matches: () => false,
      closest: () => null,
      querySelector: () => createEl(),
      querySelectorAll: () => [],
      value: '',
      innerHTML: '',
      textContent: '',
      remove: () => {}
    };
  }
  return {
    documentElement: { style: {} },
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
    createElement: (tag) => createEl(tag),
    createDocumentFragment: () => ({ appendChild: () => {} }),
    getElementById: (id) => {
      const el = createEl('div');
      el.id = id;
      return el;
    },
    querySelector: () => createEl(),
    querySelectorAll: () => [],
    addEventListener: () => {},
    activeElement: null
  };
}

// 1. Verify index.html JavaScript syntax using relative path
const indexPath = path.join(__dirname, 'index.html');
const indexHtml = fs.readFileSync(indexPath, 'utf8');
const indexScriptMatches = indexHtml.match(/<script[\s\S]*?<\/script>/gi) || [];
console.log('index.html script tags found:', indexScriptMatches.length);

// Extract application scripts (skip leaflet vendor library in tag 0)
let appScripts = '';
indexScriptMatches.forEach((tag, idx) => {
  const code = tag.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '');
  if (!code.includes('leaflet=')) {
    appScripts += code + '\n;\n';
  }
});

const indexWindow = {
  location: { href: 'http://localhost/', search: '', hash: '' },
  navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', appVersion: '5.0' },
  localStorage: {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; }
  },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  CP_ENDPOINT: 'https://script.google.com/macros/s/test/exec',
  CP_POLL_MS: 5000,
  document: createMockDom(),
  addEventListener() {},
  setInterval() { return 1; },
  clearInterval() {},
  setTimeout() { return 1; },
  clearTimeout() {},
  L: {
    map: () => ({ setView: () => {}, on: () => {} }),
    tileLayer: () => ({ addTo: () => {} }),
    marker: () => ({ addTo: () => {}, bindPopup: () => {}, setLatLng: () => {} }),
    circle: () => ({ addTo: () => {} }),
    polyline: () => ({ addTo: () => {} }),
    latLng: (la, ln) => ({ lat: la, lng: ln }),
    icon: () => ({})
  },
  fetch() {
    return Promise.resolve({
      json() {
        return Promise.resolve({
          ok: true,
          pay: { status: 'verified' },
          cabs: [{
            cabId: 'CB-101',
            seat: 'Front',
            route: 'Boduppal → Hitech City',
            time: '8:30 AM',
            hoursLeft: 20.5,
            allotment: {
              driverName: 'Ravi Kumar',
              driverPhone: '9876543210',
              plate: 'TS08AB1234',
              cabType: 'White Ertiga',
              otpMorning: '4827',
              otpEvening: '3961'
            }
          }],
          refunds: []
        });
      }
    });
  }
};
indexWindow.window = indexWindow;
indexWindow.self = indexWindow;

try {
  vm.createContext(indexWindow);
  const script = new vm.Script(appScripts, { filename: 'index.app.js' });
  script.runInContext(indexWindow);
  console.log('[PASS] index.html application scripts compile and run without syntax errors.');
} catch (e) {
  console.error('[FAIL] index.html script error:', e);
  process.exit(1);
}

// Test index.html functions
assert.strictEqual(typeof indexWindow.payPoll, 'function', 'payPoll must be defined');
assert.strictEqual(typeof indexWindow.pollRiderStatus, 'function', 'pollRiderStatus must be defined');
assert.strictEqual(typeof indexWindow.updateRiderFromStatus, 'function', 'updateRiderFromStatus must be defined');

/* What the rider is allowed to be told, and when.
 *
 * This block previously asserted that a rider with a cab is shown "7 Pool full".
 * That was the old contract and it was wrong in both directions: "Pool full" says
 * "our team is confirming your cab", which is untrue once the cab exists, and there
 * was no screen at all for a rider who had been pooled but whose pool was not yet
 * full. The rider could also press a button to reach either screen themselves.
 *
 * The contract now, driven only by what the sheet says:
 *   no pool                     -> stays where they are (booked, waiting)
 *   pool, seats remaining       -> 6c Pool forming
 *   pool, every seat taken      -> 7 Pool full      ("team is confirming your cab")
 *   cab record exists / handed  -> 8 Confirmed      ("your cab is confirmed")
 */
(function(){
  const at = () => indexWindow.cpScreen.now();
  const push = (o) => indexWindow.updateRiderFromStatus(Object.assign(
    { ok: true, ref: 'R101', status: 'filling', pay: 'none', cabs: [], pools: [] }, o));

  indexWindow.cpScreen.go('6 Filling up');
  assert.strictEqual(at(), '6 Filling up');

  push({});
  assert.strictEqual(at(), '6 Filling up', 'not pooled yet: the rider must not be moved');

  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:2, full:false, handed:false, status:'open' }] });
  assert.strictEqual(at(), '6c Pool forming', 'pooled with seats left must show Pool forming, never Pool full');

  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:4, full:true, handed:false, status:'open' }] });
  assert.strictEqual(at(), '7 Pool full', 'every seat taken must show Pool full');

  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:4, full:true, handed:false, status:'open' }],
         cabs:  [{ cabId:'CB-101', leg:'login', seat:'', hoursLeft:24, cabStatus:'handed' }] });
  assert.strictEqual(at(), '8 Confirmed', 'a cab record is the only thing that may say the cab is confirmed');

  // The office breaking up a pool must walk the rider back, not strand them.
  push({ pools: [{ poolId:'PL-1', leg:'login', seater:4, seatsTaken:2, full:false, handed:false, status:'open' }] });
  assert.strictEqual(at(), '6c Pool forming', 'a pool that loses riders must take the rider back to Pool forming');

  push({});
  assert.strictEqual(at(), '6c Pool forming', 'removed from the pool entirely: the rider is left where they are, not advanced');

  // A dismissed cab is not a confirmed cab.
  push({ cabs: [{ cabId:'CB-102', leg:'login', cabStatus:'dismissed' }] });
  assert.strictEqual(at(), '6c Pool forming', 'a dismissed cab must not read as confirmed');

  console.log('[PASS] the rider link follows the office through all four stages, and never ahead of it.');
})();

// Test pollRiderStatus execution
indexWindow.REF = { id: 'R101', phone: '9876543210' };
indexWindow.pollRiderStatus().then(j => {
  console.log('[PASS] pollRiderStatus resolved successfully with mock data:', j && j.ok);
  assert.strictEqual(indexWindow.RIDER_STATUS.cabs[0].cabId, 'CB-101');
  assert.strictEqual(indexWindow.RIDER_STATUS.cabs[0].allotment.driverName, 'Ravi Kumar');
  assert.strictEqual(indexWindow.RIDER_STATUS.cabs[0].allotment.otpMorning, '4827');
  console.log('[PASS] RIDER_STATUS allotment data accurately populated in window.');
}).catch(err => {
  console.error('[FAIL] pollRiderStatus failed:', err);
  process.exit(1);
});

// 2. Verify admin.html JavaScript syntax using relative path
const adminPath = path.join(__dirname, 'admin.html');
const adminHtml = fs.readFileSync(adminPath, 'utf8');
const adminScriptMatches = adminHtml.match(/<script[\s\S]*?<\/script>/gi) || [];
console.log('admin.html script tags found:', adminScriptMatches.length);

let adminScriptsCombined = '';
adminScriptMatches.forEach(tag => {
  const code = tag.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '');
  adminScriptsCombined += code + '\n;\n';
});

const adminWindow = {
  location: { href: 'http://localhost/admin.html', search: '', hash: '' },
  navigator: { clipboard: { writeText() { return Promise.resolve(); } } },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  localStorage: {
    _data: { 'cp.url': 'https://script.google.com/macros/s/test/exec', 'cp.key': 'TEST_KEY' },
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; }
  },
  document: createMockDom(),
  addEventListener() {},
  setInterval() { return 1; },
  clearInterval() {},
  setTimeout() { return 1; },
  clearTimeout() {},
  scrollTo() {},
  fetch(url) {
    const urlStr = String(url);
    return Promise.resolve({
      json() {
        if (urlStr.includes('fn=approvePayment') || urlStr.includes('fn=rejectPayment')) {
          return Promise.resolve({ ok: true });
        }
        if (urlStr.includes('fn=takeOutRider')) {
          return Promise.resolve({ ok: true, refundCreated: false });
        }
        if (urlStr.includes('fn=dismissCab')) {
          return Promise.resolve({ ok: true, refundsQueued: 1 });
        }
        if (urlStr.includes('fn=handoverPool')) {
          return Promise.resolve({ ok: true, cabId: 'CB-102', price: 4800 });
        }
        if (urlStr.includes('fn=setZone') || urlStr.includes('fn=setPrice')) {
          return Promise.resolve({ ok: true });
        }
        if (urlStr.includes('fn=saveAllotment')) {
          return Promise.resolve({ ok: true });
        }
        // Default pullSheet response
        return Promise.resolve({
          ok: true,
          leads: [
            { Ref: 'L1', Name: 'Suresh P', WhatsApp: '9811111111', Status: 'filling', Step: 5, Seater: 4, 'Login time': '1899-12-30T17:00:00.000Z', 'Logout time': '1899-12-31T01:30:00.000Z' },
            { Ref: 'L2', Name: 'Meena K', WhatsApp: '9822222222', Status: 'waitlist', Step: 2, Seater: 4 }
          ],
          cabs: [
            { CabID: 'CB-1', PoolID: 'P1', Leg: 'login', Seater: 4, Time: '8:30 AM', Route: 'Uppal → Hitech City', Status: 'handed',
              RidersJSON: JSON.stringify([{ cus: 'L1', seat: 'Seat 1', st: 'verified', utr: 'UTR999' }]) }
          ],
          payments: [
            { Ref: 'L1', UTR: 'UTR999', Amount: 1200, Status: 'verified', Bank: 'HDFC Bank', 'Verified by': 'Admin' },
            { Ref: 'L_DIRECT', Name: 'Direct UTR Rider', UTR: 'UTR_DIRECT_1', Amount: 1200, Status: 'pending', Logged: '2026-12-01' }
          ],
          scheduledCabs: [
            { CabID: 'CB-1', DriverName: 'Ravi K', DriverPhone: '9000000000', VehiclePlate: 'TS08AB1234', CabType: 'Ertiga', OTPMorning: '1111', OTPEvening: '2222', StartDate: '2026-12-01', EndDate: '2026-12-31' }
          ],
          rideEvents: [],
          pools: [
            { 'Pool ID': 'P1', Leg: 'login', Seater: 4, 'Login time': '8:30 AM', Status: 'handed', Riders: JSON.stringify({ members: [{ ref: 'L1', seat: 1 }] }) }
          ],
          zones: [
            { Zone: 'Uppal', Type: 'Pickup', Active: 'Yes' },
            { Zone: 'Hitech City', Type: 'Drop', Active: 'Yes' }
          ],
          pricing: [
            { 'Home zone': 'Uppal', 'Office zone': 'Hitech City', '3 seater': 280, '4 seater': 240, '6 seater': 200 }
          ]
        });
      }
    });
  }
};
adminWindow.window = adminWindow;
adminWindow.self = adminWindow;

try {
  vm.createContext(adminWindow);
  const script = new vm.Script(adminScriptsCombined, { filename: 'admin.html.js' });
  script.runInContext(adminWindow);
  console.log('[PASS] admin.html scripts compile and run without syntax errors.');
} catch (e) {
  console.error('[FAIL] admin.html script error:', e);
  process.exit(1);
}

// Test admin.html syncLiveSheetData
assert.strictEqual(typeof adminWindow.syncLiveSheetData, 'function', 'syncLiveSheetData must be defined');

// Trigger pullSheet
adminWindow.pullSheet(true).then(() => {
  console.log('[PASS] pullSheet executed and populated LIVE.data');
  assert.strictEqual(adminWindow.REGS.length, 2, 'REGS should have 2 live leads');
  assert.strictEqual(adminWindow.REGS[0].nm, 'Suresh P');
  assert.strictEqual(adminWindow.REGS[1].st, 'waitlist');
  console.log('[PASS] REGS correctly synchronized from Leads sheet.');

  assert.strictEqual(adminWindow.CABS.length, 1, 'CABS should have 1 live cab');
  assert.strictEqual(adminWindow.CABS[0].id, 'CB-1');
  assert.strictEqual(adminWindow.CABS[0].pay[0].utr, 'UTR999');
  console.log('[PASS] CABS correctly synchronized from Cabs & Payments sheets.');

  assert.strictEqual(adminWindow.SCHED.length, 1, 'SCHED should have 1 scheduled cab');
  assert.strictEqual(adminWindow.SCHED[0].drvName, 'Ravi K');
  assert.strictEqual(adminWindow.SCHED[0].otpMorning, '1111');
  console.log('[PASS] SCHED correctly synchronized from ScheduledCabs sheet.');

  assert.strictEqual(typeof adminWindow.REFUNDS, 'undefined', 'REFUNDS global must be removed (out of scope)');
  assert.ok(!String(adminWindow.REGS[0].in || '').includes('1899'), '1899-12-30 Login time must format cleanly');
  assert.ok(!String(adminWindow.REGS[0].out || '').includes('1899'), '1899-12-31 Logout time must format cleanly');
  assert.strictEqual(adminWindow.VEHS.length, 1, 'VEHS must only contain live ScheduledCabs vehicle (no demo fleet)');
  assert.strictEqual(adminWindow.VEHS[0].plate, 'TS08AB1234');
  assert.strictEqual(adminWindow.TRIPS.length, 1, 'TRIPS must only contain live ScheduledCabs trip');
  assert.strictEqual(adminWindow.TRIPS[0].cab, 'CB-1');
  assert.strictEqual(adminWindow.SOS ? adminWindow.SOS.length : 0, 0, 'Demo SOS array must stay empty');
  assert.ok(!String(adminWindow.SCRrebook() || '').includes('Arjun M'), 'SCRrebook must contain zero hardcoded demo riders');
  assert.ok(!String(adminWindow.SCRmetrics() || '').includes('Week 14'), 'SCRmetrics must contain zero hardcoded demo weeks');
  console.log('[PASS] Zero demo arrays & zero REFUNDS & clean time formatting verified.');

  assert.strictEqual(adminWindow.DRIVERS.length, 1, 'DRIVERS should have 1 allotted driver');
  assert.strictEqual(adminWindow.DRIVERS[0].nm, 'Ravi K');
  console.log('[PASS] DRIVERS correctly synchronized from ScheduledCabs.');

  // COMPREHENSIVE COVERAGE OF ALL 19 ADMIN SCREENS AND SUB-VIEWS
  console.log('\n--- VERIFYING ALL 19 ADMIN SCREENS ---');

  // Screen 1: Today
  const scrToday = adminWindow.SCRtoday();
  assert.ok(typeof scrToday === 'string' && scrToday.length > 0, 'SCRtoday must render');
  console.log('[PASS] 1. SCRtoday (Today) rendered successfully.');

  // Screen 2: Registrations
  adminWindow.S.regSub = '';
  const scrRegs = adminWindow.SCRregs();
  assert.ok(typeof scrRegs === 'string' && scrRegs.length > 0, 'SCRregs must render');
  console.log('[PASS] 2. SCRregs (Registrations) rendered successfully.');

  // Screen 3: Pooling
  const scrPool = adminWindow.SCRpool();
  assert.ok(typeof scrPool === 'string' && scrPool.length > 0, 'SCRpool must render');
  console.log('[PASS] 3. SCRpool (Pooling) rendered successfully.');

  // Server pooling plan (poolPlan / createPool) is wired into the Pooling Centre
  assert.ok(String(scrPool).includes('Server pooling plan') && String(scrPool).includes('data-srvplan'), 'SCRpool must show the server pooling plan card with a Check now button');
  adminWindow.S.srv = { plan: { groups: [{ routeId: 'RT1', leg: 'login', time: '9:00 AM', seater: 4, members: [{ ref: 'A1' }, { ref: 'B2' }], full: false }], excluded: [{ ref: 'C3', reason: 'missing_gps_pin' }] } };
  const planHtml = adminWindow.srvPlanCard();
  assert.ok(planHtml.includes('data-srvcreate="0"') && planHtml.includes('RT1') && planHtml.includes('missing gps pin'), 'plan card must list groups, a Create pool button and why riders were left out');
  adminWindow.S.srv = null;
  console.log('[PASS] 3b. Pooling Centre shows poolPlan groups with Create pool, and reasons riders were left out.');

  // Screen 4: New Cabs
  adminWindow.S.cabSub = '';
  const scrCabs = adminWindow.SCRcabs();
  assert.ok(typeof scrCabs === 'string' && scrCabs.length > 0, 'SCRcabs must render');
  console.log('[PASS] 4. SCRcabs (New Cabs) rendered successfully.');

  // Screen 5: Allotment
  const scrAllot = adminWindow.SCRallot();
  assert.ok(typeof scrAllot === 'string' && scrAllot.length > 0, 'SCRallot must render');
  console.log('[PASS] 5. SCRallot (Allotment) rendered successfully.');

  // Screen 6: Scheduled Cabs
  const scrSched = adminWindow.SCRsched();
  assert.ok(typeof scrSched === 'string' && scrSched.length > 0, 'SCRsched must render');
  console.log('[PASS] 6. SCRsched (Scheduled Cabs) rendered successfully.');

  // Screen 7: Ride Day
  const scrRide = adminWindow.SCRride();
  assert.ok(typeof scrRide === 'string' && scrRide.length > 0, 'SCRride must render');
  console.log('[PASS] 7. SCRride (Ride Day) rendered successfully.');

  // Screen 8: Rebooking
  const scrRebook = adminWindow.SCRrebook();
  assert.ok(typeof scrRebook === 'string' && scrRebook.length > 0, 'SCRrebook must render');
  console.log('[PASS] 8. SCRrebook (Rebooking) rendered successfully.');

  // Screen 9: Rides
  const scrRides = adminWindow.SCRrides();
  assert.ok(typeof scrRides === 'string' && scrRides.length > 0, 'SCRrides must render');
  console.log('[PASS] 9. SCRrides (Rides) rendered successfully.');

  // Screen 10: Drivers
  const scrFleet = adminWindow.SCRfleet();
  assert.ok(typeof scrFleet === 'string' && scrFleet.length > 0, 'SCRfleet (Drivers) must render');
  console.log('[PASS] 10. SCRfleet (Drivers) rendered successfully.');

  // Screen 11: Users
  const scrUsers = adminWindow.SCRusers();
  assert.ok(typeof scrUsers === 'string' && scrUsers.length > 0, 'SCRusers must render');
  console.log('[PASS] 11. SCRusers (Users) rendered successfully.');

  // Screen 12: The rider link
  const scrLink = adminWindow.SCRlink();
  assert.ok(typeof scrLink === 'string' && scrLink.length > 0, 'SCRlink must render');
  console.log('[PASS] 12. SCRlink (The rider link) rendered successfully.');

  // Screen 13: Zones and Pricing
  const scrZones = adminWindow.SCRzones();
  assert.ok(typeof scrZones === 'string' && scrZones.length > 0, 'SCRzones must render');
  console.log('[PASS] 13. SCRzones (Zones and Pricing) rendered successfully.');

  // Screen 14: Messages
  const scrMsgs = adminWindow.SCRmsgs2();
  assert.ok(typeof scrMsgs === 'string' && scrMsgs.length > 0, 'SCRmsgs2 must render');
  console.log('[PASS] 14. SCRmsgs2 (Messages) rendered successfully.');

  // Screen 15: Metrics
  const scrMetrics = adminWindow.SCRmetrics();
  assert.ok(typeof scrMetrics === 'string' && scrMetrics.length > 0, 'SCRmetrics must render');
  console.log('[PASS] 15. SCRmetrics (Metrics) rendered successfully.');

  // Screen 16: How this works
  const scrHelp = adminWindow.SCRhelp();
  assert.ok(typeof scrHelp === 'string' && scrHelp.length > 0, 'SCRhelp must render');
  console.log('[PASS] 16. SCRhelp (How this works) rendered successfully.');

  // Screen 17: Connect to your sheet
  const scrConn = adminWindow.SCRconn();
  assert.ok(typeof scrConn === 'string' && scrConn.length > 0, 'SCRconn must render');
  console.log('[PASS] 17. SCRconn (Connect to your sheet) rendered successfully.');

  // Screen 18: Sub-view: Waitlist (within Registrations)
  adminWindow.S.regSub = 'waitlist';
  const scrWaitlist = adminWindow.SCRregs();
  assert.ok(typeof scrWaitlist === 'string' && scrWaitlist.includes('Waitlist'), 'SCRregs waitlist sub-view must render');
  console.log('[PASS] 18. Registrations -> Waitlist sub-view rendered successfully.');

  // Screen 19: Sub-view: Payments (within New Cabs - shows direct sheet UTRs + cab UTRs, and NO Refunds UI)
  adminWindow.S.cabSub = 'pay';
  const scrPay = adminWindow.SCRcabs();
  assert.ok(typeof scrPay === 'string' && scrPay.includes('UTR_DIRECT_1') && scrPay.includes('UTR999'), 'SCRcabs Payments sub-view must show both direct sheet and cab payments');
  assert.ok(!scrPay.includes('data-cabsub="refunds"') && !scrPay.includes('data-rfdone'), 'Refunds sub-tab and controls must not render');
  console.log('[PASS] 19. New Cabs -> Payments sub-view rendered direct + cab payments with zero Refunds UI.');

  // VERIFY OPERATIONAL BUTTON ACTIONS & BACKEND PERSISTENCE CONNECTIONS
  console.log('\n--- VERIFYING OPERATIONAL BUTTON ACTIONS ---');

  // Test 20: Payment Approval Action
  return adminWindow.sheetGet('approvePayment', { ref: 'L1', utr: 'UTR999', by: 'Admin' }).then(res => {
    assert.strictEqual(res.ok, true, 'Payment approval must return ok');
    console.log('[PASS] 20. Payment approve action dispatched and accepted.');

    // Test 21: Payment Rejection Action
    return adminWindow.sheetGet('rejectPayment', { ref: 'L1', utr: 'UTR999', by: 'Admin' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'Payment rejection must return ok');
    console.log('[PASS] 21. Payment reject action dispatched and accepted.');

    // Test 22: Take Out Rider Action
    return adminWindow.sheetGet('takeOutRider', { cabId: 'CB-1', cusId: 'L1', refundRequired: false });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'takeOutRider must return ok');
    console.log('[PASS] 22. takeOutRider action dispatched and accepted.');

    // Test 23: Cab Dismissal Action
    return adminWindow.sheetGet('dismissCab', { cabId: 'CB-1', reason: 'Test dismissal' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'dismissCab must return ok');
    console.log('[PASS] 23. dismissCab action dispatched and accepted.');

    // Test 24: Handover Pool Action
    return adminWindow.sheetGet('handoverPool', { poolId: 'P1' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'handoverPool must return ok');
    console.log('[PASS] 24. handoverPool action dispatched and accepted.');

    // Test 25: Set Zone Action
    return adminWindow.sheetGet('setZone', { zone: 'Uppal', active: 'Yes', type: 'Pickup' });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'setZone must return ok');
    console.log('[PASS] 25. setZone action dispatched and accepted.');

    // Test 26: Set Price Action
    return adminWindow.sheetGet('setPrice', { homeZone: 'Uppal', officeZone: 'Hitech City', seater: 4, price: 250 });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'setPrice must return ok');
    console.log('[PASS] 26. setPrice action dispatched and accepted.');

    // Test 27: Save Allotment Action
    return adminWindow.sheetGet('saveAllotment', {
      cabId: 'CB-1',
      driverName: 'Ramesh K',
      driverPhone: '9849012345',
      vehiclePlate: 'TS08AB9999',
      cabType: 'Ertiga',
      otpMorning: '5555',
      otpEvening: '6666'
    });
  }).then(res => {
    assert.strictEqual(res.ok, true, 'saveAllotment must return ok');
    console.log('[PASS] 27. saveAllotment action dispatched and accepted.');

    // Test 28: Live Staging Config and Persistence
    assert.strictEqual(adminWindow.liveOn(), true, 'liveOn() must return true when LIVE.url and LIVE.data exist');
    adminWindow.remember();
    assert.strictEqual(adminWindow.localStorage.getItem('cp.url'), adminWindow.LIVE.url);
    assert.strictEqual(adminWindow.localStorage.getItem('cp.key'), adminWindow.LIVE.key);
    console.log('[PASS] 28. Staging connection configuration and persistence verified.');

    console.log('\n=============================================');
    console.log('ALL FRONTEND INTEGRATION TESTS PASSED!');
    console.log('=============================================');
  });
}).catch(err => {
  console.error('[FAIL] admin test failed:', err);
  process.exit(1);
});
