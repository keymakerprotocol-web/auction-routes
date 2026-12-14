/* Pure logic shared by the app and the tests. No DOM here. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Logic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CLASSES = ['none', 'excellent', 'good', 'maybe', 'bad', 'rejected'];
  var DEFAULT_MARKERS = {
    none: { label: 'Not visited', color: '#8a8f98', shape: 'circle' },
    excellent: { label: 'Excellent', color: '#11632f', shape: 'up' },
    good: { label: 'Good', color: '#57c25a', shape: 'diag' },
    maybe: { label: 'Maybe', color: '#e8b500', shape: 'line' },
    bad: { label: 'Bad', color: '#d33a2c', shape: 'down' },
    rejected: { label: 'Rejected', color: '#111111', shape: 'x' }
  };

  function todayIso(d) {
    d = d || new Date();
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }

  function addDays(iso, n) {
    var d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() + n);
    return todayIso(d);
  }

  function haversineMiles(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return null;
    var R = 3958.8, toR = Math.PI / 180;
    var dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  /** The ROI the app shows: rental ROI for rentals, net ROI at bid for flips, else the sheet's ROI. */
  function bestRoi(p) {
    if (p.rent && p.rentalRoi != null) return p.rentalRoi;
    if (p.netRoiAtBid != null) return p.netRoiAtBid;
    if (p.roi != null) return p.roi;
    return null;
  }

  /** "My max bid": the rule-based number first, then the sheet's max, then the 13% rental buy price. */
  function bestMaxBid(p) {
    if (p.rent && p.buy13 != null) return p.buy13;
    if (p.maxBidRules != null) return p.maxBidRules;
    if (p.maxBid != null) return p.maxBid;
    return null;
  }

  function isVisited(p) { return !!(p.app && p.app.cls && p.app.cls !== 'none'); }

  function emptyFilters() {
    return {
      counties: [], cities: [], zips: [], classes: [], types: [], visited: 'all', secondVisit: false,
      dateFrom: '', dateTo: '', maxBidMin: null, maxBidMax: null, renoMax: null, roiMin: null, distanceMax: null,
      hideRejected: true, showOffMap: false, hideCanceled: true, showPassed: false, text: ''
    };
  }

  function activeFilterCount(f) {
    var e = emptyFilters(), n = 0;
    Object.keys(e).forEach(function (k) {
      var a = f[k], b = e[k];
      if (Array.isArray(a)) { if (a.length) n++; }
      else if (a !== b && !(a === '' && b == null) && !(a == null && b === '')) n++;
    });
    return n;
  }

  function matches(p, f, origin) {
    if (!f) return true;
    if (p.status === 'passed' && !f.showPassed) return false;
    if (p.status === 'canceled' && f.hideCanceled) return false;
    if (p.onMap === false && !f.showOffMap) return false;
    var cls = (p.app && p.app.cls) || 'none';
    if (f.hideRejected && cls === 'rejected' && f.classes.indexOf('rejected') < 0) return false;
    if (f.counties.length && f.counties.indexOf(p.county) < 0) return false;
    if (f.cities.length && f.cities.indexOf(p.city) < 0) return false;
    if (f.zips.length && f.zips.indexOf(p.zip) < 0) return false;
    if (f.classes.length && f.classes.indexOf(cls) < 0) return false;
    if (f.types.length && f.types.indexOf(p.auctionType) < 0) return false;
    if (f.visited === 'yes' && !isVisited(p)) return false;
    if (f.visited === 'no' && isVisited(p)) return false;
    if (f.secondVisit && !(p.app && p.app.secondVisit)) return false;
    if (f.dateFrom && (!p.date || p.date < f.dateFrom)) return false;
    if (f.dateTo && (!p.date || p.date > f.dateTo)) return false;
    var mb = bestMaxBid(p);
    if (f.maxBidMin != null && f.maxBidMin !== '' && (mb == null || mb < Number(f.maxBidMin))) return false;
    if (f.maxBidMax != null && f.maxBidMax !== '' && (mb == null || mb > Number(f.maxBidMax))) return false;
    var reno = p.app && p.app.rehabEst != null ? p.app.rehabEst : p.estReno;
    if (f.renoMax != null && f.renoMax !== '' && (reno == null || reno > Number(f.renoMax))) return false;
    var roi = bestRoi(p);
    if (f.roiMin != null && f.roiMin !== '' && (roi == null || roi * 100 < Number(f.roiMin))) return false;
    if (f.distanceMax != null && f.distanceMax !== '' && origin) {
      var d = haversineMiles(origin, p.app || {});
      if (d == null || d > Number(f.distanceMax)) return false;
    }
    if (f.text) {
      var t = String(f.text).toLowerCase();
      var hay = (p.address + ' ' + (p.notes || '') + ' ' + (p.call || '') + ' ' + ((p.app && p.app.summary) || '')).toLowerCase();
      if (hay.indexOf(t) < 0) return false;
    }
    return true;
  }

  function filterProps(props, f, origin) {
    return props.filter(function (p) { return matches(p, f, origin); });
  }

  /* -------------------- voice note organizer (free, on-device) -------------------- */

  function parseMoney(s) {
    s = String(s).toLowerCase().replace(/,/g, '').trim();
    var m = s.match(/\$?\s*(\d+(?:\.\d+)?)\s*(k|thousand|grand)?/);
    if (!m) return null;
    var n = Number(m[1]);
    if (m[2]) n *= 1000;
    return n;
  }

  var MONEY = '\\$?\\s?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:k|thousand|grand)?';

  var PARTS = {
    roof: ['roof', 'shingle', 'shingles'],
    windows: ['window', 'windows'],
    siding: ['siding', 'vinyl', 'brick', 'paint'],
    foundation: ['foundation', 'crack', 'settling', 'bowing'],
    garage: ['garage'],
    neighborhood: ['neighborhood', 'neighbourhood', 'street', 'area', 'neighbors'],
    occupancy: ['occupied', 'vacant', 'empty', 'someone living', 'lights on', 'car in the driveway'],
    exterior: ['exterior', 'outside', 'yard', 'gutters', 'porch', 'driveway']
  };
  var GOOD = ['good', 'great', 'new', 'newer', 'nice', 'fine', 'decent', 'clean', 'solid', 'excellent', 'updated'];
  var BAD = ['old', 'bad', 'poor', 'damaged', 'rotten', 'missing', 'broken', 'needs', 'worn', 'sagging', 'leaking',
    'cracked', 'crack', 'cracks', 'boarded', 'rough', 'terrible', 'rot', 'mold', 'sag', 'peeling', 'overgrown'];

  function rateSentence(s) {
    var w = s.toLowerCase();
    var g = GOOD.filter(function (x) { return new RegExp('\\b' + x + '\\b').test(w); }).length;
    var b = BAD.filter(function (x) { return new RegExp('\\b' + x + '\\b').test(w); }).length;
    if (/\bnot (good|great|bad)\b/.test(w)) { var t = g; g = b; b = t; }
    if (b > g) return 'Poor';
    if (g > b) return 'Good';
    if (g && b) return 'Fair';
    return '';
  }

  /**
   * Turns a spoken note into proposed field values. Everything it finds is marked as "estimate"/"observed"
   * and shown to the user before anything is saved.
   */
  function organizeNote(text) {
    var out = { fields: {}, rehabEst: null, maxPrice: null, opinion: '', cls: null, secondVisit: null };
    if (!text) return out;
    var sentences = String(text).split(/(?<=[.!?;,])\s+|\s+but\s+|\s+and\s+(?=the\b)/i);
    sentences.forEach(function (s) {
      var lower = s.toLowerCase();
      Object.keys(PARTS).forEach(function (field) {
        if (out.fields[field]) return;
        var hit = PARTS[field].some(function (k) { return lower.indexOf(k) >= 0; });
        if (!hit) return;
        if (field === 'occupancy') {
          var occ = /vacant|empty/.test(lower) ? 'Vacant' : 'Occupied';
          out.fields.occupancy = { value: occ, status: 'confirmed', note: s.trim() };
          return;
        }
        out.fields[field] = { value: rateSentence(s), status: 'confirmed', note: s.trim() };
      });
    });
    var reno = new RegExp('(?:rehab|rehabilitation|renovation|reno|repairs?|fix(?:ing)?)[^.$\\d]{0,40}(' + MONEY + ')', 'i').exec(text) ||
      new RegExp('(' + MONEY + ')[^.]{0,30}(?:in |of )?(?:rehab|rehabilitation|renovation|reno|repairs?)', 'i').exec(text);
    if (reno) out.rehabEst = parseMoney(reno[1]);
    var maxp = new RegExp('(?:less than|under|below|up to|max(?:imum)?(?: of)?|no more than|at most)\\s*(' + MONEY + ')', 'i').exec(text);
    if (maxp && (!reno || maxp.index !== reno.index)) out.maxPrice = parseMoney(maxp[1]);
    var l = String(text).toLowerCase();
    if (/\b(pass|walk away|not interested|no way|reject|don'?t bid)\b/.test(l)) out.cls = 'rejected';
    else if (/\b(great deal|excellent|love it|home run)\b/.test(l)) out.cls = 'excellent';
    else if (/\b(would consider|worth (it|a bid)|good deal|looks good)\b/.test(l)) out.cls = 'good';
    else if (/\b(not sure|maybe|need(s)? more (research|info))\b/.test(l)) out.cls = 'maybe';
    if (/\b(come back|second visit|revisit|go back)\b/.test(l)) out.secondVisit = true;
    var op = /[^.!?]*\b(would (?:consider|buy|bid|pay|offer)|i'd (?:buy|bid|pay|offer)|worth)\b[^.!?]*[.!?]?/i.exec(text) ||
      /\b(i would|i'd|i think|i'll|i will)\b[^.]*\./i.exec(text);
    if (op) out.opinion = op[0].trim();
    if (out.maxPrice && !out.opinion) out.opinion = 'Would consider under $' + out.maxPrice.toLocaleString('en-US');
    return out;
  }

  /* -------------------- route helpers -------------------- */

  function decodePolyline(str) {
    var index = 0, lat = 0, lng = 0, coords = [];
    while (index < str.length) {
      var b, shift = 0, result = 0;
      do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      shift = 0; result = 0;
      do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lng += (result & 1) ? ~(result >> 1) : (result >> 1);
      coords.push([lat / 1e5, lng / 1e5]);
    }
    return coords;
  }

  /** Google Maps directions links (max 9 waypoints each on phones), chunked. */
  function googleMapsLinks(origin, stops, end) {
    var links = [];
    var chunk = 9;
    var from = origin;
    for (var i = 0; i < stops.length; i += chunk + 1) {
      var part = stops.slice(i, i + chunk + 1);
      var dest = part[part.length - 1];
      var isLast = i + chunk + 1 >= stops.length;
      var wps = part.slice(0, -1);
      if (isLast && end) { wps = part; dest = end; }
      var url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving' +
        (from ? '&origin=' + from.lat + ',' + from.lng : '') +
        '&destination=' + dest.lat + ',' + dest.lng +
        (wps.length ? '&waypoints=' + wps.map(function (s) { return s.lat + ',' + s.lng; }).join('%7C') : '');
      links.push(url);
      from = dest;
    }
    return links;
  }

  function navLinks(p) {
    var lat = p.app && p.app.lat, lng = p.app && p.app.lng;
    var q = encodeURIComponent(p.address);
    return {
      google: lat != null ? 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + lat + ',' + lng
        : 'https://www.google.com/maps/dir/?api=1&destination=' + q,
      waze: lat != null ? 'https://waze.com/ul?ll=' + lat + ',' + lng + '&navigate=yes' : 'https://waze.com/ul?q=' + q + '&navigate=yes',
      apple: 'https://maps.apple.com/?daddr=' + (lat != null ? lat + ',' + lng : q)
    };
  }

  function fmtMoney(n) {
    if (n == null || n === '' || isNaN(n)) return '—';
    return '$' + Math.round(Number(n)).toLocaleString('en-US');
  }
  function fmtPct(n) {
    if (n == null || n === '' || isNaN(n)) return '—';
    return (Number(n) * 100).toFixed(1) + '%';
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso + 'T12:00:00');
    if (isNaN(d)) return iso;
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function fmtMinutes(m) {
    m = Math.round(m || 0);
    var h = Math.floor(m / 60);
    return (h ? h + ' h ' : '') + (m % 60) + ' min';
  }

  /* -------------------- dashboard -------------------- */

  function dashboard(props, today) {
    today = today || todayIso();
    var active = props.filter(function (p) { return p.status === 'active'; });
    function cls(p) { return (p.app && p.app.cls) || 'none'; }
    var week = addDays(today, 7);
    var incomplete = active.filter(function (p) {
      return p.arv == null && p.rent == null || /need arv or rent/i.test(p.verdict || '') || /not yet/i.test(p.auditor || '');
    });
    var ready = active.filter(function (p) {
      return (cls(p) === 'excellent' || cls(p) === 'good') && p.date >= today;
    }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return {
      total: active.length,
      notVisited: active.filter(function (p) { return cls(p) === 'none'; }).length,
      visited: active.filter(function (p) { return cls(p) !== 'none'; }).length,
      excellent: active.filter(function (p) { return cls(p) === 'excellent'; }).length,
      good: active.filter(function (p) { return cls(p) === 'good'; }).length,
      upcoming: active.filter(function (p) { return p.date >= today && p.date <= week; }).length,
      incomplete: incomplete.length,
      secondVisit: active.filter(function (p) { return p.app && p.app.secondVisit; }).length,
      ready: ready
    };
  }

  return {
    CLASSES: CLASSES, DEFAULT_MARKERS: DEFAULT_MARKERS, todayIso: todayIso, addDays: addDays,
    haversineMiles: haversineMiles, bestRoi: bestRoi, bestMaxBid: bestMaxBid, isVisited: isVisited,
    emptyFilters: emptyFilters, activeFilterCount: activeFilterCount, matches: matches, filterProps: filterProps,
    organizeNote: organizeNote, parseMoney: parseMoney, decodePolyline: decodePolyline,
    googleMapsLinks: googleMapsLinks, navLinks: navLinks, fmtMoney: fmtMoney, fmtPct: fmtPct, fmtDate: fmtDate,
    fmtMinutes: fmtMinutes, dashboard: dashboard
  };
});
