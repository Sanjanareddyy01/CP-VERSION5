/**
 * CommutePro — Ops module (STAGING ONLY, not deployed). Fourth file next to Code.gs, Routes.gs, Pooling.gs.
 * handoverPool: pool -> real cab with timers. setWaitlist: waitlist <-> filling with service-area checks.
 * setZone / setPrice: Zones and Pricing are the authoritative configuration; changes persist to the sheet.
 */

/** Price per rider per day for this rider's zones and the pool's seater. Ambiguous or missing = refuse. */
function priceFor_(lead, seater, pricing, zones) {
  var col = seater + ' seater';
  var homes = zonesFromLabel_(lead['Home'], zones.pickup).map(function (z) { return z.toLowerCase(); });
  var offs = zonesFromLabel_(lead['Office'], zones.drop).map(function (z) { return z.toLowerCase(); });
  var vals = [];
  pricing.forEach(function (r) {
    if (homes.indexOf(String(r['Home zone']).toLowerCase()) >= 0 && offs.indexOf(String(r['Office zone']).toLowerCase()) >= 0) {
      var v = Number(r[col]);
      if (v > 0 && vals.indexOf(v) < 0) vals.push(v);
    }
  });
  if (vals.length !== 1) return { ok: false, reason: vals.length ? 'price_ambiguous' : 'price_missing' };
  return { ok: true, perDay: vals[0] };
}

function handoverPool_(p) {
  var poolId = String(p.poolId || '').trim();
  if (!poolId) return { ok: false, error: 'poolId is required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shP = ss.getSheetByName('Pools'), pool = shP ? rows_('Pools').filter(function (r) { return String(r['Pool ID']) === poolId; })[0] : null;
    if (!pool) return { ok: false, error: 'Pool not found: ' + poolId };
    if (String(pool['Status']).toLowerCase() !== 'open') return { ok: false, error: 'Only an open pool can be handed over' };
    var j; try { j = JSON.parse(String(pool['Riders'] || '{}')); } catch (e) { return { ok: false, error: 'Pool record is unreadable' }; }
    var seater = Number(pool['Seater']), members = j.members || [], leg = j.leg;

    /* A pool is full when every seat is taken and no two riders hold the same seat on
       the same day. It is NOT required that every seat is occupied on all five weekdays:
       a rider who travels Monday to Wednesday has bought a seat for Monday to Wednesday,
       and demanding seater x 5 seat-days refused pools the board correctly showed as
       full — four riders at three days each is twelve of twenty, and the handover died
       with no visible reason. Part-week seats are the product, not an incomplete pool. */
    var cells = {}, clash = false, clashAt = '';
    var seats = {};
    members.forEach(function (m) {
      seats[m.seat] = true;
      (m.days || []).forEach(function (d) {
        var k = m.seat + '|' + d;
        if (cells[k]) { clash = true; if (!clashAt) clashAt = 'seat ' + m.seat + ' on ' + d; }
        cells[k] = true;
      });
    });
    if (clash) return { ok: false, error: 'Two riders hold the same seat on the same day (' + clashAt + ')' };

    var seatsTaken = Object.keys(seats).length;
    if (seatsTaken !== seater) {
      return { ok: false, error: 'Pool is not full: ' + seatsTaken + ' of ' + seater + ' seats taken' };
    }
    /* Every seat must carry at least one travelling day, or it is a seat in name only. */
    var emptySeats = [];
    Object.keys(seats).forEach(function (s) {
      var any = members.some(function (m) { return String(m.seat) === String(s) && (m.days || []).length; });
      if (!any) emptySeats.push(s);
    });
    if (emptySeats.length) {
      return { ok: false, error: 'Seat ' + emptySeats.join(', ') + ' has no travelling days booked' };
    }
    var covered = Object.keys(cells).length;

    var routes = rows_('Routes'), route = routes.filter(function (r) { return String(r['RouteID']) === String(j.routeId); })[0];
    if (!route || String(route['Status']) !== 'approved') return { ok: false, error: 'The route for this pool is no longer approved' };
    var zones = routeZoneLists_(), lim = routeLimits_(), pricing = rows_('Pricing');
    var inCabs = {};
    rows_('Cabs').forEach(function (c) {
      if (String(c['Status']).toLowerCase() === 'dismissed') return;
      try { JSON.parse(String(c['RidersJSON'] || '[]')).forEach(function (x) { if (x && x.cus) inCabs[x.cus + '|' + c['Leg'] + '|' + normTimeStr_(String(c['Time']))] = true; }); } catch (e) {}
    });
    var total = 0, riders = [], problems = [];
    members.forEach(function (m) {
      var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === m.ref; })[0];
      if (!lead) { problems.push(m.ref + ': rider not found'); return; }
      if (String(lead['Status']) !== 'filling') { problems.push(m.ref + ': status is ' + lead['Status'] + ', not filling'); return; }
      if (inCabs[m.ref + '|' + leg + '|' + j.time]) { problems.push(m.ref + ': already in a cab'); return; }
      var rm = checkRouteMatch_(lead, leg, route, zones, lim);
      if (!rm.ok) { problems.push(m.ref + ': ' + rm.reason); return; }
      var pr = priceFor_(lead, seater, pricing, zones);
      if (!pr.ok) { problems.push(m.ref + ': ' + pr.reason); return; }
      total += pr.perDay * m.days.length;
      riders.push({ cus: m.ref, seat: 'Seat ' + m.seat, st: 'none', utr: '' });
    });
    if (problems.length) return { ok: false, error: 'Cannot hand over: ' + problems.join('; ') };

    var cabId = String(p.cabId || uniqueId_('CB-', 'Cabs', 'CabID'));
    var shC = ss.getSheetByName('Cabs') || ensureSheet_(ss, 'Cabs');
    if (rows_('Cabs').some(function (c) { return String(c['CabID']) === cabId; })) return { ok: false, error: 'Cab ' + cabId + ' already exists.' };
    var handedAt = nowIso_();
    riders.forEach(function (r) { r.timerStart = handedAt; });
    var stops = routeStopsOf_(String(route['RouteID'])), last = stops.length ? String(stops[stops.length - 1]['Zone']) : '';
    routeAppend_(shC, { CabID: cabId, PoolID: poolId, Leg: leg, Seater: seater, Time: String(pool['Login time']),
      Route: String(route['PickupZones']).split('|').join(' / ') + (last ? ' \u2192 ' + last : ''), Venue: last, Price: total,
      HandedAt: handedAt, Status: 'handed', RidersJSON: JSON.stringify(riders), AllottedDate: '' });
    routeSetCells_(shP, rowNoByCol_(shP, 'Pool ID', poolId), { Status: 'handed' });
    return { ok: true, cabId: cabId, poolId: poolId, price: total, riders: riders.length,
             handedAt: handedAt, seats: seater, seatDays: covered, seatDaysMax: seater * POOL_DAYS.length };
  } finally { lock.releaseLock(); }
}

function setWaitlist_(p) {
  var ref = String(p.ref || '').trim(), to = String(p.status || '').toLowerCase();
  if (!ref || (to !== 'waitlist' && to !== 'filling')) return { ok: false, error: 'ref and status (waitlist or filling) are required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Leads');
    var n = sh ? rowNoByCol_(sh, 'Ref', ref) : -1;
    if (n < 0) return { ok: false, error: 'Rider not found: ' + ref };
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === ref; })[0], cur = String(lead['Status']);
    if (cur === to) return { ok: true, ref: ref, status: to, unchanged: true };
    if (cur !== 'waitlist' && cur !== 'filling') return { ok: false, error: 'A rider with status "' + cur + '" cannot be moved here' };
    if (to === 'filling') {
      var z = routeZoneLists_();
      if (!zonesFromLabel_(lead['Home'], z.pickup).length) return { ok: false, error: 'Home is not in an active pickup zone, so this rider cannot enter pooling' };
      if (!zonesFromLabel_(lead['Office'], z.drop).length) return { ok: false, error: 'Office is not in an active drop zone, so this rider cannot enter pooling' };
    }
    routeSetCells_(sh, n, { Status: to, Updated: nowIso_() });
    return { ok: true, ref: ref, status: to };
  } finally { lock.releaseLock(); }
}

/**
 * A zone is a circle: a centre and a radius. Without geometry the rider link cannot
 * decide whether a dropped pin is in area, so lat, lng and radius are stored here and
 * are the single source of truth for both panels. Geometry is optional on this call so
 * an activate/deactivate toggle does not have to resend it; rows that have never been
 * given a centre are reported by zonesMissingGeometry_ rather than silently treated as
 * "nobody is in area".
 */
function setZone_(p) {
  var zone = String(p.zone || '').trim(), type = String(p.type || ''), active = String(p.active || '');
  if (!zone || (type !== 'Pickup' && type !== 'Drop') || (active !== 'Yes' && active !== 'No')) return { ok: false, error: 'zone, type (Pickup or Drop) and active (Yes or No) are required' };

  var hasGeo = (p.lat !== undefined && p.lat !== null && p.lat !== '') ||
               (p.lng !== undefined && p.lng !== null && p.lng !== '') ||
               (p.radiusKm !== undefined && p.radiusKm !== null && p.radiusKm !== '');
  var lat, lng, radiusKm;
  if (hasGeo) {
    lat = Number(p.lat); lng = Number(p.lng); radiusKm = Number(p.radiusKm);
    /* Hyderabad sits near 17.4 N, 78.5 E, but the bounds below are deliberately the whole
       globe minus nonsense: the product may well open in another city. */
    if (!isFinite(lat) || lat < -90 || lat > 90) return { ok: false, error: 'lat must be a number between -90 and 90' };
    if (!isFinite(lng) || lng < -180 || lng > 180) return { ok: false, error: 'lng must be a number between -180 and 180' };
    if (!isFinite(radiusKm) || radiusKm <= 0 || radiusKm > 50) return { ok: false, error: 'radiusKm must be a number greater than 0 and no more than 50' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Zones') || ensureSheet_(ss, 'Zones');
    /* A Zones tab created before geometry existed has no Lat/Lng/RadiusKm columns, and
       without them the write below would be dropped on the floor. */
    ensureColumns_(ss, 'Zones');
    var existing = rows_('Zones'), idx = -1;
    existing.forEach(function (r, i) { if (String(r['Zone']).toLowerCase() === zone.toLowerCase() && String(r['Type']) === type) idx = i; });
    if (active === 'No') {
      var inUse = rows_('Routes').filter(function (r) { return String(r['Status']) === 'approved' &&
        (String(r['PickupZones']).toLowerCase().split('|').indexOf(zone.toLowerCase()) >= 0 ||
         routeStopsOf_(String(r['RouteID'])).some(function (s) { return String(s['Zone']).toLowerCase() === zone.toLowerCase(); })); });
      if (inUse.length) return { ok: false, error: 'Zone is used by approved route(s): ' + inUse.map(function (r) { return r['RouteID']; }).join(', ') + '. Retire them first.' };
    }
    if (idx >= 0) {
      var patch = { Active: active };
      if (hasGeo) { patch.Lat = lat; patch.Lng = lng; patch.RadiusKm = radiusKm; }
      routeSetCells_(sh, idx + 2, patch);
    } else {
      var row = { Zone: zone, Type: type, Active: active };
      if (hasGeo) { row.Lat = lat; row.Lng = lng; row.RadiusKm = radiusKm; }
      routeAppend_(sh, row);
    }
    var out = { ok: true, zone: zone, type: type, active: active, created: idx < 0 };
    if (hasGeo) { out.lat = lat; out.lng = lng; out.radiusKm = radiusKm; }
    else if (idx < 0) out.warning = 'Zone created without a centre. Set its latitude, longitude and radius before riders can be matched to it.';
    return out;
  } finally { lock.releaseLock(); }
}

function setPrice_(p) {
  var home = String(p.homeZone || '').trim(), off = String(p.officeZone || '').trim(), seater = Number(p.seater), price = Number(p.price);
  if (!home || !off || [3, 4, 6].indexOf(seater) < 0 || !(price > 0) || price > 5000 || Math.floor(price) !== price)
    return { ok: false, error: 'homeZone, officeZone, seater (3, 4 or 6) and a whole-number price from 1 to 5000 are required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Pricing') || ensureSheet_(ss, 'Pricing');
    var z = rows_('Zones');
    var has = function (name, type) { return z.some(function (r) { return String(r['Zone']).toLowerCase() === name.toLowerCase() && String(r['Type']) === type; }); };
    if (!has(home, 'Pickup') || !has(off, 'Drop')) return { ok: false, error: 'Both zones must exist in the Zones tab (home = Pickup, office = Drop)' };
    var idx = -1;
    rows_('Pricing').forEach(function (r, i) { if (String(r['Home zone']).toLowerCase() === home.toLowerCase() && String(r['Office zone']).toLowerCase() === off.toLowerCase()) idx = i; });
    var col = seater + ' seater';
    if (idx >= 0) routeSetCells_(sh, idx + 2, (function () { var o = {}; o[col] = price; return o; })());
    else { var o2 = { 'Home zone': home, 'Office zone': off }; o2[col] = price; routeAppend_(sh, o2); }
    return { ok: true, homeZone: home, officeZone: off, seater: seater, price: price, created: idx < 0 };
  } finally { lock.releaseLock(); }
}

/* ---------------- Rider Panel status (public, but only for the rider whose ref AND phone match) ---------------- */
function riderStatus_(p) {
  var ref = String(p.ref || '').trim(), digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  if (!ref || digits.length < 10) return { ok: false, error: 'ref and phone are required' };
  var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === ref; })[0];
  if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) return { ok: false, error: 'No matching rider' };
  var sched = rows_('ScheduledCabs'), cabs = [];
  rows_('Cabs').forEach(function (c) {
    var arr; try { arr = JSON.parse(String(c['RidersJSON'] || '[]')); } catch (e) { return; }
    var seat = arr.filter(function (x) { return x && String(x.cus) === ref; })[0];
    if (!seat) return;
    var dismissed = String(c['Status']).toLowerCase() === 'dismissed';
    var h = seat.timerStart ? (Date.now() - Date.parse(seat.timerStart)) / 3600000 : null;
    var al = dismissed ? null : sched.filter(function (s) { return String(s['CabID']) === String(c['CabID']); })[0];
    /* How many seats this cab actually holds and how many are actually taken. The rider
       link needs these to draw the seat row honestly: without them it had nothing to go
       on and painted every other seat as "Booked", telling a rider their cab was full
       when nobody else was in it. Counts only — never another rider's name or number. */
    var seatsTotal = Number(c['Seater']) || arr.length || 0;
    var seatsTaken = arr.filter(function (x) { return x && x.cus; }).length;
    var seatsPaid  = arr.filter(function (x) { return x && String(x.st || '').toLowerCase() === 'verified'; }).length;

    cabs.push({ cabId: c['CabID'], leg: c['Leg'], time: c['Time'], route: c['Route'], cabStatus: c['Status'], seat: seat.seat || '', payment: seat.st || '',
      seatsTotal: seatsTotal, seatsTaken: seatsTaken, seatsPaid: seatsPaid,
      timerStart: seat.timerStart || '', hoursLeft: h === null || isNaN(h) ? null : Math.max(0, Math.round((24 - h) * 10) / 10),
      allotment: al ? { driverName: al['DriverName'], driverPhone: al['DriverPhone'], plate: al['VehiclePlate'], cabType: al['CabType'],
        otpMorning: al['OTPMorning'], otpEvening: al['OTPEvening'], startDate: al['StartDate'], endDate: al['EndDate'] } : null });
  });
  /* Which pool, if any, the office has put this rider in, and how full it is.
     Without this the rider link had no way to tell "nobody has pooled you yet" from
     "your pool is full", so it let the rider decide — and a rider who pressed a button
     was shown a full pool and a confirmed cab that did not exist. Pooling is the
     office's decision, and this is how the link is told what that decision was.
     Counts and status only; never another rider's name, number or reference. */
  var pools = [];
  rows_('Pools').forEach(function (pr) {
    var j; try { j = JSON.parse(String(pr['Riders'] || '{}')); } catch (e) { return; }
    var members = j.members || (Array.isArray(j) ? j : []);
    var mine = members.filter(function (m) { return m && String(m.ref) === ref; })[0];
    if (!mine) return;
    var seater = Number(pr['Seater']) || 0;
    var taken = members.filter(function (m) { return m && m.ref; }).length;
    var seatsUsed = {};
    members.forEach(function (m) { if (m && m.seat) seatsUsed[m.seat] = true; });
    var status = String(pr['Status'] || '').toLowerCase();
    pools.push({
      poolId: String(pr['Pool ID'] || ''),
      leg: String(j.leg || ''),
      time: String(pr['Login time'] || j.time || ''),
      seater: seater,
      seatsTaken: Object.keys(seatsUsed).length || taken,
      riders: taken,
      mySeat: mine.seat || '',
      myDays: mine.days || [],
      status: status,
      /* "full" is a statement about seats, and it is the ONLY thing that may put the
         words "your pool is full" in front of a rider. */
      full: seater > 0 && Object.keys(seatsUsed).length >= seater,
      /* The office has handed this pool over to a real cab. */
      handed: status === 'handed'
    });
  });

  return { ok: true, ref: ref, status: String(lead['Status']), pay: payStatus_(ref), cabs: cabs, pools: pools };
}

/** Admin: does the hourly expiry trigger exist on THIS project? (run it on staging to verify) */
function triggerStatus_() {
  var t = ScriptApp.getProjectTriggers().filter(function (x) { return x.getHandlerFunction() === 'checkExpiredTimers'; });
  return { ok: true, installed: t.length === 1, count: t.length, intervalHours: t.length ? (t[0].getIntervalHours ? t[0].getIntervalHours() : null) : null,
    note: t.length === 0 ? 'Missing: run setup() once from the Apps Script editor.' : t.length > 1 ? 'Duplicates found: remove extras in Triggers.' : '' };
}

/* ---------------- Rider check-in/check-out persistence ---------------- */
function recordRideEvent_(p) {
  var ref = String(p.ref || '').trim();
  var digits = String(p.phone || '').replace(/\D/g, '').slice(-10);
  var event = String(p.event || '').trim().toLowerCase();
  if (!ref || digits.length < 10 || !event) {
    return { ok: false, error: 'ref, phone, and event are required' };
  }
  if (['checkin', 'checkout', 'onride', 'done'].indexOf(event) < 0) {
    return { ok: false, error: 'Invalid event type. Supported: checkin, checkout' };
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lead = rows_('Leads').filter(function (l) { return String(l['Ref']) === ref; })[0];
    if (!lead || String(lead['WhatsApp']).replace(/\D/g, '').slice(-10) !== digits) {
      return { ok: false, error: 'No matching rider' };
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shEvents = ss.getSheetByName('RideEvents') || ensureSheet_(ss, 'RideEvents');
    var evId = 'EV-' + Date.now().toString(36).toUpperCase();
    var now = nowIso_();
    routeAppend_(shEvents, {
      'EventID': evId,
      'Ref': ref,
      'Name': lead['Name'] || '',
      'Phone': lead['WhatsApp'] || '',
      'Event': event,
      'Timestamp': now,
      'Status': 'recorded'
    });
    return { ok: true, eventId: evId, ref: ref, event: event, recordedAt: now };
  } finally {
    lock.releaseLock();
  }
}
