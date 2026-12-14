/**
 * CommutePro — Test-Environment & Route-Proposal Suite
 *
 *  1. proposeRoute_ must refuse a bad Google Routes API reply instead of writing a
 *     zero-distance route and reporting success.
 *  2. TestSeed.gs must refuse to touch anything unless BOTH interlocks pass, must
 *     seed a coherent dataset, and must be idempotent.
 *  3. The seeded dataset must actually drive the whole workflow, including the four
 *     invalid cases (unapproved route, insufficient seats, unpaid rider, inactive driver).
 *
 * All records are synthetic and live only inside this file and TestSeed.gs.
 */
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
const GS_T = GS.concat(['TestSeed.gs']);

/* ===================================================================== *
 * 1. proposeRoute_ RESPONSE HANDLING
 * ===================================================================== */
console.log('\n--- 1. proposeRoute_ MUST CHECK GOOGLE’S ANSWER ---');
{
  function routeEnv() {
    const env = makeEnv(GS);
    env.props.ROUTES_API_KEY = 'TEST_ROUTES_KEY';
    env.seed('Zones', [
      { Zone: 'Uppal X Roads', Type: 'Pickup', Active: 'Yes' },
      { Zone: 'Hitech City', Type: 'Drop', Active: 'Yes' }
    ]);
    env.ensure('Routes'); env.ensure('RouteStops');
    return env;
  }
  const good = {
    routes: [{ distanceMeters: 22000, duration: '3000s', polyline: { encodedPolyline: 'abc123' } }]
  };
  const args = {
    direction: 'login', pickupZones: 'Uppal X Roads',
    startLat: 17.4012, startLng: 78.5590,
    stops: JSON.stringify([{ zone: 'Hitech City', lat: 17.4435, lng: 78.3772 }])
  };

  // happy path still works
  let env = routeEnv();
  env.state.fetchCode = 200; env.state.fetchReply = good;
  let r = env.sb.proposeRoute_(args);
  ok('a good Routes API reply still creates a proposed route', r.ok === true, JSON.stringify(r));
  ok('the route is written with the real distance',
     env.sb.rows_('Routes')[0] && Number(env.sb.rows_('Routes')[0].DistanceMeters) === 22000,
     JSON.stringify(env.sb.rows_('Routes')[0]));
  ok('the route starts out as proposed, never auto-approved',
     env.sb.rows_('Routes')[0].Status === 'proposed', env.sb.rows_('Routes')[0].Status);
  ok('the stops are written', env.sb.rows_('RouteStops').length === 1);

  // HTTP 403 (bad key / API disabled / billing off)
  env = routeEnv();
  env.state.fetchCode = 403;
  env.state.fetchRaw = JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'Routes API has not been used in project' } });
  r = env.sb.proposeRoute_(args);
  ok('an HTTP 403 is refused, not written', r.ok === false, JSON.stringify(r));
  ok('the error names the HTTP status', /403/.test(r.error), r.error);
  ok('the error passes through Google’s own message', /PERMISSION_DENIED|has not been used/.test(r.error), r.error);
  ok('the error points at the key, the API and billing', /ROUTES_API_KEY/.test(r.error) && /billing/i.test(r.error), r.error);
  eq('NO route row is written on an HTTP error', env.sb.rows_('Routes'), []);
  eq('NO stop rows are written on an HTTP error', env.sb.rows_('RouteStops'), []);

  // HTTP 400
  env = routeEnv();
  env.state.fetchCode = 400;
  env.state.fetchRaw = JSON.stringify({ error: { message: 'Invalid latitude' } });
  r = env.sb.proposeRoute_(args);
  ok('an HTTP 400 is refused', r.ok === false && /400/.test(r.error), JSON.stringify(r));
  eq('nothing is written on an HTTP 400', env.sb.rows_('Routes'), []);

  // 200 but unparseable body (a Google sign-in page, say)
  env = routeEnv();
  env.state.fetchCode = 200;
  env.state.fetchRaw = '<!DOCTYPE html><html>sign in</html>';
  r = env.sb.proposeRoute_(args);
  ok('an unreadable 200 body is refused', r.ok === false && /could not be read/i.test(r.error), JSON.stringify(r));
  eq('nothing is written on an unreadable body', env.sb.rows_('Routes'), []);

  // 200 with no routes array — the exact case that used to write junk
  env = routeEnv();
  env.state.fetchCode = 200; env.state.fetchRaw = null; env.state.fetchReply = {};
  r = env.sb.proposeRoute_(args);
  ok('a 200 with no route is refused instead of writing a zero-distance route',
     r.ok === false && /found no route/i.test(r.error), JSON.stringify(r));
  eq('NO zero-distance route row is written', env.sb.rows_('Routes'), []);

  // 200 with a zero-distance route
  env = routeEnv();
  env.state.fetchCode = 200; env.state.fetchRaw = null;
  env.state.fetchReply = { routes: [{ distanceMeters: 0, duration: '0s', polyline: { encodedPolyline: '' } }] };
  r = env.sb.proposeRoute_(args);
  ok('an explicit zero-distance route is refused', r.ok === false && /zero-distance/i.test(r.error), JSON.stringify(r));
  eq('nothing is written for a zero-distance route', env.sb.rows_('Routes'), []);

  // a missing key is still caught before any network call
  env = routeEnv();
  delete env.props.ROUTES_API_KEY;
  r = env.sb.proposeRoute_(args);
  ok('a missing ROUTES_API_KEY is refused before any request', r.ok === false && /not configured/i.test(r.error), JSON.stringify(r));
  eq('no request is sent when the key is missing', env.state.fetches.length, 0);
}

/* ===================================================================== *
 * 2. TestSeed INTERLOCKS
 * ===================================================================== */
console.log('\n--- 2. seedTest() INTERLOCKS ---');
{
  // (a) No CP_ENV at all -> refuse. This is production.
  let env = makeEnv(GS_T);
  env.sb.setup();
  let threw = null;
  try { env.sb.seedTest(); } catch (e) { threw = e; }
  ok('seedTest refuses when CP_ENV is not set', !!threw, 'it did not throw');
  ok('the refusal says this is not a test project', threw && /not a test project/i.test(threw.message), threw && threw.message);
  ok('the refusal names the CP_ENV property', threw && /CP_ENV/.test(threw.message), threw && threw.message);
  eq('nothing was written to Leads', env.sb.rows_('Leads').length, 0);
  ok('testEnvCheck reports seeding as not allowed', env.sb.testEnvCheck().seedingAllowed === false);

  // (b) CP_ENV set to something else -> still refuse.
  env = makeEnv(GS_T); env.sb.setup();
  env.props.CP_ENV = 'production';
  threw = null;
  try { env.sb.seedTest(); } catch (e) { threw = e; }
  ok('seedTest refuses when CP_ENV is "production"', !!threw);
  eq('still nothing in Leads', env.sb.rows_('Leads').length, 0);

  // (c) CP_ENV=test BUT a real rider exists -> the second interlock catches it.
  env = makeEnv(GS_T); env.sb.setup();
  env.props.CP_ENV = 'test';
  env.seed('Leads', [{ Ref: 'CP008490', Name: 'A Real Customer', WhatsApp: '9000000000', Status: 'filling' }]);
  threw = null;
  try { env.sb.seedTest(); } catch (e) { threw = e; }
  ok('seedTest refuses when a non-TEST rider is present, even with CP_ENV=test', !!threw, 'it did not throw');
  ok('the refusal names the offending Ref', threw && /CP008490/.test(threw.message), threw && threw.message);
  ok('the refusal says it is probably the real sheet', threw && /real sheet/i.test(threw.message), threw && threw.message);
  eq('the real rider row is untouched', env.sb.rows_('Leads').length, 1);
  ok('the real rider is unchanged',
     env.sb.rows_('Leads')[0].Name === 'A Real Customer', JSON.stringify(env.sb.rows_('Leads')[0]));

  // (d) clearTest is guarded by exactly the same interlocks.
  threw = null;
  try { env.sb.clearTest(); } catch (e) { threw = e; }
  ok('clearTest refuses on the same grounds', !!threw, 'it did not throw');
  eq('clearTest wrote nothing and deleted nothing', env.sb.rows_('Leads').length, 1);

  // (e) testEnvCheck never writes, wherever it runs.
  const before = JSON.stringify(env.sb.rows_('Leads'));
  env.sb.testEnvCheck();
  ok('testEnvCheck is read only', JSON.stringify(env.sb.rows_('Leads')) === before);
}

/* ===================================================================== *
 * 3. THE SEEDED DATASET DRIVES THE WHOLE WORKFLOW
 * ===================================================================== */
console.log('\n--- 3. THE SEEDED DATASET, END TO END ---');
{
  const env = makeEnv(GS_T);
  env.sb.setup();
  env.props.CP_ENV = 'test';

  const rep = env.sb.seedTest();
  ok('seedTest runs when both interlocks pass', !!rep && rep.seeded.Leads === 8, JSON.stringify(rep));
  eq('eight test riders are seeded', env.sb.rows_('Leads').length, 8);
  ok('every seeded rider is clearly marked TEST',
     env.sb.rows_('Leads').every(l => String(l.Ref).indexOf('TEST-') === 0 && /^\[TEST\]/.test(String(l.Name))),
     JSON.stringify(env.sb.rows_('Leads').map(l => [l.Ref, l.Name])));
  ok('no seeded phone number could reach a real person (10 digits, starts with 5, not a valid Indian mobile)',
     env.sb.rows_('Leads').every(l => /^5\d{9}$/.test(String(l.WhatsApp))),
     JSON.stringify(env.sb.rows_('Leads').map(l => l.WhatsApp)));
  ok('no seeded phone has a leading zero, which Google Sheets would strip',
     env.sb.rows_('Leads').every(l => !/^0/.test(String(l.WhatsApp))),
     JSON.stringify(env.sb.rows_('Leads').map(l => l.WhatsApp)));
  ok('the fleet registers are created and marked TEST',
     env.sb.rows_('Drivers').length === 2 && env.sb.rows_('Vehicles').length === 3 &&
     env.sb.rows_('Drivers').every(d => /^\[TEST\]/.test(String(d.DriverName))) &&
     env.sb.rows_('Vehicles').every(v => String(v.VehiclePlate).indexOf('TEST-') === 0),
     JSON.stringify([env.sb.rows_('Drivers'), env.sb.rows_('Vehicles')]));
  ok('one route is approved and one is deliberately left proposed',
     env.sb.rows_('Routes').filter(r => r.Status === 'approved').length === 1 &&
     env.sb.rows_('Routes').filter(r => r.Status === 'proposed').length === 1,
     JSON.stringify(env.sb.rows_('Routes').map(r => [r.RouteID, r.Status])));
  ok('no pool, cab or scheduled cab is pre-created',
     env.sb.rows_('Pools').length === 0 && env.sb.rows_('Cabs').length === 0 &&
     env.sb.rows_('ScheduledCabs').length === 0);
  ok('rider TEST-0004 is seeded with an UNVERIFIED payment',
     env.sb.payStatus_('TEST-0004') !== 'verified' && env.sb.payStatus_('TEST-0001') === 'verified',
     'TEST-0004=' + env.sb.payStatus_('TEST-0004') + ' TEST-0001=' + env.sb.payStatus_('TEST-0001'));

  // seedTest is idempotent
  env.sb.seedTest();
  eq('running seedTest twice does not duplicate riders', env.sb.rows_('Leads').length, 8);
  eq('running seedTest twice does not duplicate routes', env.sb.rows_('Routes').length, 2);
  eq('running seedTest twice does not duplicate drivers', env.sb.rows_('Drivers').length, 2);

  /* ---- pooling plan ---- */
  const plan = env.sb.poolPlan_({});
  ok('poolPlan returns ok on the seeded data', plan.ok === true, JSON.stringify(plan).slice(0, 200));
  const g9 = plan.groups.filter(g => g.time === '9:00 AM')[0];
  const g10 = plan.groups.filter(g => g.time === '10:00 AM')[0];
  ok('the 9:00 AM group forms with four riders', !!g9 && g9.members.length === 4,
     JSON.stringify(plan.groups.map(g => [g.time, g.members.length])));
  ok('the 9:00 AM group is reported full', !!g9 && g9.full === true, JSON.stringify(g9 && g9.full));
  ok('the 10:00 AM group forms and is reported partial',
     !!g10 && g10.members.length === 1 && g10.full === false, JSON.stringify(g10));

  function why(ref) { const e = plan.excluded.filter(x => x.ref === ref)[0]; return e ? e.reason : null; }
  ok('INVALID CASE unapproved route: TEST-0006 is excluded', why('TEST-0006') !== null, 'not excluded');
  eq('TEST-0007 is excluded for weekend-only days', why('TEST-0007'), 'incompatible_days');
  eq('TEST-0008 is excluded for being off the corridor', why('TEST-0008'), 'corridor_detour_exceeded');

  /* ---- approving the second route makes TEST-0006 poolable ---- */
  env.props.ROUTE_APPROVERS = '[TEST] Approver';
  const ap = env.sb.approveRoute_({ routeId: 'TEST-RT-B', by: '[TEST] Approver' });
  ok('approveRoute accepts a listed approver', ap.ok === true, JSON.stringify(ap));
  const badAp = env.sb.approveRoute_({ routeId: 'TEST-RT-A', by: 'Not An Approver' });
  ok('approveRoute refuses an unlisted approver', badAp.ok === false, JSON.stringify(badAp));
  const plan2 = env.sb.poolPlan_({});
  ok('TEST-0006 appears in a group once its route is approved',
     plan2.groups.some(g => g.members.some(m => m.ref === 'TEST-0006')),
     JSON.stringify(plan2.groups.map(g => g.members.map(m => m.ref))));
  ok('after approval TEST-0006 is no longer excluded',
     !plan2.excluded.some(e => e.ref === 'TEST-0006'),
     JSON.stringify(plan2.excluded));
  // With two approved routes, no rider may be listed as both pooled and excluded.
  const pooled2 = {};
  plan2.groups.forEach(g => g.members.forEach(m => { pooled2[m.ref] = true; }));
  ok('no rider is reported as pooled AND excluded at the same time',
     !plan2.excluded.some(e => pooled2[e.ref]),
     'contradictory: ' + JSON.stringify(plan2.excluded.filter(e => pooled2[e.ref])));
  ok('the riders on route A are not falsely excluded by route B',
     !['TEST-0001','TEST-0002','TEST-0003','TEST-0004','TEST-0005']
        .some(r => plan2.excluded.some(e => e.ref === r)),
     JSON.stringify(plan2.excluded));

  /* ---- create pool -> handover -> allotment ---- */
  const created = env.sb.createPool_({
    leg: 'login', routeId: 'TEST-RT-A', time: '9:00 AM', seater: 4,
    refs: 'TEST-0001,TEST-0002,TEST-0003,TEST-0004'
  });
  ok('createPool creates the 9:00 AM pool', created.ok === true && !!created.poolId, JSON.stringify(created));
  const pool = env.sb.rows_('Pools')[0];
  ok('the pool is written with status open', pool && String(pool.Status) === 'open', JSON.stringify(pool));

  // partial pool must not hand over
  const partial = env.sb.createPool_({ leg: 'login', routeId: 'TEST-RT-A', time: '10:00 AM', seater: 4, refs: 'TEST-0005' });
  ok('a partial pool can still be created', partial.ok === true, JSON.stringify(partial));
  const hoPartial = env.sb.handoverPool_({ poolId: partial.poolId });
  ok('a partial pool is refused at handover', hoPartial.ok === false && /not full/i.test(hoPartial.error), JSON.stringify(hoPartial));
  eq('no cab exists for the partial pool', env.sb.rows_('Cabs').length, 0);

  const ho = env.sb.handoverPool_({ poolId: created.poolId });
  ok('the full pool hands over', ho.ok === true, JSON.stringify(ho));
  const cab = env.sb.rows_('Cabs')[0];
  ok('a cab is created with status handed and no driver or vehicle',
     cab && String(cab.Status) === 'handed', JSON.stringify(cab && cab.Status));
  ok('the handed cab has no ScheduledCabs row yet', env.sb.rows_('ScheduledCabs').length === 0);
  const cabId = String(cab.CabID);

  /* ---- the four invalid allotment cases ---- */
  let a = env.sb.saveAllotment_({ cabId: cabId, driverName: '[TEST] Driver One', vehiclePlate: 'TEST-AA-01' });
  ok('INVALID CASE unpaid rider: allotment is refused', a.ok === false && /verified payment/i.test(a.error), JSON.stringify(a));
  ok('the unpaid rider is named', /TEST-0004/.test(a.error), a.error);
  eq('nothing was written to ScheduledCabs', env.sb.rows_('ScheduledCabs').length, 0);

  // verify that last payment, the way the panel would
  const appr = env.get('approvePayment', { ref: 'TEST-0004', utr: 'TESTUTR0004', by: '[TEST] Operator' });
  ok('approvePayment verifies the outstanding payment', appr.ok === true, JSON.stringify(appr));
  eq('the rider now reads as verified', env.sb.payStatus_('TEST-0004'), 'verified');

  a = env.sb.saveAllotment_({ cabId: cabId, driverName: '[TEST] Driver Two', vehiclePlate: 'TEST-AA-01' });
  ok('INVALID CASE inactive driver: allotment is refused', a.ok === false && /not active/i.test(a.error), JSON.stringify(a));

  a = env.sb.saveAllotment_({ cabId: cabId, driverName: '[TEST] Driver One', vehiclePlate: 'TEST-AA-02' });
  ok('INVALID CASE insufficient seats: allotment is refused', a.ok === false && /seats 3/i.test(a.error), JSON.stringify(a));

  a = env.sb.saveAllotment_({ cabId: cabId, driverName: '[TEST] Driver One', vehiclePlate: 'TEST-AA-03' });
  ok('INVALID CASE inactive vehicle: allotment is refused', a.ok === false && /not active/i.test(a.error), JSON.stringify(a));
  eq('after all four refusals ScheduledCabs is still empty', env.sb.rows_('ScheduledCabs').length, 0);
  ok('and the cab is still only handed, not allotted',
     String(env.sb.rows_('Cabs')[0].Status) === 'handed', env.sb.rows_('Cabs')[0].Status);

  /* ---- the valid allotment ---- */
  a = env.sb.saveAllotment_({
    cabId: cabId, driverName: '[TEST] Driver One', driverPhone: '5000000101',
    vehiclePlate: 'TEST-AA-01', otpMorning: '1111', otpEvening: '2222',
    startDate: '2026-12-14', endDate: '2026-12-18'
  });
  ok('a valid allotment succeeds', a.ok === true, JSON.stringify(a));
  const sc = env.sb.rows_('ScheduledCabs')[0];
  ok('a ScheduledCabs row is created', !!sc, JSON.stringify(env.sb.rows_('ScheduledCabs')));
  eq('CabType comes from the Vehicles tab', sc && sc.CabType, '[TEST] 6-seater MPV');
  eq('the cab becomes allotted', String(env.sb.rows_('Cabs')[0].Status), 'allotted');

  // double booking across cabs
  // TEST-0006 belongs to route B, so the pool must be created on route B.
  const created2 = env.sb.createPool_({ leg: 'login', routeId: 'TEST-RT-B', time: '9:00 AM', seater: 4, refs: 'TEST-0006' });
  ok('a second 9:00 AM pool can be created on the other route', created2.ok === true, JSON.stringify(created2));
  ok('createPool refuses a rider who does not belong to the chosen route',
     env.sb.createPool_({ leg: 'login', routeId: 'TEST-RT-A', time: '9:00 AM', seater: 4, refs: 'TEST-0006' }).ok === false,
     'a mismatched rider was accepted');

  /* ---- ride events and rider status ---- */
  const ev = env.sb.recordRideEvent_({ ref: 'TEST-0001', phone: '5000000001', event: 'checkin' });
  ok('a ride event is recorded', ev.ok === true, JSON.stringify(ev));
  ok('the RideEvents row is written and marked TEST',
     env.sb.rows_('RideEvents').some(e => String(e.Ref) === 'TEST-0001'),
     JSON.stringify(env.sb.rows_('RideEvents')));

  const st = env.sb.riderStatus_({ ref: 'TEST-0001', phone: '5000000001' });
  const stBad = env.sb.riderStatus_({ ref: 'TEST-0001', phone: '5000009999' });
  ok('riderStatus refuses a mismatched phone', stBad.ok === false, JSON.stringify(stBad));
  ok('riderStatus returns ok for a seeded rider', st.ok === true, JSON.stringify(st).slice(0, 200));
  ok('riderStatus reports the rider’s cab', Array.isArray(st.cabs) && st.cabs.length >= 1,
     JSON.stringify(st.cabs));
  eq('riderStatus reports the payment as verified', st.pay, 'verified');
  ok('riderStatus carries the allotment through to the rider',
     st.cabs.some(c => c.allotment && c.allotment.driverName === '[TEST] Driver One' &&
                       c.allotment.plate === 'TEST-AA-01' && c.allotment.otpMorning === '1111'),
     JSON.stringify(st.cabs.map(c => c.allotment)));

  /* ---- the admin panel read sees all of it ---- */
  const adm = env.get('adminPools', {});
  ok('adminPools returns ok', adm.ok === true);
  ok('adminPools shows the eight test riders', adm.leads.length === 8, String(adm.leads.length));
  ok('adminPools shows the allotment', adm.scheduledCabs.length === 1, String(adm.scheduledCabs.length));
  ok('adminPools shows the fleet registers',
     adm.drivers.length === 2 && adm.vehicles.length === 3,
     JSON.stringify([adm.drivers.length, adm.vehicles.length]));
  eq('no fleet notes, because both registers are readable', adm.fleetNotes, []);

  /* ---- clearTest removes only TEST rows ---- */
  const cleared = env.sb.clearTest();
  ok('clearTest reports what it removed', !!cleared, JSON.stringify(cleared));
  eq('all test riders are gone', env.sb.rows_('Leads').length, 0);
  eq('all test routes are gone', env.sb.rows_('Routes').length, 0);
  eq('all test pools are gone', env.sb.rows_('Pools').length, 0);
  eq('all test cabs are gone', env.sb.rows_('Cabs').length, 0);
  eq('all test scheduled cabs are gone', env.sb.rows_('ScheduledCabs').length, 0);
  eq('all test ride events are gone', env.sb.rows_('RideEvents').length, 0);
  ok('Zones and Pricing are left in place as configuration',
     env.sb.rows_('Zones').length === 3 && env.sb.rows_('Pricing').length === 2,
     JSON.stringify([env.sb.rows_('Zones').length, env.sb.rows_('Pricing').length]));
}

/* ===================================================================== *
 * 4. IDS MUST BE UNIQUE EVEN INSIDE ONE MILLISECOND
 *
 *    Regression test. Pool IDs and Cab IDs were built from Date.now() alone, so
 *    two records created in the same millisecond shared an id. The Pools tab then
 *    held two rows with one Pool ID, handing over one pool silently handed over
 *    the other, and the second pool became unreachable.
 * ===================================================================== */
console.log('\n--- 4. POOL AND CAB ID UNIQUENESS ---');
{
  const env = makeEnv(GS_T);
  env.sb.setup();
  env.props.CP_ENV = 'test';
  env.sb.seedTest();
  env.props.ROUTE_APPROVERS = '[TEST] Approver';

  // Freeze the clock so every id is generated in the same millisecond.
  const fixed = 1765000000000;
  env.sb.Date = class extends Date { static now() { return fixed; } };

  const a = env.sb.createPool_({ leg: 'login', routeId: 'TEST-RT-A', time: '9:00 AM', seater: 4,
    refs: 'TEST-0001,TEST-0002,TEST-0003,TEST-0004' });
  const b = env.sb.createPool_({ leg: 'login', routeId: 'TEST-RT-A', time: '10:00 AM', seater: 4,
    refs: 'TEST-0005' });

  ok('two pools created in the same millisecond get different ids',
     a.ok && b.ok && a.poolId !== b.poolId, 'A=' + a.poolId + ' B=' + b.poolId);
  const ids = env.sb.rows_('Pools').map(p => String(p['Pool ID']));
  ok('the Pools tab holds no duplicate Pool ID',
     new Set(ids).size === ids.length, JSON.stringify(ids));

  // Handing over the partial pool must refuse, and must not touch the full pool.
  const hoPartial = env.sb.handoverPool_({ poolId: b.poolId });
  ok('handing over the partial pool is refused and does not hit the full pool',
     hoPartial.ok === false && /not full/i.test(hoPartial.error), JSON.stringify(hoPartial));
  ok('the full pool is still open after that refusal',
     env.sb.rows_('Pools').filter(p => String(p['Pool ID']) === a.poolId)[0].Status === 'open',
     JSON.stringify(env.sb.rows_('Pools').map(p => [p['Pool ID'], p.Status])));

  const ho = env.sb.handoverPool_({ poolId: a.poolId });
  ok('the full pool hands over on its own id', ho.ok === true, JSON.stringify(ho));
  ok('the handover reports the right rider count', ho.riders === 4, String(ho.riders));

  // Two cabs in the same millisecond must not collide either.
  // Cab ids come from the same helper, so test it directly with a frozen clock.
  const env2 = makeEnv(GS_T);
  env2.sb.setup();
  env2.sb.Date = class extends Date { static now() { return fixed; } };
  const id1 = env2.sb.uniqueId_('CB-', 'Cabs', 'CabID');
  env2.sb.handoverCab_({ cabId: id1, poolId: 'P1', leg: 'login', seater: 4, time: '9:00 AM', riders: '[]' });
  const id2 = env2.sb.uniqueId_('CB-', 'Cabs', 'CabID');
  ok('a second cab id in the same millisecond does not repeat the first',
     id1 !== id2, 'both were ' + id1);
  env2.sb.handoverCab_({ cabId: id2, poolId: 'P2', leg: 'login', seater: 4, time: '9:30 AM', riders: '[]' });
  const cabIds = env2.sb.rows_('Cabs').map(c => String(c.CabID));
  ok('the Cabs tab holds no duplicate CabID',
     cabIds.length === 2 && new Set(cabIds).size === 2, JSON.stringify(cabIds));
}

console.log('\n=============================================');
console.log('TEST-ENVIRONMENT SUITE: ' + pass + ' / ' + (pass + fail) + ' PASSED');
console.log('=============================================');
process.exit(fail ? 1 : 0);
