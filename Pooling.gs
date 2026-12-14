/**
 * CommutePro — Pooling module.
 * Groups riders by approved routes, schedule compatibility, and seater capacity.
 * Enforces seat x weekday grid coverage and reports detour limits.
 */

var POOL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

/**
 * Reads the exact weekdays a rider travels.
 *
 * Owner-agreed rules:
 *   - "Other timings" wins only when it actually names a day; otherwise "Days" is used.
 *     When neither source carries day text at all, the pool default is Mon to Fri.
 *   - The text is split into segments on "·", "/", ";" and newlines, because the rider
 *     panel writes one segment per timing, e.g.
 *       "Reach office 9:00 AM on Mon to Fri · Leave office 6:30 PM on Mon, Wed".
 *     Each segment is read on its own and the results are unioned.
 *   - Inside a segment, a RANGE exists only when exactly two day tokens are joined by an
 *     explicit "to", "through", "till", "until", "-", "–" or "—". Everything else is a
 *     literal list, so "Mon-Wed-Fri" is Mon, Wed, Fri and never Mon, Tue, Wed, Fri.
 *   - A comma list is never widened into a range.
 *   - Saturday or Sunday anywhere means the rider cannot join a weekday pool (existing rule).
 *   - Text that names no readable day gives no days. Single letters ("M W F") are
 *     deliberately NOT read as days, because "T" is ambiguous between Tue and Thu and a
 *     wrong day is worse than no day.
 */
var DAY_CANON_ = [
  { key: 'Mon', re: /^(?:mon|monday)$/i },
  { key: 'Tue', re: /^(?:tue|tues|tuesday)$/i },
  { key: 'Wed', re: /^(?:wed|weds|wednesday)$/i },
  { key: 'Thu', re: /^(?:thu|thur|thurs|thursday)$/i },
  { key: 'Fri', re: /^(?:fri|friday)$/i }
];

var DAY_WORD_RE_ = /(?:^|[^a-z])(?:mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday|sun|sunday)(?:$|[^a-z])/i;
var WEEKEND_RE_ = /(?:^|[^a-z])(?:sat|saturday|sun|sunday)(?:$|[^a-z])/i;
var RANGE_SEP_RE_ = /^\s*(?:to|through|till|until|-|–|—)\s*$/i;

function canonDay_(word) {
  for (var i = 0; i < DAY_CANON_.length; i++) {
    if (DAY_CANON_[i].re.test(word)) return DAY_CANON_[i].key;
  }
  return '';
}

function namesAnyDay_(s) {
  return DAY_WORD_RE_.test(String(s || ''));
}

/** Day tokens inside one segment, in order, each remembering the text just before it. */
function dayTokens_(s) {
  var re = /[a-z]+/gi, m, out = [], lastEnd = 0;
  while ((m = re.exec(s)) !== null) {
    var key = canonDay_(m[0]);
    if (key) {
      out.push({ key: key, sep: s.slice(lastEnd, m.index) });
      lastEnd = m.index + m[0].length;
    }
  }
  return out;
}

/** Days named by a single segment. Returns null when the segment is unreadable. */
function daysInSegment_(seg) {
  var toks = dayTokens_(seg);
  if (!toks.length) return null;

  var set = {};
  if (toks.length === 2 && RANGE_SEP_RE_.test(toks[1].sep)) {
    var a = POOL_DAYS.indexOf(toks[0].key), b = POOL_DAYS.indexOf(toks[1].key);
    if (a < 0 || b < 0 || a > b) return null; // reversed or unusable range
    for (var i = a; i <= b; i++) set[POOL_DAYS[i]] = true;
    return set;
  }

  toks.forEach(function (t) { set[t.key] = true; });
  return set;
}

function parseDaysFromLead_(lead) {
  var ot = String((lead && lead['Other timings']) || '').trim();
  var dy = String((lead && lead['Days']) || '').trim();

  // "Other timings" only takes precedence when it actually names a day.
  var src = namesAnyDay_(ot) ? ot : dy;

  // Neither field carries day text -> pool default.
  if (!src) return POOL_DAYS.slice();

  // Existing rule: a weekend request cannot join a Mon-Fri pool.
  if (WEEKEND_RE_.test(src)) return [];

  var segs = src.split(/[·\/;\n\r]+/);
  var union = {}, readAny = false;
  for (var i = 0; i < segs.length; i++) {
    var got = daysInSegment_(segs[i]);
    if (!got) continue;
    readAny = true;
    for (var k in got) if (got[k]) union[k] = true;
  }

  if (!readAny) return []; // unreadable
  return POOL_DAYS.filter(function (d) { return union[d]; });
}

function parseTimeFromLead_(lead, leg) {
  var s = '';
  if (leg === 'logout') {
    s = String(lead['Logout time'] || lead['Other timings'] || lead['Time'] || '').trim();
  } else {
    s = String(lead['Login time'] || lead['Other timings'] || lead['Time'] || '').trim();
  }
  var m = s.match(/(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
  return m ? m[1].toUpperCase() : (leg === 'logout' ? '6:30 PM' : '9:00 AM');
}

function haversineDistKm_(lat1, lon1, lat2, lon2) {
  var R = 6371;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLon = (lon2 - lon1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
          Math.sin(dLon / 2) * Math.sin(dLon / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function poolPlan_(p) {
  var leads = rows_('Leads');
  var routes = rows_('Routes').filter(function (r) { return String(r['Status']) === 'approved'; });
  var zones = routeZoneLists_();
  var lim = routeLimits_();

  var skippedByStatus = { waitlist: 0 };
  var candidates = [];

  // Exclude riders already allocated in open pools or non-dismissed cabs
  var allocated = {};
  rows_('Pools').forEach(function (pool) {
    var pSt = String(pool['Status']).toLowerCase();
    if (pSt === 'closed' || pSt === 'dismissed' || pSt === 'inactive') return;
    try {
      var j = JSON.parse(String(pool['Riders'] || '{}'));
      (j.members || []).forEach(function (m) {
        if (m && m.ref) allocated[m.ref] = 'already_allocated';
      });
    } catch (e) {}
  });

  rows_('Cabs').forEach(function (cab) {
    if (String(cab['Status']).toLowerCase() === 'dismissed') return;
    try {
      var rList = JSON.parse(String(cab['RidersJSON'] || '[]'));
      rList.forEach(function (r) {
        if (r && r.cus) allocated[r.cus] = 'already_allocated';
      });
    } catch (e) {}
  });

  var excluded = [];

  leads.forEach(function (lead) {
    var ref = String(lead['Ref'] || '').trim();
    var st = String(lead['Status'] || '').toLowerCase();
    if (st === 'waitlist') {
      skippedByStatus.waitlist++;
      return;
    }
    if (st !== 'filling') {
      return;
    }
    if (allocated[ref]) {
      excluded.push({ ref: ref, reason: 'already_allocated' });
      return;
    }
    candidates.push(lead);
  });

  var groups = [];

  routes.forEach(function (route) {
    var routeId = String(route['RouteID']);
    var leg = String(route['Direction'] || 'login').toLowerCase();
    var stops = routeStopsOf_(routeId);

    // Filter candidates matching this route
    var matching = [];
    candidates.forEach(function (cand) {
      var ref = String(cand['Ref'] || '').trim();
      var rm = checkRouteMatch_(cand, leg, route, zones, lim);
      if (!rm.ok) {
        if (!excluded.some(function (e) { return e.ref === ref; })) {
          excluded.push({ ref: ref, reason: rm.reason });
        }
        return;
      }

      var days = parseDaysFromLead_(cand);
      if (!days.length) {
        if (!excluded.some(function (e) { return e.ref === ref; })) {
          excluded.push({ ref: ref, reason: 'incompatible_days' });
        }
        return;
      }

      // Check 2.5 km corridor distance on GPS pins; flag missing GPS explicitly instead of skipping
      var startLat = Number(route['StartLat']), startLng = Number(route['StartLng']);
      var hasStart = !isNaN(startLat) && !isNaN(startLng) && startLat !== 0;

      // Check pickup pin: Home pin for login, Office pin for logout
      var pickupPinStr = (leg === 'logout') ? cand['Office pin'] : cand['Home pin'];
      if (hasStart) {
        var pParts = pickupPinStr ? String(pickupPinStr).split(',').map(Number) : [];
        if (pParts.length !== 2 || isNaN(pParts[0]) || isNaN(pParts[1])) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            excluded.push({ ref: ref, reason: 'missing_gps_pin' });
          }
          return;
        }
        var pDist = haversineDistKm_(pParts[0], pParts[1], startLat, startLng);
        if (pDist > 2.5) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            excluded.push({ ref: ref, reason: 'corridor_detour_exceeded' });
          }
          return;
        }
      }

      // Check drop pin: Office pin for login, Home pin for logout
      var dropPinStr = (leg === 'logout') ? cand['Home pin'] : cand['Office pin'];
      if (stops.length) {
        var dParts = dropPinStr ? String(dropPinStr).split(',').map(Number) : [];
        if (dParts.length !== 2 || isNaN(dParts[0]) || isNaN(dParts[1])) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            excluded.push({ ref: ref, reason: 'missing_gps_pin' });
          }
          return;
        }
        var nearest = 9999;
        stops.forEach(function (st) {
          var stLat = Number(st.Lat), stLng = Number(st.Lng);
          if (!isNaN(stLat) && !isNaN(stLng)) {
            var d = haversineDistKm_(dParts[0], dParts[1], stLat, stLng);
            if (d < nearest) nearest = d;
          }
        });
        if (nearest > 2.5) {
          if (!excluded.some(function (e) { return e.ref === ref; })) {
            excluded.push({ ref: ref, reason: 'route_mismatch' });
          }
          return;
        }
      }

      matching.push(cand);
    });

    // Group matching candidates by seater and time
    if (matching.length) {
      var buckets = {};
      matching.forEach(function (cand) {
        var seater = Number(cand['Seater']) || 4;
        var time = parseTimeFromLead_(cand, leg);
        var key = seater + '|' + time;
        if (!buckets[key]) buckets[key] = { seater: seater, time: time, list: [] };
        buckets[key].list.push(cand);
      });

      Object.keys(buckets).forEach(function (k) {
        var b = buckets[k];
        var seater = b.seater;
        var time = b.time;
        var members = [];
        var grid = {}; // seat|day -> ref

        b.list.forEach(function (cand) {
          var ref = String(cand['Ref'] || '').trim();
          var days = parseDaysFromLead_(cand);

          // Find first seat (1..seater) where all days are free
          var assignedSeat = -1;
          for (var s = 1; s <= seater; s++) {
            var clash = false;
            for (var di = 0; di < days.length; di++) {
              if (grid[s + '|' + days[di]]) {
                clash = true;
                break;
              }
            }
            if (!clash) {
              assignedSeat = s;
              break;
            }
          }

          if (assignedSeat > 0) {
            days.forEach(function (d) {
              grid[assignedSeat + '|' + d] = ref;
            });
            members.push({ ref: ref, seat: assignedSeat, days: days });
          } else {
            excluded.push({ ref: ref, reason: 'no_available_seat' });
          }
        });

        var covered = Object.keys(grid).length;
        var isFull = covered === (seater * POOL_DAYS.length);

        groups.push({
          routeId: routeId,
          leg: leg,
          time: time,
          seater: seater,
          members: members,
          full: isFull
        });
      });
    }
  });

  /* A rider who failed to match one route but was pooled on another must NOT appear
     in the excluded list. Exclusions are recorded per route as the routes are walked,
     so with more than one approved route the raw list contains riders who did get a
     seat. Drop those, or the admin panel shows a rider as both pooled and excluded. */
  var pooledRefs = {};
  groups.forEach(function (g) {
    g.members.forEach(function (m) { pooledRefs[String(m.ref)] = true; });
  });
  excluded = excluded.filter(function (e) { return !pooledRefs[String(e.ref)]; });

  return {
    ok: true,
    groups: groups,
    excluded: excluded,
    skippedByStatus: skippedByStatus,
    limits: {
      enforced: [
        { limit: 'Pickup zone corridor boundary', description: 'Riders must originate within approved pickup zones (origin distance <= 2.5 km from start pin when provided)' },
        { limit: 'Office corridor drop sequence', description: 'Stops strictly followed in approved sequence (nearest stop distance <= 2.5 km when pins provided; distinguishes point-to-stop from polyline corridor)' }
      ],
      notEnforced: [
        { limit: 'Real-time traffic detour duration limit', reason: 'Live traffic matrix API not available in offline spreadsheet mode' },
        { limit: 'Dynamic waypoint reordering limit', reason: 'Dynamic TSP route optimization not available without active Google Maps fleet license' }
      ],
      warningOnly: [
        { limit: 'Travel-time detour duration threshold', reason: 'Missing agreed owner threshold for maximum detour travel minutes (flagged for owner decision)' },
        { limit: 'Full route polyline cross-track corridor validation', reason: 'Dynamic perpendicular cross-track corridor distance along decoded polyline requires runtime Google Routes API polyline decoding (distinguished from origin/stop radius checks)' }
      ]
    }
  };
}

function createPool_(p) {
  var leg = String(p.leg || 'login').toLowerCase();
  var routeId = String(p.routeId || '').trim();
  var time = String(p.time || '9:00 AM').trim();
  var seater = Number(p.seater) || 4;
  var refsStr = String(p.refs || '').trim();

  if (!routeId || !refsStr) {
    return { ok: false, error: 'leg, routeId, time, seater, and refs are required' };
  }

  var refs = refsStr.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var routes = rows_('Routes');
    var route = routes.filter(function (r) { return String(r['RouteID']) === routeId; })[0];
    if (!route || String(route['Status']) !== 'approved') {
      return { ok: false, error: 'The route for this pool is no longer approved' };
    }

    // 1. Enforce route direction consistency between route, pool and leg
    var routeDir = String(route['Direction'] || 'login').toLowerCase();
    if (routeDir !== leg) {
      return { ok: false, error: 'Route direction mismatch: route direction is ' + routeDir + ' but pool leg requested is ' + leg };
    }

    var zones = routeZoneLists_();
    var lim = routeLimits_();
    var stops = routeStopsOf_(routeId);

    // 2. Validate existing allocations inside the locked operation
    var inPools = {};
    rows_('Pools').forEach(function (pl) {
      var pSt = String(pl['Status']).toLowerCase();
      if (pSt === 'closed' || pSt === 'dismissed' || pSt === 'inactive') return;
      try {
        var j = JSON.parse(String(pl['Riders'] || '{}'));
        (j.members || []).forEach(function (m) {
          if (m && m.ref) inPools[m.ref] = true;
        });
      } catch (e) {}
    });

    var inCabs = {};
    rows_('Cabs').forEach(function (cab) {
      if (String(cab['Status']).toLowerCase() === 'dismissed') return;
      try {
        var rList = JSON.parse(String(cab['RidersJSON'] || '[]'));
        rList.forEach(function (r) {
          if (r && r.cus) inCabs[r.cus] = true;
        });
      } catch (e) {}
    });

    var leads = rows_('Leads');
    var members = [];
    var grid = {};
    var processedInBatch = {};

    for (var i = 0; i < refs.length; i++) {
      var ref = refs[i];

      // 3. Prevent duplicate allocations under concurrent or duplicate requests
      if (processedInBatch[ref]) {
        return { ok: false, error: 'Duplicate rider in pool request: ' + ref };
      }
      processedInBatch[ref] = true;

      if (inPools[ref]) {
        return { ok: false, error: 'Rider ' + ref + ' already in an open pool' };
      }
      if (inCabs[ref]) {
        return { ok: false, error: 'Rider ' + ref + ' already allocated in an active cab' };
      }

      var lead = leads.filter(function (l) { return String(l['Ref']) === ref; })[0];
      if (!lead) {
        return { ok: false, error: 'Rider not found: ' + ref };
      }

      // 4. Validate rider status inside locked operation
      var leadSt = String(lead['Status'] || '').toLowerCase();
      if (leadSt !== 'filling') {
        return { ok: false, error: 'Cannot pool rider ' + ref + ': status is ' + lead['Status'] + ' (must be filling)' };
      }

      var rm = checkRouteMatch_(lead, leg, route, zones, lim);
      if (!rm.ok) {
        return { ok: false, error: 'Cannot add rider ' + ref + ': ' + rm.reason };
      }

      // Enforce 2.5 km corridor distance on GPS pins and reject missing pins explicitly
      var startLat = Number(route['StartLat']), startLng = Number(route['StartLng']);
      var hasStart = !isNaN(startLat) && !isNaN(startLng) && startLat !== 0;

      var pickupPinStr = (leg === 'logout') ? lead['Office pin'] : lead['Home pin'];
      if (hasStart) {
        var pParts = pickupPinStr ? String(pickupPinStr).split(',').map(Number) : [];
        if (pParts.length !== 2 || isNaN(pParts[0]) || isNaN(pParts[1])) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': missing_gps_pin' };
        }
        var pDist = haversineDistKm_(pParts[0], pParts[1], startLat, startLng);
        if (pDist > 2.5) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': corridor_detour_exceeded' };
        }
      }

      var dropPinStr = (leg === 'logout') ? lead['Home pin'] : lead['Office pin'];
      if (stops.length) {
        var dParts = dropPinStr ? String(dropPinStr).split(',').map(Number) : [];
        if (dParts.length !== 2 || isNaN(dParts[0]) || isNaN(dParts[1])) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': missing_gps_pin' };
        }
        var nearest = 9999;
        stops.forEach(function (st) {
          var stLat = Number(st.Lat), stLng = Number(st.Lng);
          if (!isNaN(stLat) && !isNaN(stLng)) {
            var d = haversineDistKm_(dParts[0], dParts[1], stLat, stLng);
            if (d < nearest) nearest = d;
          }
        });
        if (nearest > 2.5) {
          return { ok: false, error: 'Cannot add rider ' + ref + ': corridor_detour_exceeded' };
        }
      }

      var days = parseDaysFromLead_(lead);
      var assignedSeat = -1;
      for (var s = 1; s <= seater; s++) {
        var clash = false;
        for (var di = 0; di < days.length; di++) {
          if (grid[s + '|' + days[di]]) {
            clash = true;
            break;
          }
        }
        if (!clash) {
          assignedSeat = s;
          break;
        }
      }

      if (assignedSeat > 0) {
        days.forEach(function (d) {
          grid[assignedSeat + '|' + d] = ref;
        });
        members.push({ ref: ref, seat: assignedSeat, days: days });
      } else {
        return { ok: false, error: 'No seat available for rider ' + ref };
      }
    }

    var covered = Object.keys(grid).length;
    var isFull = covered === (seater * POOL_DAYS.length);
    var poolId = uniqueId_('PL-', 'Pools', 'Pool ID');

    var shPools = ss.getSheetByName('Pools') || ensureSheet_(ss, 'Pools');
    var poolPayload = {
      poolId: poolId,
      routeId: routeId,
      leg: leg,
      time: time,
      seater: seater,
      members: members
    };

    routeAppend_(shPools, {
      'Pool ID': poolId,
      'Route': routeId,
      'Leg': leg,
      'Login time': time,
      'Seater': seater,
      'Status': 'open',
      'Riders': JSON.stringify(poolPayload),
      'Created': nowIso_()
    });

    return {
      ok: true,
      poolId: poolId,
      full: isFull,
      members: members
    };
  } finally {
    lock.releaseLock();
  }
}
