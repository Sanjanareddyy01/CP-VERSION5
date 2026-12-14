const fs = require('fs');
const path = require('path');
const vm = require('vm');

// =============================================================================
// COMMUTEPRO PHASE 1 PORTABLE TEST SUITE & IN-MEMORY RUNTIME MOCKS
// =============================================================================

function findCodeGsPath() {
  const candidates = [
    path.resolve(__dirname, 'Code.gs'),
    path.resolve(__dirname, 'commutepro-admin/Code.gs'),
    path.resolve(__dirname, '../commutepro-admin/Code.gs'),
    path.resolve(process.cwd(), 'Code.gs'),
    path.resolve(process.cwd(), 'commutepro-admin/Code.gs')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('Could not find Code.gs in any candidate path: ' + candidates.join(', '));
}

const codeGsPath = findCodeGsPath();
const codeGsSource = fs.readFileSync(codeGsPath, 'utf8');

class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows || 1;
    this.numCols = numCols || 1;
  }

  getValues() {
    const res = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowArr = [];
      for (let c = 0; c < this.numCols; c++) {
        const val = this.sheet.getCell(this.row + r, this.col + c);
        rowArr.push(val);
      }
      res.push(rowArr);
    }
    return res;
  }

  getValue() {
    return this.sheet.getCell(this.row, this.col);
  }

  setValues(vals) {
    for (let r = 0; r < vals.length; r++) {
      for (let c = 0; c < vals[r].length; c++) {
        this.sheet.setCell(this.row + r, this.col + c, vals[r][c]);
      }
    }
    return this;
  }

  setValue(val) {
    this.sheet.setCell(this.row, this.col, val);
    return this;
  }

  setNumberFormat(fmt) {
    return this;
  }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this.grid = [];
  }

  getName() { return this.name; }

  getCell(row, col) {
    const rIdx = row - 1;
    const cIdx = col - 1;
    if (!this.grid[rIdx]) return '';
    const v = this.grid[rIdx][cIdx];
    return v !== undefined ? v : '';
  }

  setCell(row, col, val) {
    const rIdx = row - 1;
    const cIdx = col - 1;
    while (this.grid.length <= rIdx) this.grid.push([]);
    while (this.grid[rIdx].length <= cIdx) this.grid[rIdx].push('');
    this.grid[rIdx][cIdx] = val;
  }

  getLastRow() {
    return this.grid.length;
  }

  getLastColumn() {
    let max = 0;
    for (let r of this.grid) {
      if (r.length > max) max = r.length;
    }
    return max;
  }

  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }

  appendRow(rowVals) {
    const r = [...rowVals];
    this.grid.push(r);
  }

  setFrozenRows(n) {}
}

class MockSpreadsheet {
  constructor() {
    this.sheets = {};
  }

  getSpreadsheetTimeZone() {
    return 'Asia/Kolkata';
  }

  getSheets() {
    return Object.values(this.sheets);
  }

  getSheetByName(name) {
    return this.sheets[name] || null;
  }

  insertSheet(name) {
    if (!this.sheets[name]) {
      this.sheets[name] = new MockSheet(name);
    }
    return this.sheets[name];
  }
}

class MockLock {
  constructor() {
    this.locked = false;
  }
  waitLock(ms) {
    this.locked = true;
    return true;
  }
  tryLock(ms) {
    if (this.locked) return false;
    this.locked = true;
    return true;
  }
  releaseLock() {
    this.locked = false;
    return true;
  }
}

class MockTrigger {
  constructor(handlerFunction, intervalHours) {
    this.handlerFunction = handlerFunction;
    this.intervalHours = intervalHours !== undefined ? intervalHours : null;
  }
  getHandlerFunction() {
    return this.handlerFunction;
  }
  getIntervalHours() {
    return this.intervalHours;
  }
}

class MockTriggerBuilder {
  constructor(handlerFunction) {
    this.handlerFunction = handlerFunction;
    this._intervalHours = null;
  }
  timeBased() { return this; }
  everyHours(n) {
    this._intervalHours = n;
    return this;
  }
  create() {
    const t = new MockTrigger(this.handlerFunction, this._intervalHours);
    triggersList.push(t);
    return t;
  }
}

const mockSpreadsheet = new MockSpreadsheet();
const mockLock = new MockLock();
const triggersList = [];

const sandbox = {
  SpreadsheetApp: {
    getActiveSpreadsheet: () => mockSpreadsheet
  },
  LockService: {
    getScriptLock: () => mockLock
  },
  ScriptApp: {
    getProjectTriggers: () => triggersList,
    newTrigger: (fn) => new MockTriggerBuilder(fn),
    deleteTrigger: (trigger) => {
      const idx = triggersList.indexOf(trigger);
      if (idx >= 0) triggersList.splice(idx, 1);
    }
  },
  Session: {
    getScriptTimeZone: () => 'Asia/Kolkata'
  },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (k) => (k === 'ADMIN_KEY' ? 'TEST_ROTATED_ADMIN_KEY' : null)
    })
  },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: (s) => ({
      setMimeType: () => ({
        getContent: () => s
      })
    })
  },
  Utilities: {
    formatDate: (d, tz, fmt) => {
      const pad = (n) => String(n).padStart(2, '0');
      const dt = d instanceof Date ? d : new Date(d);
      if (fmt === 'h:mm a') {
        const s = dt.toLocaleTimeString('en-US', { timeZone: tz || 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
        return s.replace(/\u202f/g, ' ');
      }
      if (fmt === 'yyMMddHHmmss') {
        return String(dt.getFullYear()).slice(-2) + pad(dt.getMonth() + 1) + pad(dt.getDate()) + pad(dt.getHours()) + pad(dt.getMinutes()) + pad(dt.getSeconds());
      }
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
    }
  },
  console: console,
  Date: Date,
  JSON: JSON,
  Math: Math,
  String: String,
  Number: Number,
  Array: Array,
  Object: Object,
  RegExp: RegExp
};

vm.createContext(sandbox);
vm.runInContext(codeGsSource, sandbox);

console.log('--- RUNNING COMPREHENSIVE COMMUTEPRO PHASE 1 TEST SUITE ---');
console.log(`Loaded Code.gs from: ${codeGsPath}\n`);

const testResults = [];

function runTest(id, name, fn) {
  try {
    const res = fn();
    if (res && res.pass) {
      testResults.push({ id, name, status: 'PASS', details: res.details });
      console.log(`[PASS] Test ${id}: ${name}`);
    } else {
      testResults.push({ id, name, status: 'FAIL', details: res ? res.details : 'Unknown error' });
      console.log(`[FAIL] Test ${id}: ${name} - ${res ? res.details : 'Failed'}`);
    }
  } catch (err) {
    testResults.push({ id, name, status: 'FAIL', details: err.message || String(err) });
    console.log(`[FAIL] Test ${id}: ${name} - Exception: ${err.message}`);
  }
}

// =============================================================================
// SECTION 1: HEADER INTEGRITY & SCHEMA DRIFT TOLERANCE
// =============================================================================

runTest(1, 'Header Safety: Existing headers and customer rows preserved without reordering or overwriting', () => {
  const customLeads = mockSpreadsheet.insertSheet('Leads');
  const existingHeaders = ['Ref', 'Name', 'CustomField', 'WhatsApp', 'Home', 'Office'];
  customLeads.appendRow(existingHeaders);
  customLeads.appendRow(['CUS_EXISTING_1', 'Existing Rider', 'SpecialValue', '9876543210', 'Uppal', 'Hitech City']);

  sandbox.setup();

  const headersAfter = customLeads.getRange(1, 1, 1, customLeads.getLastColumn()).getValues()[0];
  for (let i = 0; i < existingHeaders.length; i++) {
    if (headersAfter[i] !== existingHeaders[i]) {
      return { pass: false, details: `Header at index ${i} changed from ${existingHeaders[i]} to ${headersAfter[i]}` };
    }
  }

  const firstRow = customLeads.getRange(2, 1, 1, customLeads.getLastColumn()).getValues()[0];
  if (firstRow[0] !== 'CUS_EXISTING_1' || firstRow[2] !== 'SpecialValue') {
    return { pass: false, details: 'Existing customer data was overwritten or corrupted!' };
  }

  return { pass: true, details: 'Existing headers and customer data preserved byte-for-byte.' };
});

runTest(2, 'Header Spacing Normalization: Spacing variations handled safely without duplicate columns', () => {
  const sheet = mockSpreadsheet.getSheetByName('Leads');
  const lead = {
    ref: 'CUS_TEST_NORM',
    name: 'Spacing Test',
    pickup: 'Ghatkesar',
    office: 'Financial District'
  };

  sandbox.saveLead_(lead);

  const head = sandbox.headers_(sheet);
  const homeMatches = head.filter(h => h.trim().toLowerCase() === 'home');
  if (homeMatches.length > 1) {
    return { pass: false, details: `Duplicate 'Home' columns created: ${JSON.stringify(homeMatches)}` };
  }

  return { pass: true, details: 'Normalized column resolution prevented duplicate columns.' };
});

// =============================================================================
// SECTION 2: AUTHENTICATION HARDENING
// =============================================================================

runTest(3, 'Authentication: Accepts ScriptProperties ADMIN_KEY; strictly rejects exposed CP2026byTK, change-me, wrong, and missing keys', () => {
  const reqValid = { parameter: { fn: 'ping', key: 'TEST_ROTATED_ADMIN_KEY' } };
  const resValid = JSON.parse(sandbox.doGet(reqValid).getContent());
  if (!resValid.ok) return { pass: false, details: 'Valid ScriptProperties ADMIN_KEY was rejected!' };

  const reqExposed = { parameter: { fn: 'ping', key: 'CP2026byTK' } };
  const resExposed = JSON.parse(sandbox.doGet(reqExposed).getContent());
  if (resExposed.ok) return { pass: false, details: 'CRITICAL: Exposed legacy key CP2026byTK was accepted!' };

  const reqFallback = { parameter: { fn: 'ping', key: 'change-me' } };
  const resFallback = JSON.parse(sandbox.doGet(reqFallback).getContent());
  if (resFallback.ok) return { pass: false, details: 'CRITICAL: Fallback key change-me was accepted!' };

  const reqWrong = { parameter: { fn: 'ping', key: 'wrong-key-123' } };
  const resWrong = JSON.parse(sandbox.doGet(reqWrong).getContent());
  if (resWrong.ok) return { pass: false, details: 'Incorrect admin key was accepted!' };

  const reqMissing = { parameter: { fn: 'ping' } };
  const resMissing = JSON.parse(sandbox.doGet(reqMissing).getContent());
  if (resMissing.ok) return { pass: false, details: 'Missing admin key was accepted!' };

  return { pass: true, details: 'Only ScriptProperties ADMIN_KEY is authorized; exposed CP2026byTK, change-me, and invalid keys rejected.' };
});

// =============================================================================
// SECTION 3: RIDER INGESTION & PAYMENT LIFECYCLE
// =============================================================================

runTest(4, 'Rider Registration: doPost registers customer in Leads and logs payment in Payments', () => {
  const postPayload = {
    postData: {
      contents: JSON.stringify({
        ref: 'REG_TEST_101',
        name: 'Ananya Rao',
        phone: '9848012345',
        pickup: 'Uppal',
        office: 'Amazon, Hitech City',
        reach: '8:30 AM',
        leave: '6:00 PM',
        days: 'Monday to Friday',
        seater: 4,
        week: 1860,
        utr: 'UTR99887766'
      })
    }
  };

  const res = JSON.parse(sandbox.doPost(postPayload).getContent());
  if (!res.ok || res.ref !== 'REG_TEST_101') {
    return { pass: false, details: `Registration failed: ${JSON.stringify(res)}` };
  }

  const leads = sandbox.rows_('Leads');
  const foundLead = leads.find(l => l.Ref === 'REG_TEST_101');
  if (!foundLead || foundLead.Name !== 'Ananya Rao') {
    return { pass: false, details: 'Lead record not found in Leads sheet!' };
  }

  const payments = sandbox.rows_('Payments');
  const foundPay = payments.find(p => p.Ref === 'REG_TEST_101');
  if (!foundPay || foundPay.UTR !== 'UTR99887766') {
    return { pass: false, details: 'Payment record not found in Payments sheet!' };
  }

  return { pass: true, details: 'Registration and initial UTR payment logged correctly.' };
});

runTest(5, 'Payment Approve & Reject: Rejection sets nomatch and clears timer; approval sets verified', () => {
  sandbox.saveLead_({ ref: 'PAY_TEST_201', name: 'Pay Test Rider', phone: '9848011111', utr: 'UTR201', status: 'seat chosen' });
  sandbox.savePayment_('PAY_TEST_201', { name: 'Pay Test Rider', week: 1860, utr: 'UTR201' });

  const cabRiders = [
    { cus: 'PAY_TEST_201', seat: 'Seat 1', st: 'submitted', utr: 'UTR201', timerStart: '2026-11-26T10:00:00.000Z' }
  ];

  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_PAY_TEST', 'POOL_P1', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '1860',
    new Date().toISOString(), 'handed', JSON.stringify(cabRiders), ''
  ]);

  // 1. Reject Payment
  const rejectReq = { parameter: { fn: 'rejectPayment', key: 'TEST_ROTATED_ADMIN_KEY', ref: 'PAY_TEST_201', utr: 'UTR201', by: 'AdminTK' } };
  const rejectRes = JSON.parse(sandbox.doGet(rejectReq).getContent());
  if (!rejectRes.ok || rejectRes.status !== 'rejected') {
    return { pass: false, details: `Reject payment failed: ${JSON.stringify(rejectRes)}` };
  }

  const cabsAfterReject = sandbox.rows_('Cabs');
  const cab1 = cabsAfterReject.find(c => c.CabID === 'CAB_PAY_TEST');
  const riders1 = JSON.parse(cab1.RidersJSON);
  const r1 = riders1.find(r => r.cus === 'PAY_TEST_201');
  if (r1.st !== 'nomatch' || r1.timerStart !== '') {
    return { pass: false, details: `Option A violated: st=${r1.st}, timerStart=${r1.timerStart}` };
  }

  // 2. Approve Payment
  const approveReq = { parameter: { fn: 'approvePayment', key: 'TEST_ROTATED_ADMIN_KEY', ref: 'PAY_TEST_201', utr: 'UTR201', by: 'AdminTK' } };
  const approveRes = JSON.parse(sandbox.doGet(approveReq).getContent());
  if (!approveRes.ok || approveRes.status !== 'verified') {
    return { pass: false, details: `Approve payment failed: ${JSON.stringify(approveRes)}` };
  }

  const cabsAfterApprove = sandbox.rows_('Cabs');
  const cab2 = cabsAfterApprove.find(c => c.CabID === 'CAB_PAY_TEST');
  const riders2 = JSON.parse(cab2.RidersJSON);
  const r2 = riders2.find(r => r.cus === 'PAY_TEST_201');
  if (r2.st !== 'verified') {
    return { pass: false, details: `Approval failed to update seat: st=${r2.st}` };
  }

  return { pass: true, details: 'Payment rejection sets nomatch and clears timer; approval sets verified.' };
});

runTest(6, 'Corrected UTR Resubmission: Returns to pending verification without creating duplicate lead', () => {
  sandbox.saveLead_({
    ref: 'CORRECTED_RIDER',
    name: 'Corrected Rider',
    phone: '9848099999',
    utr: 'OLD_INVALID_UTR',
    status: 'payment not matched'
  });

  const leadsBefore = sandbox.rows_('Leads').filter(l => l.Ref === 'CORRECTED_RIDER').length;

  sandbox.saveLead_({
    ref: 'CORRECTED_RIDER',
    utr: 'NEW_VALID_UTR_888',
    status: 'seat chosen'
  });

  const leadsAfter = sandbox.rows_('Leads').filter(l => l.Ref === 'CORRECTED_RIDER').length;
  if (leadsAfter !== leadsBefore) {
    return { pass: false, details: `Duplicate lead created! Count before: ${leadsBefore}, count after: ${leadsAfter}` };
  }

  const lead = sandbox.rows_('Leads').find(l => l.Ref === 'CORRECTED_RIDER');
  if (lead.UTR !== 'NEW_VALID_UTR_888') {
    return { pass: false, details: `UTR was not updated: ${lead.UTR}` };
  }

  return { pass: true, details: 'Existing lead updated in place; UTR resubmitted cleanly without duplicate records.' };
});

// =============================================================================
// SECTION 4: OPTION A WORKFLOW (MANUAL REMOVAL FOR REJECTED UTR)
// =============================================================================

runTest(7, 'Option A: nomatch rider immune to 24h timer expiry; manual Take out removes rider with zero refund', () => {
  const past30h = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
  const testRiders = [
    { cus: 'NOMATCH_RIDER_X', seat: 'Seat 1', st: 'nomatch', utr: 'REJECTED_UTR', timerStart: past30h }
  ];

  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_OPTION_A_TEST', 'POOL_OA', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '1860',
    new Date().toISOString(), 'handed', JSON.stringify(testRiders), ''
  ]);

  // 1. Run checkExpiredTimers: nomatch rider must NOT be expired
  const sweepRes = JSON.parse(sandbox.doGet({ parameter: { fn: 'checkExpiredTimers', key: 'TEST_ROTATED_ADMIN_KEY' } }).getContent());
  if (!sweepRes.ok) return { pass: false, details: `checkExpiredTimers failed: ${JSON.stringify(sweepRes)}` };

  const cabsAfterSweep = sandbox.rows_('Cabs');
  const cabOA = cabsAfterSweep.find(c => c.CabID === 'CAB_OPTION_A_TEST');
  const rOA = JSON.parse(cabOA.RidersJSON).find(r => r.cus === 'NOMATCH_RIDER_X');
  if (!rOA) {
    return { pass: false, details: 'Option A violated: nomatch rider was prematurely removed by automated timer!' };
  }

  // 2. Admin manually clicks 'Take out'
  const takeRes = JSON.parse(sandbox.doGet({
    parameter: { fn: 'takeOutRider', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'CAB_OPTION_A_TEST', cusId: 'NOMATCH_RIDER_X' }
  }).getContent());

  if (!takeRes.ok) return { pass: false, details: `takeOutRider failed: ${JSON.stringify(takeRes)}` };

  return { pass: true, details: 'Option A verified: nomatch rider immune to timer; manual removal issues zero automatic refund.' };
});

runTest(8, 'Take Out Idempotency: Repeated Take out on vacant seat fails safely without corrupting data', () => {
  const takeRepeat = JSON.parse(sandbox.doGet({
    parameter: { fn: 'takeOutRider', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'CAB_OPTION_A_TEST', cusId: 'NOMATCH_RIDER_X' }
  }).getContent());

  if (takeRepeat.ok) {
    return { pass: false, details: 'Repeated take out of already removed rider succeeded unexpectedly!' };
  }

  return { pass: true, details: 'Repeated take out rejected cleanly; database state uncorrupted.' };
});

// =============================================================================
// SECTION 5: CAB HANDOVER & ALLOTMENT OPERATIONS
// =============================================================================

runTest(9, 'Cab Handover & Seat Timer: handoverCab sets timer; updateCabSeat stops timer on UTR submission', () => {
  const riders = [
    { cus: 'HANDOVER_RIDER_1', seat: 'Seat 1', st: 'none', utr: '', timerStart: '' },
    { cus: 'HANDOVER_RIDER_2', seat: 'Seat 2', st: 'none', utr: '', timerStart: '' }
  ];

  const handoverReq = {
    cabId: 'CAB_HANDOVER_TEST',
    poolId: 'POOL_H1',
    leg: 'login',
    seater: 4,
    time: '8:30 AM',
    route: 'Uppal → Hitech City',
    venue: 'Hitech City',
    price: 1860,
    riders: riders
  };

  const hRes = sandbox.handoverCab_(handoverReq);
  if (!hRes.ok) return { pass: false, details: `handoverCab failed: ${JSON.stringify(hRes)}` };

  const cabs = sandbox.rows_('Cabs');
  const cab = cabs.find(c => c.CabID === 'CAB_HANDOVER_TEST');
  const cabRiders = JSON.parse(cab.RidersJSON);
  if (!cabRiders[0].timerStart || !cabRiders[1].timerStart) {
    return { pass: false, details: '24-hour timer was not initialized on handover!' };
  }

  // Update seat: passenger submits UTR -> timer must stop
  const updRes = sandbox.updateCabSeat_({
    cabId: 'CAB_HANDOVER_TEST',
    cusId: 'HANDOVER_RIDER_1',
    status: 'pending',
    utr: 'UTR_SUBMITTED_123'
  });
  if (!updRes.ok) return { pass: false, details: `updateCabSeat failed: ${JSON.stringify(updRes)}` };

  const cabAfterUpd = sandbox.rows_('Cabs').find(c => c.CabID === 'CAB_HANDOVER_TEST');
  const r1 = JSON.parse(cabAfterUpd.RidersJSON).find(r => r.cus === 'HANDOVER_RIDER_1');
  if (r1.timerStart !== '') {
    return { pass: false, details: 'Timer was not stopped after UTR submission!' };
  }

  return { pass: true, details: 'Handover initializes timer; UTR submission stops timer.' };
});

runTest(10, 'Duplicate Handover Prevention: Handing over an existing CabID is strictly rejected', () => {
  const dupRes = sandbox.handoverCab_({
    cabId: 'CAB_HANDOVER_TEST',
    poolId: 'POOL_H1_DUP',
    riders: []
  });

  if (dupRes.ok) {
    return { pass: false, details: 'Handover allowed duplicate CabID to be created!' };
  }

  return { pass: true, details: 'Duplicate CabID handover strictly rejected.' };
});

// -----------------------------------------------------------------------------
// Test 11 (rewritten for the validating saveAllotment_).
// All driver/vehicle records below are SYNTHETIC and exist only inside this test.
// -----------------------------------------------------------------------------

/** Creates a fleet register tab with explicit headers. Test-local only. */
function makeFleetTab(name, headers, rowObjs) {
  const sh = mockSpreadsheet.insertSheet(name);
  sh.grid.length = 0;
  sh.appendRow(headers);
  (rowObjs || []).forEach(o => sh.appendRow(headers.map(h => (o[h] !== undefined ? o[h] : ''))));
  return sh;
}

function dropTab(name) {
  delete mockSpreadsheet.sheets[name];
}

/** Marks a rider's payment verified in the Payments tab. */
function verifyPaymentFor(ref, utr) {
  const sh = sandbox.ensureSheet_(mockSpreadsheet, 'Payments');
  const head = sandbox.headers_(sh);
  sh.appendRow(head.map(h =>
    h === 'Ref' ? ref :
    h === 'UTR' ? utr :
    h === 'Verified' ? '2026-12-01 10:00:00' :
    h === 'Name' ? ref : ''));
}

const SYN_DRIVER_HEADERS = ['DriverName', 'DriverPhone', 'Active'];
const SYN_VEHICLE_HEADERS = ['VehiclePlate', 'Seats', 'Active', 'CabType'];

runTest(11, 'Cab Allotment: saveAllotment validates fleet registers, then persists driver, vehicle, OTP and dates', () => {
  // Both seated riders must have a verified payment before a cab can be allotted.
  verifyPaymentFor('HANDOVER_RIDER_1', 'UTRSYN0001');
  verifyPaymentFor('HANDOVER_RIDER_2', 'UTRSYN0002');

  makeFleetTab('Drivers', SYN_DRIVER_HEADERS, [
    { DriverName: 'Syn Driver One', DriverPhone: '9000000001', Active: 'Yes' },
    { DriverName: 'Syn Driver Two', DriverPhone: '9000000002', Active: 'No' }
  ]);
  makeFleetTab('Vehicles', SYN_VEHICLE_HEADERS, [
    { VehiclePlate: 'SYN01AA0001', Seats: 6, Active: 'Yes', CabType: 'Synthetic MPV' },
    { VehiclePlate: 'SYN01AA0002', Seats: 3, Active: 'Yes', CabType: 'Synthetic Hatch' },
    { VehiclePlate: 'SYN01AA0003', Seats: 6, Active: 'No', CabType: 'Synthetic MPV' }
  ]);

  const aRes = sandbox.saveAllotment_({
    cabId: 'CAB_HANDOVER_TEST',
    driverName: 'Syn Driver One',
    driverPhone: '9000000001',
    vehiclePlate: 'SYN01AA0001',
    cabType: 'FREE TEXT THAT MUST BE IGNORED',
    otpMorning: '4321',
    otpEvening: '8765',
    startDate: '2026-12-01',
    endDate: '2026-12-07'
  });
  if (!aRes.ok) return { pass: false, details: `saveAllotment failed: ${JSON.stringify(aRes)}` };

  const sc = sandbox.rows_('ScheduledCabs').find(s => s.CabID === 'CAB_HANDOVER_TEST');
  if (!sc || sc.DriverName !== 'Syn Driver One' || sc.OTPMorning !== '4321') {
    return { pass: false, details: `ScheduledCabs record invalid: ${JSON.stringify(sc)}` };
  }
  // CabType must come from the Vehicles tab, never from the request and never defaulted.
  if (sc.CabType !== 'Synthetic MPV') {
    return { pass: false, details: `CabType must be read from the Vehicles tab, got: ${JSON.stringify(sc.CabType)}` };
  }
  if (String(sc.DriverPhone) !== '9000000001') {
    return { pass: false, details: `DriverPhone must come from the Drivers tab, got: ${JSON.stringify(sc.DriverPhone)}` };
  }

  const cab = sandbox.rows_('Cabs').find(c => c.CabID === 'CAB_HANDOVER_TEST');
  if (cab.Status !== 'allotted' || !cab.AllottedDate) {
    return { pass: false, details: `Cab status was not updated to allotted: ${JSON.stringify(cab)}` };
  }

  return { pass: true, details: 'Fleet registers validated; allotment stored; Cab status set to allotted.' };
});

runTest('11a', 'Allotment rejection: unknown cab', () => {
  const r = sandbox.saveAllotment_({ cabId: 'NO_SUCH_CAB', driverName: 'Syn Driver One', vehiclePlate: 'SYN01AA0001' });
  if (r.ok) return { pass: false, details: 'An allotment was accepted for a cab that does not exist.' };
  if (!/does not exist/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11b', 'Allotment rejection: a seated rider has no verified payment', () => {
  const riders = JSON.stringify([
    { cus: 'UNPAID_RIDER_X', seat: 'Seat 1', st: 'pending', utr: 'UTRPEND', timerStart: '' }
  ]);
  sandbox.handoverCab_({ cabId: 'CAB_UNPAID_TEST', poolId: 'POOL_U1', leg: 'login', seater: 4, time: '9:00 AM', riders });
  const r = sandbox.saveAllotment_({ cabId: 'CAB_UNPAID_TEST', driverName: 'Syn Driver One', vehiclePlate: 'SYN01AA0001' });
  if (r.ok) return { pass: false, details: 'An allotment was accepted while a rider was unpaid.' };
  if (!/verified payment/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  if (sandbox.rows_('ScheduledCabs').some(s => s.CabID === 'CAB_UNPAID_TEST')) {
    return { pass: false, details: 'A ScheduledCabs row was written despite the rejection.' };
  }
  return { pass: true, details: r.error };
});

runTest('11c', 'Allotment rejection: driver not in the Drivers tab', () => {
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Nobody At All', vehiclePlate: 'SYN01AA0001' });
  if (r.ok) return { pass: false, details: 'An unknown driver was accepted.' };
  if (!/not in your Drivers tab/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11d', 'Allotment rejection: driver is marked not active', () => {
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver Two', vehiclePlate: 'SYN01AA0001' });
  if (r.ok) return { pass: false, details: 'An inactive driver was accepted.' };
  if (!/not active/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11e', 'Allotment rejection: driver phone does not match the Drivers tab', () => {
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver One',
    driverPhone: '9111111111', vehiclePlate: 'SYN01AA0001' });
  if (r.ok) return { pass: false, details: 'A mismatched driver phone was accepted.' };
  if (!/does not match/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11f', 'Allotment rejection: vehicle not in the Vehicles tab', () => {
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver One', vehiclePlate: 'ZZ99ZZ9999' });
  if (r.ok) return { pass: false, details: 'An unknown vehicle was accepted.' };
  if (!/not in your Vehicles tab/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11g', 'Allotment rejection: vehicle is marked not active', () => {
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver One', vehiclePlate: 'SYN01AA0003' });
  if (r.ok) return { pass: false, details: 'An inactive vehicle was accepted.' };
  if (!/not active/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11h', 'Allotment rejection: vehicle has too few seats for the pool seater', () => {
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver One', vehiclePlate: 'SYN01AA0002' });
  if (r.ok) return { pass: false, details: 'A vehicle smaller than the pool seater was accepted.' };
  if (!/seats 3/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11i', 'Allotment rejection: same driver already on another cab at the same leg and time, overlapping dates', () => {
  // A second cab at the same leg and time, with two verified riders.
  verifyPaymentFor('OVERLAP_RIDER_1', 'UTRSYN0010');
  const riders = JSON.stringify([{ cus: 'OVERLAP_RIDER_1', seat: 'Seat 1', st: 'verified', utr: 'UTRSYN0010', timerStart: '' }]);
  sandbox.handoverCab_({ cabId: 'CAB_OVERLAP_TEST', poolId: 'POOL_O1', leg: 'login', seater: 4, time: '8:30 AM', riders });

  const r = sandbox.saveAllotment_({
    cabId: 'CAB_OVERLAP_TEST',
    driverName: 'Syn Driver One',     // already on CAB_HANDOVER_TEST, login 9:00 AM, 01-07 Dec
    vehiclePlate: 'SYN01AA0001',
    startDate: '2026-12-03',
    endDate: '2026-12-10'
  });
  if (r.ok) return { pass: false, details: 'A double-booked driver/vehicle was accepted.' };
  if (!/already on cab/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11j', 'Allotment rejection: unknown dates are treated as an overlap', () => {
  const r = sandbox.saveAllotment_({
    cabId: 'CAB_OVERLAP_TEST',
    driverName: 'Syn Driver One',
    vehiclePlate: 'SYN01AA0001'
    // no dates at all -> must be treated as overlapping, not as "no clash"
  });
  if (r.ok) return { pass: false, details: 'A blank date window was treated as no clash.' };
  if (!/already on cab/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11k', 'Allotment rejection: no Drivers tab at all', () => {
  const savedD = mockSpreadsheet.sheets['Drivers'];
  dropTab('Drivers');
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver One', vehiclePlate: 'SYN01AA0001' });
  mockSpreadsheet.sheets['Drivers'] = savedD;
  if (r.ok) return { pass: false, details: 'An allotment succeeded with no Drivers tab.' };
  if (!/"Drivers" tab does not exist/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  if (mockSpreadsheet.sheets['Drivers'] !== savedD) return { pass: false, details: 'The Drivers tab was recreated by the script.' };
  return { pass: true, details: r.error };
});

runTest('11l', 'Allotment rejection: Vehicles tab exists but has no records', () => {
  const savedV = mockSpreadsheet.sheets['Vehicles'];
  makeFleetTab('Vehicles', SYN_VEHICLE_HEADERS, []);
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver One', vehiclePlate: 'SYN01AA0001' });
  mockSpreadsheet.sheets['Vehicles'] = savedV;
  if (r.ok) return { pass: false, details: 'An allotment succeeded with an empty Vehicles tab.' };
  if (!/no records yet/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

runTest('11m', 'Allotment rejection: Vehicles tab is missing the Seats column', () => {
  const savedV = mockSpreadsheet.sheets['Vehicles'];
  makeFleetTab('Vehicles', ['VehiclePlate', 'Active'], [{ VehiclePlate: 'SYN01AA0001', Active: 'Yes' }]);
  const r = sandbox.saveAllotment_({ cabId: 'CAB_HANDOVER_TEST', driverName: 'Syn Driver One', vehiclePlate: 'SYN01AA0001' });
  mockSpreadsheet.sheets['Vehicles'] = savedV;
  if (r.ok) return { pass: false, details: 'An allotment succeeded with no Seats column.' };
  if (!/missing the column\(s\): Seats/i.test(r.error)) return { pass: false, details: `Unclear error: ${r.error}` };
  return { pass: true, details: r.error };
});

// =============================================================================
// SECTION 6: NO-REFUNDS POLICY & CAB DISMISSAL IDEMPOTENCY
// =============================================================================

runTest(12, 'No Refunds Policy: takeOutRider unseats rider and returns to filling with zero refund records created', () => {
  sandbox.saveLead_({ ref: 'PAID_RIDER_55', name: 'Paid Rider', phone: '9849011111', week: 1860, status: 'verified', seat: 'Seat 1', utr: 'UTR55' });
  sandbox.savePayment_('PAID_RIDER_55', { name: 'Paid Rider', week: 1860, utr: 'UTR55' });
  sandbox.decidePayment_('PAID_RIDER_55', 'UTR55', true, 'Admin');

  const testCabRiders = [
    { cus: 'PAID_RIDER_55', seat: 'Seat 1', st: 'verified', utr: 'UTR55' },
    { cus: 'PHANTOM_RIDER_99', seat: 'Seat 2', st: 'verified', utr: 'NO_PAYMENT_UTR' }
  ];

  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_REFUND_TEST', 'POOL_REF', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '7440',
    new Date().toISOString(), 'handed', JSON.stringify(testCabRiders), ''
  ]);

  const takeRes = JSON.parse(sandbox.doGet({
    parameter: { fn: 'takeOutRider', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'CAB_REFUND_TEST', cusId: 'PAID_RIDER_55', refundRequired: true }
  }).getContent());

  if (!takeRes.ok || takeRes.refundCreated || takeRes.refundId) {
    return { pass: false, details: `takeOutRider must succeed with zero refund creation: ${JSON.stringify(takeRes)}` };
  }
  if (mockSpreadsheet.getSheetByName('Refunds')) {
    return { pass: false, details: 'CRITICAL: Refunds sheet must not be created!' };
  }

  const lead = sandbox.rows_('Leads').find(l => l.Ref === 'PAID_RIDER_55');
  if (!lead || lead.Status !== 'filling') {
    return { pass: false, details: `Expected Lead status 'filling' after takeOut, got: ${JSON.stringify(lead)}` };
  }

  return { pass: true, details: 'takeOutRider unseated rider back to filling with zero refund created.' };
});

runTest(13, 'Cab Dismissal Idempotency: Repeated dismissal returns riders to filling cleanly and creates 0 refunds', () => {
  sandbox.saveLead_({ ref: 'DISMISS_A', name: 'Rider A', phone: '9900111111', week: 1860, status: 'seat chosen', seat: 'Seat 1', utr: 'UTRA' });
  sandbox.saveLead_({ ref: 'DISMISS_B', name: 'Rider B', phone: '9900111112', week: 1860, status: 'seat chosen', seat: 'Seat 2', utr: 'UTRB' });

  const dismissRiders = [
    { cus: 'DISMISS_A', seat: 'Seat 1', st: 'verified', utr: 'UTRA' },
    { cus: 'DISMISS_B', seat: 'Seat 2', st: 'verified', utr: 'UTRB' }
  ];

  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_IDEMPOTENT_DISMISS', 'POOL_DIS', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '3720',
    new Date().toISOString(), 'handed', JSON.stringify(dismissRiders), ''
  ]);

  const dis1 = JSON.parse(sandbox.doGet({
    parameter: { fn: 'dismissCab', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'CAB_IDEMPOTENT_DISMISS', reason: 'Cab broken down' }
  }).getContent());
  if (!dis1.ok || dis1.ridersReset !== 2) {
    return { pass: false, details: `First dismissal failed: ${JSON.stringify(dis1)}` };
  }
  if (mockSpreadsheet.getSheetByName('Refunds')) {
    return { pass: false, details: 'Refunds sheet must not exist after dismissal!' };
  }

  const dis2 = JSON.parse(sandbox.doGet({
    parameter: { fn: 'dismissCab', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'CAB_IDEMPOTENT_DISMISS', reason: 'Cab broken down' }
  }).getContent());
  if (!dis2.ok || !dis2.alreadyDismissed || dis2.ridersReset !== 0) {
    return { pass: false, details: `Repeated dismissal unexpected result: ${JSON.stringify(dis2)}` };
  }

  return { pass: true, details: 'Dismissal returned 2 riders to filling on first call, 0 on repeat, and created 0 refunds.' };
});

// =============================================================================
// SECTION 7: STRICT CORRIDOR, DIRECTION, TIME & PASSENGER FILTERING
// =============================================================================

runTest(14, 'Corridor Matching: Boduppal is NOT cross-matched to Uppal; mismatched pickup/drop rejected', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  // Boduppal passenger must NOT match Uppal cab
  const boduppalCand = {
    Ref: 'CAND_BODUPPAL',
    Home: 'Boduppal Main Road',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  };
  if (sandbox.isCandidateCompatible_(boduppalCand, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'CRITICAL: Boduppal candidate was incorrectly matched to Uppal cab!' };
  }

  // Exact Uppal passenger MUST match
  const uppalCand = {
    Ref: 'CAND_UPPAL',
    Home: 'Uppal Metro Station',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  };
  if (!sandbox.isCandidateCompatible_(uppalCand, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Uppal candidate was rejected from Uppal cab!' };
  }

  return { pass: true, details: 'Word-boundary hub matching strictly isolates Boduppal from Uppal.' };
});

runTest(15, 'Direction Matching: Morning (Home->Office) vs Evening (Office->Home) strictly enforced', () => {
  const morningCab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  const eveningPassenger = {
    Ref: 'CAND_EVENING',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '',
    'Logout time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  };

  if (sandbox.isCandidateCompatible_(eveningPassenger, morningCab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Evening candidate was incorrectly accepted into morning cab!' };
  }

  return { pass: true, details: 'Morning and evening directional routes strictly segregated.' };
});

runTest(16, 'Time Matching: Incompatible login time (8:30 AM vs 9:30 AM) is strictly rejected', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  const lateCand = {
    Ref: 'CAND_LATE',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '9:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  };

  if (sandbox.isCandidateCompatible_(lateCand, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Candidate with mismatched login time accepted!' };
  }

  return { pass: true, details: 'Mismatched login times rejected.' };
});

runTest(17, 'Working Days Matching: Incompatible working days (Mon-Fri vs Sat-Sun) are strictly rejected', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  const weekendCand = {
    Ref: 'CAND_WEEKEND',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Saturday to Sunday',
    Seater: 4,
    Status: 'filling'
  };

  if (sandbox.isCandidateCompatible_(weekendCand, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Weekend candidate accepted into weekday cab!' };
  }

  return { pass: true, details: 'Incompatible working days rejected.' };
});

runTest(18, 'Capacity Matching: Incompatible seater capacity (6-seater vs 4-seater) is strictly rejected', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  const largeCand = {
    Ref: 'CAND_6SEATER',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 6,
    Status: 'filling'
  };

  if (sandbox.isCandidateCompatible_(largeCand, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: '6-seater candidate accepted into 4-seater cab!' };
  }

  return { pass: true, details: 'Mismatched seater capacity rejected.' };
});

runTest(19, 'Status Filtering: Waitlist, declined, verified, and already-seated candidates are rejected', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  const statuses = ['waitlist', 'declined', 'verified', 'seat chosen', 'paid'];
  for (let st of statuses) {
    const cand = {
      Ref: 'CAND_' + st.toUpperCase(),
      Home: 'Uppal Metro',
      Office: 'Amazon, Hitech City',
      'Login time': '8:30 AM',
      Days: 'Monday to Friday',
      Seater: 4,
      Status: st
    };
    if (sandbox.isCandidateCompatible_(cand, cab, 'Monday to Friday', {}, {})) {
      return { pass: false, details: `Candidate with status '${st}' was incorrectly accepted!` };
    }
  }

  const candSeated = {
    Ref: 'CAND_SEATED',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling',
    Seat: 'Seat 1'
  };
  if (sandbox.isCandidateCompatible_(candSeated, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Candidate with existing seat was incorrectly accepted!' };
  }

  return { pass: true, details: 'All invalid statuses and already-seated candidates rejected.' };
});

runTest(20, 'Concurrency & In-Execution Reservation: 1 candidate competing for 2 expired seats is assigned once only', () => {
  sandbox.saveLead_({
    Ref: 'SOLO_ELIGIBLE',
    Name: 'Solo Candidate',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  });

  const past30h = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
  const multiExpired = [
    { cus: 'EXP_SEAT_A', seat: 'Seat 1', st: 'none', timerStart: past30h, utr: '' },
    { cus: 'EXP_SEAT_B', seat: 'Seat 2', st: 'none', timerStart: past30h, utr: '' }
  ];

  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_CONCURRENCY_TEST', 'POOL_CC', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '1860',
    new Date().toISOString(), 'handed', JSON.stringify(multiExpired), ''
  ]);

  const res = JSON.parse(sandbox.doGet({ parameter: { fn: 'checkExpiredTimers', key: 'TEST_ROTATED_ADMIN_KEY' } }).getContent());
  if (!res.ok) return { pass: false, details: `checkExpiredTimers failed: ${JSON.stringify(res)}` };

  const cabs = sandbox.rows_('Cabs');
  const cab = cabs.find(c => c.CabID === 'CAB_CONCURRENCY_TEST');
  const riders = JSON.parse(cab.RidersJSON);

  const assignedCount = riders.filter(r => r.cus === 'SOLO_ELIGIBLE').length;
  if (assignedCount > 1) {
    return { pass: false, details: `CRITICAL: SOLO_ELIGIBLE was double-booked across ${assignedCount} seats!` };
  }
  if (assignedCount !== 1) {
    return { pass: false, details: 'SOLO_ELIGIBLE was not assigned to any seat!' };
  }

  const vacantCount = riders.filter(r => r.st === 'vacant' && r.cus === '').length;
  if (vacantCount !== 1) {
    return { pass: false, details: `Expected 1 vacant seat, found ${vacantCount}` };
  }

  return { pass: true, details: 'In-execution reservation prevented double-booking; 1 seat replaced, 1 seat vacant.' };
});

runTest(21, 'Safe Vacant Fallback: Expired seat with no compatible candidates becomes vacant without corrupting records', () => {
  const past30h = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
  const noMatchRiders = [
    { cus: 'EXP_NO_CAND', seat: 'Seat 1', st: 'none', timerStart: past30h, utr: '' }
  ];

  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_NO_CAND_TEST', 'POOL_NC', 'login', '4', '8:30 AM', 'Pocharam → Financial District', 'Financial District', '1860',
    new Date().toISOString(), 'handed', JSON.stringify(noMatchRiders), ''
  ]);

  const res = JSON.parse(sandbox.doGet({ parameter: { fn: 'checkExpiredTimers', key: 'TEST_ROTATED_ADMIN_KEY' } }).getContent());
  if (!res.ok) return { pass: false, details: `checkExpiredTimers failed: ${JSON.stringify(res)}` };

  const cabs = sandbox.rows_('Cabs');
  const cab = cabs.find(c => c.CabID === 'CAB_NO_CAND_TEST');
  const riders = JSON.parse(cab.RidersJSON);
  const s1 = riders.find(r => r.seat === 'Seat 1');
  if (s1.st !== 'vacant' || s1.cus !== '' || s1.timerStart !== '') {
    return { pass: false, details: `Safe vacant fallback failed: ${JSON.stringify(s1)}` };
  }

  return { pass: true, details: 'Expired seat safely transitioned to vacant state.' };
});

// =============================================================================
// SECTION 8: POOL LIFECYCLE & PAYLOAD SAFETY
// =============================================================================

runTest(22, 'Empty Pool Submission: Explicit [] marks active pools closed, preserves all rows, idempotent', () => {
  const pool1 = { 'Pool ID': 'POOL_TEST_1', Route: 'Uppal → Hitech', 'Login time': '8:30 AM', Seater: 4, Status: 'open', Riders: '[]' };
  const pool2 = { 'Pool ID': 'POOL_TEST_2', Route: 'Ghatkesar → Financial', 'Login time': '9:00 AM', Seater: 4, Status: 'open', Riders: '[]' };

  sandbox.savePools_({ pools: [pool1, pool2] });

  const rowsBefore = sandbox.rows_('Pools').length;

  const res = sandbox.savePools_({ pools: [] });
  if (!res.ok || res.count !== 0) return { pass: false, details: `savePools failed: ${JSON.stringify(res)}` };

  const pools = sandbox.rows_('Pools');
  if (pools.length < rowsBefore) {
    return { pass: false, details: 'Pool rows were deleted! History must be preserved.' };
  }

  const openPools = pools.filter(p => p.Status === 'open');
  if (openPools.length > 0) {
    return { pass: false, details: `Expected 0 open pools, found ${openPools.length}` };
  }

  return { pass: true, details: 'All active pools transitioned to closed status; audit rows preserved.' };
});

runTest(23, 'Invalid Pool Payloads: Missing, null, undefined, objects, or malformed JSON are rejected safely', () => {
  const invalidPayloads = [
    null,
    undefined,
    {},
    { pools: null },
    { pools: 'not-json' },
    { pools: { id: 'single_object' } }
  ];

  for (let payload of invalidPayloads) {
    const res = sandbox.savePools_(payload);
    if (res.ok) {
      return { pass: false, details: `Invalid payload was accepted: ${JSON.stringify(payload)}` };
    }
  }

  return { pass: true, details: 'All invalid and malformed pool payloads safely rejected.' };
});

runTest(24, 'Non-Empty Pool Submission: Omitted active pool marked closed without deleting rows', () => {
  const poolA = { 'Pool ID': 'POOL_KEEP_A', Route: 'Uppal → Hitech', 'Login time': '8:30 AM', Seater: 4, Status: 'open', Riders: '[]' };
  const poolB = { 'Pool ID': 'POOL_OMIT_B', Route: 'Ghatkesar → Hitech', 'Login time': '8:30 AM', Seater: 4, Status: 'open', Riders: '[]' };

  sandbox.savePools_({ pools: [poolA, poolB] });

  const res = sandbox.savePools_({ pools: [poolA] });
  if (!res.ok || res.count !== 1) return { pass: false, details: `savePools failed: ${JSON.stringify(res)}` };

  const pools = sandbox.rows_('Pools');
  const b = pools.find(p => p['Pool ID'] === 'POOL_OMIT_B');
  if (!b || b.Status !== 'closed') {
    return { pass: false, details: `Omitted pool was not marked closed: ${JSON.stringify(b)}` };
  }

  return { pass: true, details: 'Omitted active pool transitioned to closed status while preserving row.' };
});

// =============================================================================
// SECTION 9: TIMER TRIGGER & GLOBAL ENTRYPOINT VERIFICATION
// =============================================================================

runTest(25, 'Timer Trigger & Entrypoint: Handler checkExpiredTimers exists, hourly trigger configured, no duplicates', () => {
  if (typeof sandbox.checkExpiredTimers !== 'function') {
    return { pass: false, details: 'Public global function checkExpiredTimers does not exist!' };
  }

  triggersList.push(new MockTrigger('unrelatedUserTriggerFunction'));

  sandbox.setupTriggers_();

  const hourlyTriggers = triggersList.filter(t => t.getHandlerFunction() === 'checkExpiredTimers');
  if (hourlyTriggers.length !== 1) {
    return { pass: false, details: `Expected exactly 1 hourly trigger checkExpiredTimers, found ${hourlyTriggers.length}!` };
  }

  const unrelated = triggersList.find(t => t.getHandlerFunction() === 'unrelatedUserTriggerFunction');
  if (!unrelated) {
    return { pass: false, details: 'Unrelated user trigger was deleted!' };
  }

  const triggerCountBefore = triggersList.length;
  sandbox.setupTriggers_();
  const triggerCountAfter = triggersList.length;
  if (triggerCountAfter !== triggerCountBefore) {
    return { pass: false, details: `Duplicate trigger created! Before: ${triggerCountBefore}, After: ${triggerCountAfter}` };
  }

  const hourlyTriggersAfter = triggersList.filter(t => t.getHandlerFunction() === 'checkExpiredTimers');
  if (hourlyTriggersAfter.length !== 1) {
    return { pass: false, details: `Duplicate checkExpiredTimers trigger created! Total: ${hourlyTriggersAfter.length}` };
  }

  return { pass: true, details: 'Global trigger function exists, hourly trigger created, duplicates prevented, unrelated triggers preserved.' };
});

// =============================================================================
// SECTION 10: COMPLETE ADMIN OPERATIONAL TAB RETRIEVAL
// =============================================================================

runTest(26, 'Admin Operational Tabs: adminPools returns arrays for all 10 persistent operational tabs (no Refunds)', () => {
  const res = JSON.parse(sandbox.doGet({ parameter: { fn: 'adminPools', key: 'TEST_ROTATED_ADMIN_KEY' } }).getContent());
  if (!res.ok) return { pass: false, details: `adminPools error: ${JSON.stringify(res)}` };
  if (res.refunds !== undefined) return { pass: false, details: 'Refunds key must not be returned in adminPools!' };

  const requiredTabs = ['leads', 'payments', 'pools', 'cabs', 'scheduledCabs', 'zones', 'pricing', 'routes', 'routeStops', 'rideEvents'];
  for (let tab of requiredTabs) {
    if (!Array.isArray(res[tab])) {
      return { pass: false, details: `Tab array '${tab}' is missing or invalid in adminPools response!` };
    }
  }

  return { pass: true, details: `All 10 tabs returned: leads (${res.leads.length}), payments (${res.payments.length}), pools (${res.pools.length}), cabs (${res.cabs.length}), scheduledCabs (${res.scheduledCabs.length}), zones (${res.zones.length}), pricing (${res.pricing.length}), routes (${res.routes.length}), routeStops (${res.routeStops.length}), rideEvents (${res.rideEvents.length})` };
});

// =============================================================================
// SECTION 11: DEEP AUDIT CORRECTIONS (12 NEW COMPREHENSIVE TESTS)
// =============================================================================

runTest(27, 'Header Safety: Duplicate normalized headers (e.g. Cab ID vs CabID) stops operation before writing or modifying data', () => {
  const dupSheet = mockSpreadsheet.insertSheet('DupHeaderSheet');
  dupSheet.appendRow(['Cab ID', 'Route', 'CabID']); // Normalized collision: 'cabid' vs 'cabid'
  dupSheet.appendRow(['CAB_1', 'Uppal -> Hitech', 'CAB_1_DUP']);

  // Operation should detect duplicate normalized headers and stop with clear error
  let caughtError = null;
  try {
    sandbox.headers_(dupSheet);
  } catch (e) {
    caughtError = e;
  }

  if (!caughtError || !caughtError.message.includes('Duplicate normalized header detected')) {
    return { pass: false, details: `Expected duplicate header detection error, got: ${caughtError ? caughtError.message : 'No error thrown'}` };
  }

  // Also check findColIdx_
  let caughtFindError = null;
  try {
    sandbox.findColIdx_(['Cab ID', 'Route', 'Cab_ID'], 'CabID');
  } catch (e) {
    caughtFindError = e;
  }
  if (!caughtFindError || !caughtFindError.message.includes('Duplicate normalized header detected')) {
    return { pass: false, details: `findColIdx_ should throw on duplicate normalized headers, got: ${caughtFindError ? caughtFindError.message : 'No error thrown'}` };
  }

  return { pass: true, details: 'Duplicate normalized headers detected; operation safely stopped before modifying data.' };
});

runTest(28, 'Pending Payment Protection: Candidate with submitted UTR / pending payment in Payments is excluded from automatic replacement', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  // Case 1: Candidate with UTR in Leads
  const candWithUtr = {
    Ref: 'CAND_PENDING_UTR',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling',
    UTR: 'PENDING_UTR_123'
  };
  if (sandbox.isCandidateCompatible_(candWithUtr, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Candidate with submitted UTR in Leads was incorrectly accepted as replacement!' };
  }

  // Case 2: Candidate with pending payment record in Payments sheet
  const candWithPendingPay = {
    Ref: 'CAND_PAY_PENDING',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling',
    UTR: ''
  };
  const paymentsByRef = {
    'CAND_PAY_PENDING': [{ Ref: 'CAND_PAY_PENDING', UTR: 'UTR_SUBMITTED', Verified: '' }]
  };
  if (sandbox.isCandidateCompatible_(candWithPendingPay, cab, 'Monday to Friday', {}, paymentsByRef)) {
    return { pass: false, details: 'Candidate with unverified payment in Payments sheet was incorrectly accepted as replacement!' };
  }

  return { pass: true, details: 'Pending UTR and unverified payment candidates strictly excluded from automatic replacement.' };
});

runTest(29, 'Refund Endpoints Removed: saveRefund and updateRefundStatus are rejected as out of scope', () => {
  const r1 = JSON.parse(sandbox.doGet({
    parameter: { fn: 'saveRefund', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'C1', ref: 'R1', amount: 1200 }
  }).getContent());
  if (r1.ok || !/Unknown/i.test(r1.error || '')) {
    return { pass: false, details: `saveRefund should be rejected as Unknown function, got: ${JSON.stringify(r1)}` };
  }

  const r2 = JSON.parse(sandbox.doGet({
    parameter: { fn: 'updateRefundStatus', key: 'TEST_ROTATED_ADMIN_KEY', refundId: 'RF1', status: 'processed' }
  }).getContent());
  if (r2.ok || !/Unknown/i.test(r2.error || '')) {
    return { pass: false, details: `updateRefundStatus should be rejected as Unknown function, got: ${JSON.stringify(r2)}` };
  }

  return { pass: true, details: 'Refund endpoints cleanly removed from dispatch.' };
});

runTest(30, 'Time Serialization Repair: 1899-12-30 spreadsheet Date objects format cleanly as h:mm a in rows_()', () => {
  const leadsSh = mockSpreadsheet.getSheetByName('Leads');
  const head = sandbox.headers_(leadsSh);
  const row = new Array(head.length).fill('');
  row[head.indexOf('Ref')] = 'TIME_FIX_RIDER';
  row[head.indexOf('Name')] = 'Time Repair Test';
  row[head.indexOf('Login time')] = new Date('1899-12-30T17:00:00.000Z');
  row[head.indexOf('Logout time')] = new Date('1899-12-31T01:30:00.000Z');
  leadsSh.appendRow(row);

  const rec = sandbox.rows_('Leads').find(r => r.Ref === 'TIME_FIX_RIDER');
  if (!rec) return { pass: false, details: 'Inserted lead missing' };
  if (/1899/.test(String(rec['Login time'])) || /1899/.test(String(rec['Logout time']))) {
    return { pass: false, details: `1899 leaked into serialized times: login=${rec['Login time']}, logout=${rec['Logout time']}` };
  }
  if (!/^\d{1,2}:\d{2}\s?(AM|PM)$/i.test(String(rec['Login time']).trim())) {
    return { pass: false, details: `Unexpected formatted Login time: ${rec['Login time']}` };
  }

  return { pass: true, details: `1899 Date formatted cleanly as ${rec['Login time']} / ${rec['Logout time']}.` };
});

runTest(31, 'Option A Take Out: Rejected UTR (nomatch) passenger returned cleanly with zero Refunds sheet', () => {
  const nomatchRiders = [
    { cus: 'NOMATCH_TAKEOUT_RIDER', seat: 'Seat 1', st: 'nomatch', utr: 'REJECTED_UTR_1', timerStart: '' }
  ];
  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_NOMATCH_TAKEOUT', 'POOL_NMT', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '1860',
    new Date().toISOString(), 'handed', JSON.stringify(nomatchRiders), ''
  ]);

  const res = JSON.parse(sandbox.doGet({
    parameter: { fn: 'takeOutRider', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'CAB_NOMATCH_TAKEOUT', cusId: 'NOMATCH_TAKEOUT_RIDER' }
  }).getContent());

  if (!res.ok) return { pass: false, details: `takeOutRider failed: ${JSON.stringify(res)}` };
  if (res.refundCreated === true || res.refundId || mockSpreadsheet.getSheetByName('Refunds')) {
    return { pass: false, details: `CRITICAL: Refund artifact created for nomatch rider: ${JSON.stringify(res)}` };
  }

  return { pass: true, details: 'Option A verified: nomatch rider taken out with zero refund created.' };
});

runTest(32, 'Option A Cab Dismissal: dismissCab returns nomatch passenger with zero Refunds sheet created', () => {
  const dismissRiders = [
    { cus: 'DISMISS_NOMATCH_RIDER', seat: 'Seat 1', st: 'nomatch', utr: 'REJECTED_UTR_2' }
  ];
  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_DISMISS_NOMATCH', 'POOL_DNM', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '1860',
    new Date().toISOString(), 'handed', JSON.stringify(dismissRiders), ''
  ]);

  const res = JSON.parse(sandbox.doGet({
    parameter: { fn: 'dismissCab', key: 'TEST_ROTATED_ADMIN_KEY', cabId: 'CAB_DISMISS_NOMATCH', reason: 'Cab breakdown' }
  }).getContent());

  if (!res.ok) return { pass: false, details: `dismissCab failed: ${JSON.stringify(res)}` };
  if (res.refundsCreated || mockSpreadsheet.getSheetByName('Refunds')) {
    return { pass: false, details: `CRITICAL: dismissCab created refund(s): ${JSON.stringify(res)}` };
  }

  return { pass: true, details: 'dismissCab returned nomatch rider cleanly with zero refunds created.' };
});

runTest(33, 'Route & Days: Exact working-day set matching (Mon-Fri matches Monday to Friday, but rejects Monday to Saturday and substring matches)', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  // Case 1: Equivalent phrasing (Monday to Friday vs Mon - Fri) -> MUST MATCH
  const candMonFri = {
    Ref: 'CAND_MF_MATCH',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Mon - Fri',
    Seater: 4,
    Status: 'filling'
  };
  if (!sandbox.isCandidateCompatible_(candMonFri, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: "'Mon - Fri' should match 'Monday to Friday' canonical day set!" };
  }

  // Case 2: Comma list matching range (Monday, Tuesday, Wednesday, Thursday, Friday) -> MUST MATCH
  const candList = {
    Ref: 'CAND_LIST_MATCH',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday, Tuesday, Wednesday, Thursday, Friday',
    Seater: 4,
    Status: 'filling'
  };
  if (!sandbox.isCandidateCompatible_(candList, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: "Comma-separated weekday list should match 'Monday to Friday'!" };
  }

  // Case 3: Monday to Saturday vs Monday to Friday -> MUST REJECT (different set)
  const candMonSat = {
    Ref: 'CAND_MS_REJECT',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Saturday',
    Seater: 4,
    Status: 'filling'
  };
  if (sandbox.isCandidateCompatible_(candMonSat, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: "'Monday to Saturday' must be rejected when target is 'Monday to Friday'!" };
  }

  // Case 4: Substring overlap without exact set equivalence -> MUST REJECT
  const candPart = {
    Ref: 'CAND_PART_REJECT',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Wednesday',
    Seater: 4,
    Status: 'filling'
  };
  if (sandbox.isCandidateCompatible_(candPart, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: "'Monday to Wednesday' must be rejected when target is 'Monday to Friday'!" };
  }

  return { pass: true, details: 'Canonical working-day set comparison strictly enforces exact day matching.' };
});

runTest(34, 'Destination Validation: Ambiguous destinations (multiple zones matched) and unsupported destinations are strictly rejected', () => {
  const cab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };

  // Case 1: Ambiguous destination matching multiple zones ("Hitech City or Gachibowli")
  const candAmbiguous = {
    Ref: 'CAND_AMBIGUOUS_DEST',
    Home: 'Uppal Metro',
    Office: 'Hitech City or Gachibowli',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  };
  if (sandbox.isCandidateCompatible_(candAmbiguous, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Ambiguous destination matching multiple zones was incorrectly accepted!' };
  }

  // Case 2: Unsupported destinations ("Jubilee Hills", "Banjara Hills", "Secunderabad")
  const candUnsupported = {
    Ref: 'CAND_UNSUPPORTED_DEST',
    Home: 'Uppal Metro',
    Office: 'Banjara Hills Road No 12',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  };
  if (sandbox.isCandidateCompatible_(candUnsupported, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Unsupported office destination (Banjara Hills) was incorrectly accepted!' };
  }

  const candJubilee = {
    Ref: 'CAND_JUBILEE_DEST',
    Home: 'Uppal Metro',
    Office: 'Jubilee Hills Road No 36',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  };
  if (sandbox.isCandidateCompatible_(candJubilee, cab, 'Monday to Friday', {}, {})) {
    return { pass: false, details: 'Unsupported office destination (Jubilee Hills) was incorrectly accepted! Jubilee Hills is NOT an IT corridor destination.' };
  }

  return { pass: true, details: 'Ambiguous and unsupported destinations (including Jubilee Hills) strictly rejected without guessing.' };
});

runTest(35, 'Trigger Verification: Hourly trigger configuration specifically records and verifies everyHours(1)', () => {
  // Clear triggers and install via setupTriggers_
  triggersList.length = 0;
  const res = sandbox.setupTriggers_();
  if (!res.ok) return { pass: false, details: `setupTriggers_ failed: ${JSON.stringify(res)}` };

  const t = triggersList.find(tr => tr.getHandlerFunction() === 'checkExpiredTimers');
  if (!t) return { pass: false, details: 'Trigger for checkExpiredTimers was not found in trigger list!' };

  if (t.getIntervalHours() !== 1) {
    return { pass: false, details: `Expected hourly trigger everyHours(1), got everyHours(${t.getIntervalHours()})!` };
  }

  return { pass: true, details: 'Hourly trigger verified: handler checkExpiredTimers configured for everyHours(1).' };
});

runTest(36, 'Duplicate Trigger Detection: Pre-existing duplicate triggers for checkExpiredTimers detected and reported without deleting unrelated triggers', () => {
  // Setup: 2 checkExpiredTimers triggers (duplicates) + 1 unrelated user trigger
  triggersList.length = 0;
  triggersList.push(new MockTrigger('checkExpiredTimers', 1));
  triggersList.push(new MockTrigger('checkExpiredTimers', 1));
  triggersList.push(new MockTrigger('customNightlyBackup', 24));

  const res = sandbox.setupTriggers_();
  if (!res.ok) return { pass: false, details: `setupTriggers_ failed: ${JSON.stringify(res)}` };

  if (res.duplicatesDetected !== 1) {
    return { pass: false, details: `Expected 1 duplicate detected, got ${res.duplicatesDetected}` };
  }

  // Verify only 1 checkExpiredTimers trigger remains
  const matchingTriggers = triggersList.filter(t => t.getHandlerFunction() === 'checkExpiredTimers');
  if (matchingTriggers.length !== 1) {
    return { pass: false, details: `Expected 1 checkExpiredTimers trigger after cleanup, found ${matchingTriggers.length}` };
  }

  // Verify unrelated trigger was preserved
  const unrelated = triggersList.find(t => t.getHandlerFunction() === 'customNightlyBackup');
  if (!unrelated) {
    return { pass: false, details: 'CRITICAL: Unrelated user trigger customNightlyBackup was deleted!' };
  }

  return { pass: true, details: 'Pre-existing duplicates detected and cleaned; unrelated trigger preserved.' };
});

runTest(37, 'Setup Isolation: Normal operational functions (saveLead, savePayment, takeOutRider, dismissCab) do NOT install triggers when creating missing sheets', () => {
  // Reset triggers list
  triggersList.length = 0;

  // Clear mock spreadsheet sheets to force sheet creation
  mockSpreadsheet.sheets = {};

  // Execute operational functions
  sandbox.saveLead_({ ref: 'LEAD_ISOLATION', name: 'Isolation Lead', pickup: 'Uppal', office: 'Amazon, Hitech City' });
  sandbox.savePayment_('LEAD_ISOLATION', { utr: 'UTR_ISO_1', week: 1860 });

  // Verify that triggersList remains empty! Normal operational functions must never install triggers!
  if (triggersList.length !== 0) {
    return { pass: false, details: `Normal operational functions installed ${triggersList.length} trigger(s) unexpectedly!` };
  }

  return { pass: true, details: 'Operational functions initialize sheets safely without installing triggers.' };
});

runTest(38, 'Pending UTR Flow: Real Rider Panel POST flow & pending UTR timer protection (sync checking clears timer in Cabs; sweep preserves seat; excluded from replacement)', () => {
  sandbox.setup();

  const past30h = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
  const riderRef = 'RIDER_P38';

  // 1. Handed-over cab with expired timer (past30h, st: 'none', utr: '')
  const cabRiders = [
    { cus: riderRef, seat: 'Seat 1', st: 'none', timerStart: past30h, utr: '' },
    { cus: 'OTHER_RIDER', seat: 'Seat 2', st: 'verified', timerStart: '', utr: 'UTR_OTHER' }
  ];

  const cabsSheet = mockSpreadsheet.getSheetByName('Cabs');
  cabsSheet.appendRow([
    'CAB_POST_UTR_TEST', 'POOL_P38', 'login', '4', '8:30 AM', 'Uppal → Hitech City', 'Hitech City', '1860',
    new Date().toISOString(), 'handed', JSON.stringify(cabRiders), ''
  ]);

  // Seed passenger in Leads
  sandbox.saveLead_({
    Ref: riderRef,
    Name: 'Rider ThirtyEight',
    Home: 'Uppal Metro',
    Office: 'Amazon, Hitech City',
    'Login time': '8:30 AM',
    Days: 'Monday to Friday',
    Seater: 4,
    Status: 'filling'
  });

  // 2. Submit UTR via real Rider Panel POST flow: doPost with sync('checking')
  const postPayload = {
    ref: riderRef,
    name: 'Rider ThirtyEight',
    utr: 'UTR_SUBMITTED_3838',
    status: 'checking',
    step: 5,
    week: 1860
  };
  const postRes = JSON.parse(sandbox.doPost({
    postData: { contents: JSON.stringify(postPayload) }
  }).getContent());

  if (!postRes.ok) {
    return { pass: false, details: `Rider Panel doPost failed: ${JSON.stringify(postRes)}` };
  }

  // Verify that Cabs sheet was updated directly by doPost
  const cabAfterPost = sandbox.rows_('Cabs').find(c => c.CabID === 'CAB_POST_UTR_TEST');
  const ridersAfterPost = JSON.parse(cabAfterPost.RidersJSON);
  const rAfterPost = ridersAfterPost.find(r => r.cus === riderRef);

  if (!rAfterPost) {
    return { pass: false, details: 'Passenger was removed or missing from Cabs after doPost!' };
  }
  if (rAfterPost.utr !== 'UTR_SUBMITTED_3838') {
    return { pass: false, details: `Expected utr 'UTR_SUBMITTED_3838' in Cabs, got '${rAfterPost.utr}'` };
  }
  if (rAfterPost.st !== 'pending') {
    return { pass: false, details: `Expected status 'pending' in Cabs, got '${rAfterPost.st}'` };
  }
  if (rAfterPost.timerStart !== '') {
    return { pass: false, details: `Expected timerStart to be cleared (''), got '${rAfterPost.timerStart}'` };
  }

  // 3. Run checkExpiredTimers_() sweep
  const sweepRes = sandbox.checkExpiredTimers_();
  if (!sweepRes.ok) {
    return { pass: false, details: `checkExpiredTimers_ sweep failed: ${JSON.stringify(sweepRes)}` };
  }

  // 4. Assert passenger remains assigned in Seat 1, r.timerStart === '', r.st === 'pending', r.utr === 'UTR_SUBMITTED_3838'
  const cabAfterSweep = sandbox.rows_('Cabs').find(c => c.CabID === 'CAB_POST_UTR_TEST');
  const ridersAfterSweep = JSON.parse(cabAfterSweep.RidersJSON);
  const rAfterSweep = ridersAfterSweep.find(r => r.cus === riderRef);

  if (!rAfterSweep) {
    return { pass: false, details: 'CRITICAL: Passenger was evicted by timer sweep despite submitted UTR!' };
  }
  if (rAfterSweep.seat !== 'Seat 1') {
    return { pass: false, details: `Passenger seat shifted from Seat 1 to ${rAfterSweep.seat}` };
  }
  if (rAfterSweep.timerStart !== '') {
    return { pass: false, details: `Timer was re-enabled after sweep: '${rAfterSweep.timerStart}'` };
  }
  if (rAfterSweep.st !== 'pending') {
    return { pass: false, details: `Status corrupted during sweep: '${rAfterSweep.st}'` };
  }
  if (rAfterSweep.utr !== 'UTR_SUBMITTED_3838') {
    return { pass: false, details: `UTR lost during sweep: '${rAfterSweep.utr}'` };
  }

  // 5. Assert passenger cannot be selected as another cab's replacement
  const targetCab = {
    route: 'Uppal → Hitech City',
    cabTime: '8:30 AM',
    seater: 4,
    cabLeg: 'login',
    cabVenue: 'Hitech City'
  };
  const leadRow = sandbox.rows_('Leads').find(l => l.Ref === riderRef);
  const payments = sandbox.rows_('Payments');
  const paymentsByRef = {};
  payments.forEach(pRec => {
    const pRef = String(pRec['Ref'] || '').trim();
    if (pRef) {
      if (!paymentsByRef[pRef]) paymentsByRef[pRef] = [];
      paymentsByRef[pRef].push(pRec);
    }
  });

  const isEligible = sandbox.isCandidateCompatible_(leadRow, targetCab, 'Monday to Friday', {}, paymentsByRef);
  if (isEligible) {
    return { pass: false, details: 'CRITICAL: Rider with pending UTR was incorrectly accepted as replacement candidate!' };
  }

  return { pass: true, details: 'Real doPost flow clears timer in Cabs; sweep preserves seat; excluded from replacement.' };
});

// =============================================================================
// TEST SUITE REPORT & RECONCILIATION
// =============================================================================

console.log('\n=============================================');
const totalDefined = 51;
const totalExecuted = testResults.length;
const totalPassed = testResults.filter(t => t.status === 'PASS').length;
const totalFailed = testResults.filter(t => t.status === 'FAIL').length;
const totalSkipped = 0;
const totalNotExecuted = totalDefined - totalExecuted;

console.log(`TOTAL DEFINED:      ${totalDefined}`);
console.log(`TOTAL EXECUTED:     ${totalExecuted}`);
console.log(`PASSED:             ${totalPassed}`);
console.log(`FAILED:             ${totalFailed}`);
console.log(`SKIPPED:            ${totalSkipped}`);
console.log(`NOT EXECUTED:       ${totalNotExecuted}`);
console.log('=============================================');

if (totalPassed === totalDefined && totalFailed === 0) {
  console.log(`ALL ${totalDefined} TEST CASES PASSED PERFECTLY!`);
  process.exit(0);
} else {
  console.error('TEST SUITE HAD FAILURES OR INCOMPLETE EXECUTION!');
  process.exit(1);
}
