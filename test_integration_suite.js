/**
 * CommutePro — Integration & Hardening Suite (added in this pass)
 *
 *  1. Weekday parsing (parseDaysFromLead_) against the owner's stated examples.
 *  2. poolPlan / createPool resilience with no Cabs, ScheduledCabs, Drivers or Vehicles.
 *  3. Rider registration end to end: success, backend failure, malformed payload,
 *     duplicate submission.
 *  4. WhatsApp message token resolution with missing data and with genuine data.
 *
 * All driver, vehicle and rider records here are SYNTHETIC and exist only inside
 * this file. Nothing here touches a live spreadsheet or a deployed web app.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeEnv } = require('./mock_gas');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('[PASS] ' + name); }
  else { fail++; console.log('[FAIL] ' + name + (detail ? ' - ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want),
     'got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want));
}

const GS = ['Code.gs', 'Routes.gs', 'Pooling.gs', 'Ops.gs'];

/* Creates a tab with explicit headers (for tabs outside the TABS schema). */
function makeTab(env, name, headers, rowObjs) {
  const sh = env.ss.insertSheet(name);
  sh.grid.length = 0;
  sh.appendRow(headers);
  (rowObjs || []).forEach(o => sh.appendRow(headers.map(h => (o[h] !== undefined ? o[h] : ''))));
  return sh;
}

/* ===================================================================== *
 * SECTION 1 — WEEKDAY PARSING
 * ===================================================================== */
console.log('\n--- 1. WEEKDAY PARSING (parseDaysFromLead_) ---');
{
  const env = makeEnv(GS);
  const p = (days, other) => env.sb.parseDaysFromLead_({ 'Days': days, 'Other timings': other || '' });

  eq('"Mon to Fri" reads as all five weekdays',      p('Mon to Fri'),        ['Mon','Tue','Wed','Thu','Fri']);
  eq('"Mon-Fri" reads as all five weekdays',         p('Mon-Fri'),           ['Mon','Tue','Wed','Thu','Fri']);
  eq('"Monday through Thursday" is a real range',    p('Monday through Thursday'), ['Mon','Tue','Wed','Thu']);
  eq('"Mon, Tue, Wed, Thu" is NOT read as Mon-Wed',  p('Mon, Tue, Wed, Thu'), ['Mon','Tue','Wed','Thu']);
  eq('"Wed, Thu, Fri" is NOT read as Thu-Fri',       p('Wed, Thu, Fri'),      ['Wed','Thu','Fri']);
  eq('"Mon-Tue-Wed-Thu" is a list, not a range',     p('Mon-Tue-Wed-Thu'),    ['Mon','Tue','Wed','Thu']);
  eq('"Wed-Thu-Fri" is a list, not a range',         p('Wed-Thu-Fri'),        ['Wed','Thu','Fri']);
  eq('"Mon-Wed-Fri" never becomes Mon-Tue-Wed-Fri',  p('Mon-Wed-Fri'),        ['Mon','Wed','Fri']);
  eq('"Mon, Wed, Fri" stays exactly those three',    p('Mon, Wed, Fri'),      ['Mon','Wed','Fri']);
  eq('single day "Mon"',                             p('Mon'),                ['Mon']);
  eq('single day "Fri"',                             p('Fri'),                ['Fri']);
  eq('single day "Wednesday"',                       p('Wednesday'),          ['Wed']);
  eq('both fields empty means Mon to Fri',           p('', ''),               ['Mon','Tue','Wed','Thu','Fri']);
  eq('unreadable text gives no days',                p('flexible, whenever'), []);
  eq('"no days chosen" gives no days',               p('no days chosen'),     []);
  eq('Saturday gives no days',                       p('Mon, Sat'),           []);
  eq('Sunday gives no days',                         p('Sun'),                []);
  eq('a reversed range gives no days',               p('Fri to Mon'),         []);
  eq('single letters are not guessed as days',       p('M W F'),              []);

  // "Other timings" precedence
  eq('Other timings wins when it names days',
     p('Mon, Tue', 'Reach office 9:00 AM on Wed, Thu'), ['Wed','Thu']);
  eq('Other timings with only a time falls back to Days',
     p('Mon, Tue', '7:30 AM'), ['Mon','Tue']);
  eq('a two-timing Mon-Fri rider is still Mon to Fri (per-segment ranges)',
     p('Mon to Fri', 'Reach office 9:00 AM on Mon to Fri · Leave office 6:30 PM on Mon, Wed'),
     ['Mon','Tue','Wed','Thu','Fri']);
  eq('segments are unioned, not merged into one range',
     p('', 'Reach office 9:00 AM on Mon · Leave office 6:30 PM on Fri'),
     ['Mon','Fri']);
}

/* ===================================================================== *
 * SECTION 2 — POOLING WITH AN EMPTY FLEET
 * ===================================================================== */
console.log('\n--- 2. POOLING WITH NO CABS / SCHEDULEDCABS / DRIVERS / VEHICLES ---');
{
  const env = makeEnv(GS);
  // Only the minimum needed for a route to exist and one rider to match it.
  env.seed('Zones', [
    { Zone: 'Uppal', Type: 'Pickup', Active: 'Yes' },
    { Zone: 'Hitech City', Type: 'Drop', Active: 'Yes' }
  ]);
  env.seed('Routes', [
    { RouteID: 'RT1', Direction: 'login', PickupZones: 'Uppal',
      StartLat: 0, StartLng: 0, Status: 'approved' }
  ]);
  env.seed('RouteStops', [{ RouteID: 'RT1', StopOrder: 1, Zone: 'Hitech City', Lat: 17.44, Lng: 78.38 }]);
  env.seed('Leads', [
    { Ref: 'SYN1', Name: 'Syn Rider One', WhatsApp: '9000000011', Home: 'Uppal',
      'Home pin': '17.40000, 78.55000', Office: 'Hitech City',
      'Office pin': '17.44000, 78.38000',
      Seater: 4, Days: 'Mon, Wed, Fri', Status: 'filling', Step: 5 }
  ]);
  // Deliberately: no Cabs tab, no ScheduledCabs tab, no Drivers tab, no Vehicles tab.

  let plan = null, threw = null;
  try { plan = env.sb.poolPlan_({}); } catch (e) { threw = e; }
  ok('poolPlan does not throw with no Cabs/ScheduledCabs/Drivers/Vehicles tabs',
     !threw, threw && (threw.message || String(threw)));
  ok('poolPlan returns ok', plan && plan.ok === true, JSON.stringify(plan));
  const g0 = (plan && plan.groups && plan.groups[0]) || null;
  ok('poolPlan groups the one eligible rider',
     !!g0 && g0.members.length === 1,
     'groups=' + JSON.stringify(plan && plan.groups) + ' excluded=' + JSON.stringify(plan && plan.excluded));
  ok('a partial pool is reported as not full', !!g0 && g0.full === false, JSON.stringify(g0));
  eq('the rider keeps the exact days they asked for',
     g0 ? g0.members[0].days : null, ['Mon','Wed','Fri']);

  let created = null; threw = null;
  try {
    created = env.sb.createPool_({ leg: 'login', routeId: 'RT1', time: '9:00 AM', seater: 4, refs: 'SYN1' });
  } catch (e) { threw = e; }
  ok('createPool does not throw with an empty fleet', !threw, threw && (threw.message || String(threw)));
  ok('createPool succeeds and returns a pool id',
     created && created.ok === true && !!created.poolId, JSON.stringify(created));
  ok('the pool is written to the Pools tab',
     env.sb.rows_('Pools').length === 1, JSON.stringify(env.sb.rows_('Pools')));
  ok('createPool did not invent a Drivers or Vehicles tab',
     !env.ss.getSheetByName('Drivers') && !env.ss.getSheetByName('Vehicles'));

  // poolPlan again: the rider is now allocated, so must be excluded, not duplicated.
  const plan2 = env.sb.poolPlan_({});
  ok('after createPool the rider is excluded as already allocated',
     plan2.ok && plan2.excluded.some(e => e.ref === 'SYN1' && e.reason === 'already_allocated'),
     JSON.stringify(plan2.excluded));

  // And an allotment attempt must refuse, naming the missing fleet tab.
  const al = env.sb.saveAllotment_({ cabId: 'ANY', driverName: 'X', vehiclePlate: 'Y' });
  ok('saveAllotment refuses when there is nothing to allot',
     al.ok === false && /Cabs tab|does not exist/i.test(al.error), JSON.stringify(al));
}

/* ===================================================================== *
 * SECTION 2b — adminPools EXPOSES THE OWNER'S FLEET REGISTERS, READ ONLY
 * ===================================================================== */
console.log('\n--- 2b. adminPools AND THE FLEET REGISTERS ---');
{
  const env = makeEnv(GS);
  env.ensure('Leads');

  // No Drivers/Vehicles tabs at all: adminPools must still load every other tab.
  let a = env.get('adminPools', {});
  ok('adminPools loads with no fleet tabs at all', a.ok === true, JSON.stringify(a).slice(0, 200));
  eq('drivers comes back as an empty list, not an error', a.drivers, []);
  eq('vehicles comes back as an empty list, not an error', a.vehicles, []);
  ok('a note explains why the Drivers tab is unusable',
     a.fleetNotes.some(n => n.tab === 'Drivers' && /does not exist/i.test(n.problem)),
     JSON.stringify(a.fleetNotes));
  ok('a note explains why the Vehicles tab is unusable',
     a.fleetNotes.some(n => n.tab === 'Vehicles' && /does not exist/i.test(n.problem)),
     JSON.stringify(a.fleetNotes));
  ok('adminPools did not create a Drivers or Vehicles tab',
     !env.ss.getSheetByName('Drivers') && !env.ss.getSheetByName('Vehicles'));

  // With the registers filled in, the panel gets the real records and no notes.
  makeTab(env, 'Drivers', ['DriverName', 'DriverPhone', 'Active'], [
    { DriverName: 'Syn Driver One', DriverPhone: '9000000001', Active: 'Yes' }
  ]);
  makeTab(env, 'Vehicles', ['VehiclePlate', 'Seats', 'Active', 'CabType'], [
    { VehiclePlate: 'SYN01AA0001', Seats: 6, Active: 'Yes', CabType: 'Synthetic MPV' }
  ]);
  a = env.get('adminPools', {});
  ok('the owner’s drivers reach the panel', a.drivers.length === 1 &&
     a.drivers[0].DriverName === 'Syn Driver One', JSON.stringify(a.drivers));
  ok('the owner’s vehicles reach the panel', a.vehicles.length === 1 &&
     a.vehicles[0].VehiclePlate === 'SYN01AA0001', JSON.stringify(a.vehicles));
  eq('no fleet notes once both registers are readable', a.fleetNotes, []);

  // A register missing a required column must be reported, not silently empty.
  makeTab(env, 'Vehicles', ['VehiclePlate', 'Active'], [{ VehiclePlate: 'SYN01AA0001', Active: 'Yes' }]);
  a = env.get('adminPools', {});
  eq('a register missing a column yields no records', a.vehicles, []);
  ok('and the missing column is named',
     a.fleetNotes.some(n => n.tab === 'Vehicles' && /Seats/.test(n.problem)),
     JSON.stringify(a.fleetNotes));
}

/* ===================================================================== *
 * SECTION 3 — RIDER REGISTRATION END TO END
 * ===================================================================== */
console.log('\n--- 3. RIDER REGISTRATION (doPost -> Leads) ---');
{
  const env = makeEnv(GS);
  env.ensure('Leads');

  // The exact payload shape the rider panel's sync('details') sends.
  const reg = {
    ref: 'SYNA1234', id: 'cusSYNA1234', name: 'Syn Rider A', phone: '9000000021',
    refId: 'SYNA1234', refBy: '', pickup: 'Uppal', pickupPin: '17.40000, 78.55000',
    pickupLink: 'https://www.google.com/maps?q=17.40000,78.55000',
    office: 'Hitech City', officePin: '17.44000, 78.38000', officeLink: '',
    company: 'Syn Corp', ecName: 'Syn Contact', ecPhone: '9000000022',
    reach: '9:00 AM', leave: '6:30 PM', days: 'Mon, Wed, Fri',
    other: 'Reach office 9:00 AM on Mon, Wed, Fri',
    ride: 'two', seater: 4, week: 1200, seat: 'Window', utr: '',
    status: 'details', step: 1
  };

  const r1 = env.post(reg);
  ok('a valid registration returns ok with the ref', r1.ok === true && r1.ref === 'SYNA1234', JSON.stringify(r1));

  const leads = env.sb.rows_('Leads');
  const row = leads.filter(l => String(l.Ref) === 'SYNA1234')[0];
  ok('the registration is written to the existing Leads tab', !!row, JSON.stringify(leads));
  ok('the rider name is stored', row && row.Name === 'Syn Rider A', JSON.stringify(row && row.Name));
  ok('the phone is stored as text', row && String(row.WhatsApp) === '9000000021', JSON.stringify(row && row.WhatsApp));
  ok('the chosen days are stored, so pooling can read them',
     row && String(row.Days) === 'Mon, Wed, Fri', JSON.stringify(row && row.Days));
  ok('the emergency contact is stored',
     row && row['Emergency name'] === 'Syn Contact' && String(row['Emergency phone']) === '9000000022',
     JSON.stringify(row && [row['Emergency name'], row['Emergency phone']]));

  // Headers must not have been reordered or lost.
  const head = env.sb.headers_(env.sheet('Leads'));
  ok('the Leads header row still starts with Ref, Name, WhatsApp',
     head[0] === 'Ref' && head[1] === 'Name' && head[2] === 'WhatsApp', JSON.stringify(head.slice(0, 3)));

  // Duplicate submission: same ref twice must update, never create a second row.
  const before = env.sb.rows_('Leads').length;
  const r2 = env.post(Object.assign({}, reg, { name: 'Syn Rider A Jr' }));
  ok('a duplicate submission returns ok', r2.ok === true, JSON.stringify(r2));
  ok('a duplicate submission does not add a second Leads row',
     env.sb.rows_('Leads').length === before, 'rows: ' + env.sb.rows_('Leads').length);
  ok('a duplicate submission updates the existing row',
     env.sb.rows_('Leads').filter(l => String(l.Ref) === 'SYNA1234')[0].Name === 'Syn Rider A Jr');

  // The admin read endpoint must now show the new registration.
  const adm = env.get('adminPools', {});
  ok('adminPools returns the new registration to the admin panel',
     adm.ok === true && adm.leads.some(l => String(l.Ref) === 'SYNA1234'),
     JSON.stringify(adm.leads && adm.leads.map(l => l.Ref)));

  // Malformed body -> a clear error, never a silent success.
  const bad = JSON.parse(env.sb.doPost({ postData: { contents: '{not json at all' } }).getContent());
  ok('a malformed body returns ok:false with a reason',
     bad.ok === false && /Bad JSON/i.test(bad.error), JSON.stringify(bad));

  // Empty body -> a row must not be invented from nothing with a real ref.
  const rowsBefore = env.sb.rows_('Leads').length;
  const empty = JSON.parse(env.sb.doPost({ postData: { contents: '{}' } }).getContent());
  ok('an empty body does not pretend to have saved a known rider',
     empty.ok !== true || empty.ref !== 'SYNA1234', JSON.stringify(empty));
  ok('an empty body does not overwrite the real registration',
     env.sb.rows_('Leads').filter(l => String(l.Ref) === 'SYNA1234').length === 1);
  ok('the real registration survived the empty body',
     env.sb.rows_('Leads').filter(l => String(l.Ref) === 'SYNA1234')[0].Name === 'Syn Rider A Jr');

  // A duplicate UTR from a different rider must be refused outright.
  env.post(Object.assign({}, reg, { utr: 'SYNUTR0001', status: 'checking', step: 5 }));
  const dupUtr = env.post({ ref: 'SYNB9999', name: 'Syn Rider B', phone: '9000000031',
    utr: 'SYNUTR0001', status: 'checking', step: 5 });
  ok('the same UTR cannot be claimed by a second rider',
     dupUtr.ok === false && /Duplicate UTR/i.test(dupUtr.error), JSON.stringify(dupUtr));
}

/* ===================================================================== *
 * SECTION 4 — WHATSAPP MESSAGE TOKEN RESOLUTION
 * ===================================================================== */
console.log('\n--- 4. WHATSAPP MESSAGE TOKENS (admin.html tplFillInfo) ---');
{
  const adminHtml = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
  const tags = adminHtml.match(/<script[\s\S]*?<\/script>/gi) || [];
  let code = '';
  tags.forEach(t => { code += t.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '') + '\n;\n'; });

  function el() {
    return { style: {}, classList: { contains: () => false, add() {}, remove() {} },
      appendChild() {}, setAttribute() {}, getAttribute: () => null, insertAdjacentHTML() {},
      matches: () => false, closest: () => null, querySelector: () => el(), querySelectorAll: () => [],
      value: '', innerHTML: '', textContent: '', remove() {}, dataset: {}, focus() {} };
  }
  const win = {
    location: { href: 'http://localhost/admin.html', search: '', hash: '' },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { _d: {}, getItem(k) { return this._d[k] || null; },
      setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } },
    document: { documentElement: { style: {} }, head: { appendChild() {} }, body: { appendChild() {} },
      createElement: () => el(), createDocumentFragment: () => ({ appendChild() {} }),
      getElementById: () => el(), querySelector: () => el(), querySelectorAll: () => [],
      addEventListener() {}, activeElement: null },
    addEventListener() {}, setInterval: () => 1, clearInterval() {},
    setTimeout: () => 1, clearTimeout() {}, scrollTo() {},
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: false }) }),
    console
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(code, win);

  ok('admin.html exposes the token resolver', typeof win.tplFillInfo === 'function');

  const BODY = 'Hi {name}, your cab {cab} starts {start}. Driver {driver} ({dphone}) in {vehicle}. ' +
               'Payment {utr} received. Call {ops} if anything changes.';

  /* --- 4a. Nothing saved at all: every token must stay unresolved --- */
  win.CUS.length = 0; win.CABS.length = 0; win.SCHED.length = 0; win.POOLS.length = 0;
  const none = win.tplFillInfo(BODY, 'NOBODY');
  ok('an unknown rider leaves every token unresolved', none.unresolved.length >= 7,
     JSON.stringify(none.unresolved));
  ok('no sample driver name is ever substituted', !/Mahesh/i.test(none.text), none.text);
  ok('no sample plate is ever substituted', !/TS08XY4321/i.test(none.text), none.text);
  ok('no sample UTR is ever substituted', !/551202887741/.test(none.text), none.text);
  ok('no sample cab id is ever substituted', !/CAB001/.test(none.text), none.text);
  ok('no sample ops number is ever substituted', !/90000\s?11223/.test(none.text), none.text);
  ok('the unfilled tokens are still visible in the text', /\{driver\}/.test(none.text), none.text);
  ok('a reason is given for each unresolved token', none.why.length === none.unresolved.length,
     JSON.stringify(none.why));

  /* --- 4b. A saved rider with no cab yet: rider tokens fill, cab tokens do not --- */
  win.CUS.push({ id: 'SYN1', nm: 'Syn Rider One', ph: '9000000011', home: 'Uppal',
    office: 'Hitech City', venue: 'Hitech City', seater: 4,
    ec: { nm: 'Syn Contact', rel: 'Emergency', ph: '9000000012' },
    legs: { login: { at: '9:00 AM', days: ['Mon','Wed','Fri'], pool: '' },
            logout: { at: '6:30 PM', days: ['Mon','Wed','Fri'], pool: '' } } });
  const partial = win.tplFillInfo(BODY, 'SYN1');
  ok('the rider’s own name resolves from saved data', /Syn/.test(partial.text), partial.text);
  ok('the cab token stays unresolved while the rider has no cab',
     partial.unresolved.indexOf('{cab}') >= 0, JSON.stringify(partial.unresolved));
  ok('the driver token stays unresolved with no allotment',
     partial.unresolved.indexOf('{driver}') >= 0, JSON.stringify(partial.unresolved));
  ok('the UTR token stays unresolved with no payment on a cab',
     partial.unresolved.indexOf('{utr}') >= 0, JSON.stringify(partial.unresolved));
  ok('the ops token stays unresolved until the ops number is set',
     partial.unresolved.indexOf('{ops}') >= 0, JSON.stringify(partial.unresolved));

  /* --- 4c. Genuine data all the way through: every token resolves --- */
  win.CABS.push({ id: 'CB-SYN1', pool: 'PL-SYN1', leg: 'login', seater: 4, at: '9:00 AM',
    route: 'Uppal / Hitech City', venue: 'Hitech City', price: 3600, handed: '2026-12-01',
    status: 'handed',
    pay: [{ cus: 'SYN1', seat: 'Seat 1', st: 'verified', utr: 'SYNUTR0007', bank: '', holder: 'Syn Rider One', at: '', by: '', timerStart: '' }] });
  win.SCHED.push({ cab: 'CB-SYN1', drv: 'DR_SYN', drvName: 'Syn Driver One', drvPhone: '9000000001',
    veh: 'VEH_SYN', plate: 'SYN01AA0001', cabType: 'Synthetic MPV', pair: '',
    start: '2026-12-01', end: '2026-12-07', otpDone: true, otpMorning: '4321', otpEvening: '8765',
    dateOk: true, passed: false });
  win.POOLS.push({ id: 'PL-SYN1', leg: 'login', seater: 4, at: '9:00 AM', area: 'RT1', venue: '',
    dest: '', price: 0, made: '', state: 'open',
    riders: [{ ref: 'SYN1', seat: 1, days: ['Mon','Wed','Fri'] }] });
  win.localStorage.setItem('cp_ops_number', '9000000099');

  const full = win.tplFillInfo(BODY, 'SYN1');
  eq('with genuine data every token in the message resolves', full.unresolved, []);
  ok('the real driver name is used', full.text.indexOf('Syn Driver One') >= 0, full.text);
  ok('the real plate is used', full.text.indexOf('SYN01AA0001') >= 0, full.text);
  ok('the real UTR for that rider on that cab is used', full.text.indexOf('SYNUTR0007') >= 0, full.text);
  ok('the real cab id is used', full.text.indexOf('CB-SYN1') >= 0, full.text);
  ok('the ops number comes from the setting', full.text.indexOf('9000000099') >= 0, full.text);
  ok('no curly token is left in a fully resolved message', !/\{[a-zA-Z]+\}/.test(full.text), full.text);

  /* --- 4d. Seat-day counts come from the pool record, not a sample --- */
  const sd = win.tplFillInfo('{filled} of {total} seat-days, open: {missing}', 'SYN1');
  eq('seat-day tokens resolve from the pool record', sd.unresolved, []);
  ok('the seat-day count is computed, not the sample 17/20',
     sd.text.indexOf('3 of 20') === 0, sd.text);

  /* --- 4e. A rider whose payment UTR is absent blocks only the UTR token --- */
  win.CABS[0].pay[0].utr = '';
  const noUtr = win.tplFillInfo(BODY, 'SYN1');
  eq('only the UTR token is unresolved when the UTR is blank', noUtr.unresolved, ['{utr}']);
  ok('a blank UTR is never replaced with a sample', !/551202887741/.test(noUtr.text), noUtr.text);
}

function finish(){
  console.log('\n=============================================');
  console.log('INTEGRATION & HARDENING SUITE: ' + pass + ' / ' + (pass + fail) + ' PASSED');
  console.log('=============================================');
  process.exit(fail ? 1 : 0);
}

/* ===================================================================== *
 * SECTION 5 — RIDER PANEL: THE PANEL MUST BELIEVE THE BACKEND, NOT ITSELF
 * ===================================================================== */
console.log('\n--- 5. RIDER PANEL REGISTRATION ROUND TRIP (index.html cpPostLead) ---');
{
  const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const tags = indexHtml.match(/<script[\s\S]*?<\/script>/gi) || [];
  let code = '';
  tags.forEach(t => {
    const body = t.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '');
    if (!body.includes('leaflet=')) code += body + '\n;\n';
  });

  function el() {
    return { tagName: 'DIV', style: {}, children: [],
      classList: { contains: () => false, add() {}, remove() {} },
      appendChild() {}, setAttribute() {}, getAttribute: () => null, insertAdjacentHTML() {},
      matches: () => false, closest: () => null, querySelector: () => el(), querySelectorAll: () => [],
      value: '', innerHTML: '', textContent: '', remove() {}, dataset: {}, focus() {} };
  }
  let lastFetch = null;
  const reply = { mode: 'ok' };
  const win = {
    location: { href: 'http://localhost/', search: '', hash: '' },
    navigator: { userAgent: 'Mozilla/5.0', platform: 'Win32', appVersion: '5.0' },
    localStorage: { _d: {}, getItem(k) { return this._d[k] || null; },
      setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    CP_ENDPOINT: 'https://script.google.com/macros/s/test/exec',
    CP_POLL_MS: 5000,
    document: { documentElement: { style: {} }, head: { appendChild() {} }, body: { appendChild() {} },
      createElement: () => el(), createDocumentFragment: () => ({ appendChild() {} }),
      getElementById: () => el(), querySelector: () => el(), querySelectorAll: () => [],
      addEventListener() {}, activeElement: null },
    addEventListener() {}, setInterval: () => 1, clearInterval() {},
    setTimeout: () => 1, clearTimeout() {}, console,
    L: { map: () => ({ setView() {}, on() {} }), tileLayer: () => ({ addTo() {} }),
      marker: () => ({ addTo() {}, bindPopup() {}, setLatLng() {} }), circle: () => ({ addTo() {} }),
      polyline: () => ({ addTo() {} }), latLng: (a, b) => ({ lat: a, lng: b }), icon: () => ({}) },
    fetch(url, opts) {
      lastFetch = { url: String(url), opts: opts || {} };
      if (reply.mode === 'ok')        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{"ok":true,"ref":"SYNA1234"}') });
      if (reply.mode === 'refused')   return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{"ok":false,"error":"Duplicate UTR: already submitted"}') });
      if (reply.mode === 'garbage')   return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('<!DOCTYPE html><html>Google sign-in</html>') });
      if (reply.mode === 'http500')   return Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('boom') });
      return Promise.reject(new TypeError('Failed to fetch'));
    }
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(code, win);

  ok('index.html exposes the verified POST helper', typeof win.cpPostLead === 'function');
  ok('the rider panel no longer posts with mode:no-cors',
     !/mode\s*:\s*['"]no-cors['"]/.test(code), 'a no-cors POST is still present in index.html');
  ok('the rider panel reads the endpoint from CP_ENDPOINT / localStorage only',
     /localStorage\.getItem\('cp_endpoint'\)/.test(code));
  ok('no admin key appears anywhere in the rider panel',
     !/ADMIN_KEY|cp\.key/.test(code), 'an admin key reference is present in index.html');

  const payload = { ref: 'SYNA1234', name: 'Syn Rider A', phone: '9000000021', status: 'details', step: 1 };
  reply.mode = 'ok';
  win.cpPostLead(payload).then(r => {
    ok('a confirmed write resolves ok:true', r.ok === true, JSON.stringify(r));
    ok('the POST goes to the configured /exec endpoint',
       lastFetch.url.indexOf('/exec') > 0, lastFetch.url);
    ok('the POST uses text/plain so no CORS preflight is triggered',
       /text\/plain/.test((lastFetch.opts.headers || {})['Content-Type'] || ''),
       JSON.stringify(lastFetch.opts.headers));
    ok('the body is the rider row as JSON',
       JSON.parse(lastFetch.opts.body).ref === 'SYNA1234', lastFetch.opts.body);

    reply.mode = 'refused';
    return win.cpPostLead(payload);
  }).then(r => {
    ok('a backend refusal resolves ok:false, never a false success', r.ok === false, JSON.stringify(r));
    ok('the backend’s own reason is passed through', /Duplicate UTR/.test(r.error), r.error);

    reply.mode = 'garbage';
    return win.cpPostLead(payload);
  }).then(r => {
    ok('a malformed (non-JSON) reply is reported, not treated as success', r.ok === false, JSON.stringify(r));
    ok('the malformed-reply message points at the deployment setting',
       /could not read|deployed/i.test(r.error), r.error);

    reply.mode = 'http500';
    return win.cpPostLead(payload);
  }).then(r => {
    ok('an HTTP error is reported as a failure', r.ok === false, JSON.stringify(r));
    ok('the HTTP status is surfaced', /500/.test(r.error), r.error);

    reply.mode = 'network';
    return win.cpPostLead(payload);
  }).then(r => {
    ok('a network failure is reported in plain language', r.ok === false, JSON.stringify(r));
    ok('the network message is readable by a non-technical rider',
       /Could not reach/i.test(r.error), r.error);

    // With no endpoint configured the panel must say nothing was saved.
    win.CP_ENDPOINT = '';
    return win.cpPostLead(payload);
  }).then(r => {
    ok('with no endpoint configured the panel reports offline, not success',
       r.ok === false && r.offline === true, JSON.stringify(r));
    ok('the offline message says plainly that nothing was saved',
       /nothing was saved/i.test(r.error), r.error);

    ok('the poll window covers Filling up through verification',
       Array.isArray(win.POLL_TABS) &&
       win.POLL_TABS.indexOf('6 Filling up') >= 0 &&
       win.POLL_TABS.indexOf('6b One leg stuck') >= 0 &&
       win.POLL_TABS.indexOf('10 Checking') >= 0,
       JSON.stringify(win.POLL_TABS));
    ok('the support helpline is a single named setting',
       typeof win.CP_SUPPORT_PHONE === 'string' &&
       (code.match(/919849000112/g) || []).length <= 2,
       'helpline literal still appears ' + (code.match(/919849000112/g) || []).length + ' times');

    finish();
  });
}
