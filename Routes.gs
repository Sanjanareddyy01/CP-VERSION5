/**
 * CommutePro — Routes module.
 * Manages Google Routes API route computation, route proposals, approver authorization,
 * stop ordering, and zone validation.
 */

function listRoutes_(p) {
  var routes = rows_('Routes');
  return { ok: true, routes: routes };
}

function routeZoneLists_() {
  var rows = rows_('Zones');
  var p = [], d = [];
  rows.forEach(function (r) {
    if (String(r['Active'] || '').toLowerCase() === 'yes') {
      var name = String(r['Zone'] || '').trim();
      var type = String(r['Type'] || '').toLowerCase();
      if (type === 'pickup' && p.indexOf(name) < 0) p.push(name);
      if (type === 'drop' && d.indexOf(name) < 0) d.push(name);
    }
  });
  return { pickup: p, drop: d };
}

function zonesFromLabel_(label, allowedList) {
  if (!label || !allowedList) return [];
  var s = String(label).toLowerCase();
  var matched = [];
  allowedList.forEach(function (z) {
    var esc = z.toLowerCase().replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    var re = new RegExp('(?:^|[^a-z0-9])' + esc + '(?:$|[^a-z0-9])', 'i');
    if (re.test(s) && matched.indexOf(z) < 0) matched.push(z);
  });
  return matched;
}

function routeStopsOf_(routeId) {
  var rows = rows_('RouteStops');
  return rows.filter(function (r) {
    return String(r['RouteID']) === String(routeId);
  }).sort(function (a, b) {
    return Number(a['StopOrder'] || 0) - Number(b['StopOrder'] || 0);
  });
}

function routeLimits_() {
  return {
    maxPickupDetourKm: 5,
    maxPickupDetourMin: 15,
    maxDropDetourKm: 7,
    maxDropDetourMin: 20,
    maxRouteDurationMin: 90
  };
}

function checkRouteMatch_(lead, leg, route, zones, lim) {
  if (!lead || !route) return { ok: false, reason: 'invalid_args' };
  var pz = String(route['PickupZones'] || '').split('|').map(function (s) { return s.trim().toLowerCase(); });
  var stops = routeStopsOf_(String(route['RouteID'])).map(function (s) { return String(s['Zone'] || '').trim().toLowerCase(); });

  if (leg === 'login') {
    var leadHomes = zonesFromLabel_(lead['Home'], zones.pickup).map(function (z) { return z.toLowerCase(); });
    var leadOffices = zonesFromLabel_(lead['Office'], zones.drop).map(function (z) { return z.toLowerCase(); });

    if (!leadHomes.length) return { ok: false, reason: 'unknown_pickup_zone' };
    if (!leadOffices.length) return { ok: false, reason: 'unknown_destination_zone' };

    var homeMatch = leadHomes.some(function (h) { return pz.indexOf(h) >= 0; });
    var officeMatch = leadOffices.some(function (o) { return stops.indexOf(o) >= 0; });

    if (!homeMatch || !officeMatch) {
      return { ok: false, reason: 'route_mismatch' };
    }
    return { ok: true };
  } else {
    // logout leg (Office -> Home)
    var leadHomesOut = zonesFromLabel_(lead['Home'], zones.pickup).map(function (z) { return z.toLowerCase(); });
    var leadOfficesOut = zonesFromLabel_(lead['Office'], zones.drop).map(function (z) { return z.toLowerCase(); });

    if (!leadOfficesOut.length) return { ok: false, reason: 'unknown_pickup_zone' };
    if (!leadHomesOut.length) return { ok: false, reason: 'unknown_destination_zone' };

    var offMatch = leadOfficesOut.some(function (o) { return pz.indexOf(o) >= 0; });
    var homeMatchOut = leadHomesOut.some(function (h) { return stops.indexOf(h) >= 0; });

    if (!offMatch || !homeMatchOut) {
      return { ok: false, reason: 'route_mismatch' };
    }
    return { ok: true };
  }
}

function proposeRoute_(p) {
  var direction = String(p.direction || 'login').toLowerCase();
  var pickupZones = String(p.pickupZones || '').trim();
  var startLat = Number(p.startLat), startLng = Number(p.startLng);
  var rawStops = p.stops;
  var stopsArr = [];
  try {
    stopsArr = typeof rawStops === 'string' ? JSON.parse(rawStops || '[]') : (rawStops || []);
  } catch (e) {
    return { ok: false, error: 'Malformed stops JSON' };
  }

  if (!pickupZones || !stopsArr.length || isNaN(startLat) || isNaN(startLng)) {
    return { ok: false, error: 'direction, pickupZones, stops, startLat and startLng are required' };
  }

  // 1. Verify API Key
  var apiKey = PropertiesService.getScriptProperties().getProperty('ROUTES_API_KEY');
  if (!apiKey) return { ok: false, error: 'Routes API key is not configured' };

  // 2. Validate zones against active Zones tab
  var zLists = routeZoneLists_();
  var pzList = pickupZones.split('|').map(function (s) { return s.trim(); });
  var expectedOriginZones = (direction === 'logout') ? zLists.drop : zLists.pickup;
  var expectedStopZones = (direction === 'logout') ? zLists.pickup : zLists.drop;
  var originTypeLabel = (direction === 'logout') ? 'drop' : 'pickup';
  var stopTypeLabel = (direction === 'logout') ? 'pickup' : 'drop';

  for (var i = 0; i < pzList.length; i++) {
    if (!pzList[i]) continue;
    var foundP = expectedOriginZones.some(function (z) { return z.toLowerCase() === pzList[i].toLowerCase(); });
    if (!foundP) return { ok: false, error: 'Zone ' + pzList[i] + ' is not an active ' + originTypeLabel + ' zone' };
  }
  for (var j = 0; j < stopsArr.length; j++) {
    var sZone = String(stopsArr[j].zone || '').trim();
    var foundD = expectedStopZones.some(function (z) { return z.toLowerCase() === sZone.toLowerCase(); });
    if (!foundD) return { ok: false, error: 'Zone ' + sZone + ' is not an active ' + stopTypeLabel + ' zone' };
  }

  // 3. Request Google Routes API
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var intermediates = stopsArr.slice(0, -1).map(function (s) {
      return { location: { latLng: { latitude: Number(s.lat), longitude: Number(s.lng) } } };
    });
    var destStop = stopsArr[stopsArr.length - 1];
    var reqBody = {
      origin: { location: { latLng: { latitude: startLat, longitude: startLng } } },
      destination: { location: { latLng: { latitude: Number(destStop.lat), longitude: Number(destStop.lng) } } },
      intermediates: intermediates,
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE'
    };

    var resp = UrlFetchApp.fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline'
      },
      payload: JSON.stringify(reqBody)
    });

    /* Google's answer must be checked before anything is written. Without this,
       a missing API key, disabled billing or a disabled API returns an error body,
       data.routes is undefined, and a route gets written with zero distance and an
       empty polyline while reporting success. Nothing is written on failure. */
    var code = resp.getResponseCode();
    var body = resp.getContentText() || '';
    if (code < 200 || code >= 300) {
      var gMsg = '';
      try {
        var errJson = JSON.parse(body);
        gMsg = (errJson.error && (errJson.error.message || errJson.error.status)) || '';
      } catch (e) { gMsg = body.slice(0, 300); }
      return { ok: false, error: 'Google Routes API refused the request (HTTP ' + code + ')' +
        (gMsg ? ': ' + gMsg : '') + '. Check that ROUTES_API_KEY is correct, that the Routes API ' +
        'is enabled and that billing is on. No route was created.' };
    }

    var data;
    try {
      data = JSON.parse(body || '{}');
    } catch (e) {
      return { ok: false, error: 'Google Routes API sent a reply that could not be read. No route was created.' };
    }

    var routeRes = (data.routes && data.routes[0]) || null;
    if (!routeRes) {
      return { ok: false, error: 'Google Routes API found no route between those points. ' +
        'Check the start coordinates and the stop coordinates. No route was created.' };
    }

    var distanceMeters = Number(routeRes.distanceMeters) || 0;
    var duration = String(routeRes.duration || '0s');
    var encodedPolyline = (routeRes.polyline && routeRes.polyline.encodedPolyline) || '';

    if (!(distanceMeters > 0)) {
      return { ok: false, error: 'Google Routes API returned a zero-distance route, which is not usable. ' +
        'No route was created.' };
    }

    var routeId = 'RT-' + Date.now().toString(36).toUpperCase();
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var shRoutes = ss.getSheetByName('Routes') || ensureSheet_(ss, 'Routes');
    var shStops = ss.getSheetByName('RouteStops') || ensureSheet_(ss, 'RouteStops');

    routeAppend_(shRoutes, {
      RouteID: routeId,
      Direction: direction,
      PickupZones: pickupZones,
      StartLat: startLat,
      StartLng: startLng,
      DistanceMeters: distanceMeters,
      Duration: duration,
      Polyline: encodedPolyline,
      Status: 'proposed',
      Created: nowIso_(),
      ApprovedBy: '',
      RetiredBy: '',
      Note: ''
    });

    stopsArr.forEach(function (st, idx) {
      routeAppend_(shStops, {
        RouteID: routeId,
        StopOrder: idx + 1,
        Zone: st.zone,
        Lat: st.lat,
        Lng: st.lng
      });
    });

    return {
      ok: true,
      routeId: routeId,
      status: 'proposed',
      warnings: [],
      distanceMeters: distanceMeters,
      duration: duration
    };
  } finally {
    lock.releaseLock();
  }
}

function approveRoute_(p) {
  var routeId = String(p.routeId || '').trim();
  var by = String(p.by || '').trim();
  if (!routeId || !by) return { ok: false, error: 'routeId and by are required' };

  var approversConfig = PropertiesService.getScriptProperties().getProperty('ROUTE_APPROVERS');
  if (!approversConfig) return { ok: false, error: 'No route approvers configured' };

  var approvers = approversConfig.split(/[,;|]/).map(function (s) { return s.trim(); });
  if (approvers.indexOf(by) < 0) {
    return { ok: false, error: 'Only a configured approver (' + approversConfig + ') can approve a route' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Routes');
    var rowNo = sh ? rowNoByCol_(sh, 'RouteID', routeId) : -1;
    if (rowNo < 0) return { ok: false, error: 'Route not found: ' + routeId };

    routeSetCells_(sh, rowNo, { Status: 'approved', ApprovedBy: by, ApprovedAt: nowIso_() });
    return { ok: true, routeId: routeId, status: 'approved', approvedBy: by };
  } finally {
    lock.releaseLock();
  }
}

function retireRoute_(p) {
  var routeId = String(p.routeId || '').trim();
  var by = String(p.by || '').trim();
  var note = String(p.note || '').trim();
  if (!routeId) return { ok: false, error: 'routeId is required' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Routes');
    var rowNo = sh ? rowNoByCol_(sh, 'RouteID', routeId) : -1;
    if (rowNo < 0) return { ok: false, error: 'Route not found: ' + routeId };

    routeSetCells_(sh, rowNo, { Status: 'retired', RetiredBy: by, Note: note, RetiredAt: nowIso_() });
    return { ok: true, routeId: routeId, status: 'retired' };
  } finally {
    lock.releaseLock();
  }
}

function routeAppend_(sh, obj) {
  var head = headers_(sh);
  var row = head.map(function (h) { return obj[h] !== undefined ? obj[h] : ''; });
  sh.appendRow(row);
}

function routeSetCells_(sh, rowNo, obj) {
  var head = headers_(sh);
  Object.keys(obj).forEach(function (k) {
    var colIdx = findColIdx_(head, k);
    if (colIdx >= 0) {
      sh.getRange(rowNo, colIdx + 1).setValue(obj[k]);
    }
  });
}

function rowNoByCol_(sh, colName, val) {
  var head = headers_(sh);
  var colIdx = findColIdx_(head, colName);
  if (colIdx < 0) return -1;
  var numRows = sh.getLastRow() - 1;
  if (numRows < 1) return -1;
  var vals = sh.getRange(2, colIdx + 1, numRows, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === String(val).trim()) return i + 2;
  }
  return -1;
}

function nowIso_() {
  return new Date().toISOString();
}
