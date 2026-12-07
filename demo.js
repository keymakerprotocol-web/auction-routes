/* Demo mode (?demo): sample properties with made-up addresses, nothing is sent anywhere. */
(function () {
  var L_ = window.Logic;
  var today = L_.todayIso();
  var C = [
    ['MONTGOMERY', 'Dayton', '45405', 39.78, -84.20], ['MONTGOMERY', 'Kettering', '45429', 39.69, -84.16],
    ['BUTLER', 'Middletown', '45044', 39.51, -84.39], ['BUTLER', 'Hamilton', '45011', 39.40, -84.52],
    ['WARREN', 'Lebanon', '45036', 39.43, -84.21], ['HAMILTON', 'Cincinnati', '45211', 39.15, -84.60],
    ['GREENE', 'Fairborn', '45324', 39.82, -84.02], ['MIAMI', 'Troy', '45373', 40.04, -84.20]
  ];
  var streets = ['Maple Ave', 'Oak St', 'Elm Dr', 'Cedar Ln', 'Birch Ct', 'Walnut Rd', 'Pine St', 'Hickory Dr'];
  var props = [];
  for (var i = 0; i < 26; i++) {
    var c = C[i % C.length];
    var arv = 150000 + (i * 7919 % 150000);
    var minBid = Math.round(arv * 0.45 / 1000) * 1000;
    var reno = 15000 + (i * 3571 % 35000);
    var rental = i % 5 === 0;
    props.push({
      id: 'D' + i, tab: i < 20 ? 'MAIN' : 'January', address: (100 + i * 37) + ' ' + streets[i % 8] + ', ' + c[1] + ', OH ' + c[2],
      county: c[0], city: c[1], zip: c[2], date: L_.addDays(today, (i % 9) * 3 + 1), auctionType: i === 25 ? 'Tax sale' : 'Sheriff sale',
      auctionUrl: 'https://' + c[0].toLowerCase() + '.sheriffsaleauction.ohio.gov/', status: i === 7 ? 'canceled' : 'active',
      minBid: minBid, maxBid: arv * 0.7 - reno, maxBidRules: arv * 0.68 - reno, estReno: reno, arv: rental ? null : arv,
      rent: rental ? 1100 + i * 20 : null, rentalRoi: rental ? 0.12 + (i % 4) / 100 : null, netRoiAtBid: rental ? null : 0.15 + (i % 7) / 50,
      buy13: rental ? 52000 : null, beds: 3, baths: 1 + i % 2, sqft: 1000 + i * 31, basement: 0, renoPerSqft: 18,
      verdict: i % 3 ? 'Go see - bid within rules' : 'Pass - opens above your max', call: i % 3 ? 'Potential go see' : 'Pass',
      notes: 'Sample research note for demo property ' + i + '.', comp: 'Sample comps.', listings: [],
      app: { lat: c[3] + ((i * 13) % 10 - 5) / 120, lng: c[4] + ((i * 7) % 10 - 5) / 100, cls: i === 3 ? 'excellent' : i === 4 ? 'good' : 'none',
        secondVisit: false, media: [], summary: '', rehabEst: null }
    });
  }
  var routes = [];
  var log = {};
  function byId(id) { return props.filter(function (p) { return p.id === id; })[0]; }
  function enc(points) {
    var out = '', plat = 0, plng = 0;
    function e(v) { v = v < 0 ? ~(v << 1) : v << 1; var s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); }
    points.forEach(function (p) { var la = Math.round(p.lat * 1e5), ln = Math.round(p.lng * 1e5); out += e(la - plat) + e(ln - plng); plat = la; plng = ln; });
    return out;
  }
  window.DemoApi = {
    call: function (action, body) {
      return new Promise(function (resolve) {
        setTimeout(function () {
          if (action === 'load') return resolve({ ok: true, properties: JSON.parse(JSON.stringify(props)), routes: routes, pendingGeocode: 0 });
          if (action === 'history') return resolve({ ok: true, history: (log[body.id] || []).slice().reverse() });
          if (action === 'upload') { var p0 = byId(body.id); p0.app.media.push({ fileId: 'x', url: '#', name: body.name, kind: /video/.test(body.mime) ? 'video' : 'photo' }); return resolve({ ok: true, id: body.id, app: p0.app }); }
          if (action === 'route') {
            var cur = body.start, left = body.stops.slice(0, body.maxStops || 10), order = [], pts = [cur], legs = [], meters = 0;
            while (left.length) {
              left.sort(function (a, b) { return L_.haversineMiles(cur, a) - L_.haversineMiles(cur, b); });
              var nx = left.shift(); var m = L_.haversineMiles(cur, nx) * 1609 * 1.3;
              legs.push({ meters: m, seconds: m / 15 }); meters += m; order.push(nx.id); pts.push(nx); cur = nx;
            }
            var secs = legs.reduce(function (s, l) { return s + l.seconds; }, 0);
            return resolve({ ok: true, plan: { order: order, legs: legs, meters: meters, driveSeconds: secs, polyline: enc(pts),
              totalMinutes: Math.round(secs / 60 + (body.inspectMinutes || 0) * order.length), dropped: [], inspectMinutes: body.inspectMinutes } });
          }
          if (action === 'ops') {
            return resolve({ ok: true, results: body.ops.map(function (op) {
              var p = byId(op.id);
              if (op.type === 'saveRoute') { routes = routes.filter(function (r) { return r.id !== op.route.id; }).concat([op.route]); return { opId: op.opId, ok: true }; }
              if (op.type === 'addProperty' || op.type === 'deleteRoute' || op.type === 'applyReno') return { opId: op.opId, ok: true, changed: [{ after: 'demo' }] };
              if (!p) return { opId: op.opId, ok: false, error: 'not found' };
              if (op.type === 'classify') { p.app.cls = op.cls; p.app.inspectedAt = op.at; }
              if (op.type === 'secondVisit') p.app.secondVisit = op.value;
              if (op.type === 'inspection') {
                if (op.cls) p.app.cls = op.cls; p.app.secondVisit = op.secondVisit; if (op.rehabEst) p.app.rehabEst = op.rehabEst;
                p.app.summary = op.at.slice(0, 10) + ': ' + [op.opinion, op.notes].filter(Boolean).join('; ') + '\n' + p.app.summary;
              }
              (log[p.id] = log[p.id] || []).push({ at: op.at, cls: op.cls || p.app.cls, notes: op.notes, opinion: op.opinion, rehabEst: op.rehabEst, transcript: op.transcript });
              return { opId: op.opId, ok: true, id: p.id, app: p.app };
            }) });
          }
          resolve({ ok: false, error: 'demo' });
        }, 250);
      });
    }
  };
})();
