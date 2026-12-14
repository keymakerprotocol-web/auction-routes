/* Auction Routes — app */
(function () {
  'use strict';
  var L_ = window.Logic;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  /* ---------------- storage ---------------- */
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('ar.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('ar.' + k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } },
    del: function (k) { try { localStorage.removeItem('ar.' + k); } catch (e) { } }
  };

  // IndexedDB outbox: survives app close, holds photos/videos until they upload
  var idb = (function () {
    var dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(function (res, rej) {
        var r = indexedDB.open('auction-routes', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('outbox', { keyPath: 'opId' }); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
      return dbp;
    }
    function tx(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var t = db.transaction('outbox', mode);
          var s = t.objectStore('outbox');
          var out = fn(s);
          t.oncomplete = function () { res(out && out.result !== undefined ? out.result : out); };
          t.onerror = function () { rej(t.error); };
        });
      });
    }
    return {
      put: function (rec) { return tx('readwrite', function (s) { s.put(rec); }); },
      del: function (id) { return tx('readwrite', function (s) { s.delete(id); }); },
      all: function () { return tx('readonly', function (s) { return s.getAll(); }); }
    };
  })();

  /* ---------------- state ---------------- */
  var S = {
    api: store.get('api', ''), token: store.get('token', ''), demo: /[?&]demo\b/.test(location.search),
    props: store.get('cache', []), routes: store.get('routes', []), lastSync: store.get('lastSync', ''),
    filters: Object.assign(L_.emptyFilters(), store.get('filters', {})),
    markers: Object.assign({}, L_.DEFAULT_MARKERS, store.get('markers', {})),
    home: store.get('home', null), gps: null, view: 'map', selecting: false, selected: {},
    route: store.get('activeRoute', null), outbox: [], syncing: false, lastError: '', online: navigator.onLine,
    prefs: Object.assign({ inspectMin: 10, maxStops: 10 }, store.get('prefs', {}))
  };
  S.filters.text = '';

  function byId(id) { for (var i = 0; i < S.props.length; i++) if (S.props[i].id === id) return S.props[i]; return null; }
  function origin() { return S.gps || S.home || null; }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }

  /* ---------------- API ---------------- */
  function api(action, body, onProgress) {
    if (S.demo) return window.DemoApi.call(action, body);
    var payload = Object.assign({ action: action, token: S.token }, body || {});
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', S.api);
      xhr.setRequestHeader('Content-Type', 'text/plain;charset=utf-8'); // no CORS preflight for Apps Script
      xhr.timeout = 120000;
      if (onProgress && xhr.upload) xhr.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.onload = function () {
        var j;
        try { j = JSON.parse(xhr.responseText); } catch (e) { return reject(new Error('Server sent an unexpected answer (' + xhr.status + ')')); }
        if (j && j.error === 'auth') { signOut(true); return reject(new Error('Signed out')); }
        resolve(j);
      };
      xhr.onerror = function () { reject(new Error('No connection')); };
      xhr.ontimeout = function () { reject(new Error('Timed out')); };
      xhr.send(JSON.stringify(payload));
    });
  }

  /* ---------------- toast ---------------- */
  var toastT;
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastT); toastT = setTimeout(function () { t.classList.add('hidden'); }, ms || 2600);
  }

  /* ---------------- sign in ---------------- */
  function showLogin(msg) {
    $('#main').classList.add('hidden'); $('#login').classList.remove('hidden');
    $('#login-api').value = S.api || '';
    // one-tap setup link: …/#api=<url>&code=<passcode>
    var h = new URLSearchParams(location.hash.slice(1));
    if (h.get('api')) $('#login-api').value = h.get('api');
    if (h.get('code')) $('#login-pass').value = h.get('code');
    $('#login-msg').textContent = msg || '';
  }
  function signOut(expired) {
    S.token = ''; store.del('token');
    showLogin(expired ? 'Please sign in again.' : '');
  }
  $('#login-go').addEventListener('click', function () {
    var url = $('#login-api').value.trim(), pass = $('#login-pass').value.trim();
    if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { $('#login-msg').textContent = 'That server address does not look right.'; return; }
    S.api = url; $('#login-go').disabled = true; $('#login-msg').textContent = 'Signing in…';
    var xhr = new XMLHttpRequest();
    xhr.open('POST', url); xhr.setRequestHeader('Content-Type', 'text/plain;charset=utf-8');
    xhr.onload = function () {
      $('#login-go').disabled = false;
      var j; try { j = JSON.parse(xhr.responseText); } catch (e) { $('#login-msg').textContent = 'Server not reachable.'; return; }
      if (!j.ok) { $('#login-msg').textContent = j.message || 'Sign-in failed.'; return; }
      S.token = j.token; store.set('token', j.token); store.set('api', url);
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      $('#login-pass').value = '';
      start();
    };
    xhr.onerror = function () { $('#login-go').disabled = false; $('#login-msg').textContent = 'No connection.'; };
    xhr.send(JSON.stringify({ action: 'login', passcode: pass, device: navigator.userAgent.slice(0, 60) }));
  });

  /* ---------------- sync engine ---------------- */
  function refreshOutbox() {
    return idb.all().then(function (all) {
      S.outbox = all.sort(function (a, b) { return a.created - b.created; });
      renderSyncPill();
    });
  }

  function queue(op, blob) {
    op.opId = op.opId || uid();
    op.at = op.at || new Date().toISOString();
    var rec = { opId: op.opId, op: op, created: Date.now(), tries: 0, error: '', blob: blob || null };
    applyLocal(op);
    return idb.put(rec).then(refreshOutbox).then(function () { flush(); return op.opId; });
  }

  function applyLocal(op) {
    var p = byId(op.id);
    if (!p) return;
    p.app = p.app || { cls: 'none', media: [] };
    if (op.type === 'classify') {
      p.app.cls = op.cls;
      if (op.cls !== 'none') p.app.inspectedAt = op.at;
      if (typeof op.secondVisit === 'boolean') p.app.secondVisit = op.secondVisit;
    } else if (op.type === 'secondVisit') {
      p.app.secondVisit = !!op.value;
    } else if (op.type === 'inspection') {
      if (op.cls) p.app.cls = op.cls;
      if (p.app.cls !== 'none') p.app.inspectedAt = op.at;
      if (typeof op.secondVisit === 'boolean') p.app.secondVisit = op.secondVisit;
      if (op.rehabEst) p.app.rehabEst = Number(op.rehabEst);
      p.app.summary = (L_.fmtDate(op.at.slice(0, 10)) + ': ' + [op.opinion, op.notes].filter(Boolean).join('; ') + '\n' + (p.app.summary || '')).trim();
    } else if (op.type === 'setLocation') {
      p.app.lat = op.lat; p.app.lng = op.lng;
    }
    store.set('cache', S.props);
    renderAll();
  }

  var flushTimer = null;
  function flush() {
    if (S.syncing || !S.outbox.length) return Promise.resolve();
    if (!navigator.onLine && !S.demo) { renderSyncPill(); return Promise.resolve(); }
    S.syncing = true; renderSyncPill();
    var recs = S.outbox.slice();
    var plain = recs.filter(function (r) { return !r.blob; });
    var media = recs.filter(function (r) { return r.blob; });
    var p = Promise.resolve();
    if (plain.length) {
      p = p.then(function () {
        return api('ops', { ops: plain.map(function (r) { return r.op; }) }).then(function (res) {
          if (!res.ok) throw new Error(res.error || 'Sync failed');
          var chain = Promise.resolve();
          res.results.forEach(function (r, i) {
            var rec = plain[i];
            if (r.ok) {
              if (r.app) { var pp = byId(r.id); if (pp) pp.app = r.app; }
              if (rec.op.type === 'addProperty' && r.duplicate) toast(r.message || 'Already in the sheet');
              if (rec.op.type === 'applyReno' && r.changed) toast('Sheet updated: reno $/sf now ' + r.changed[0].after);
              chain = chain.then(function () { return idb.del(rec.opId); });
            } else {
              rec.tries++; rec.error = r.error || 'Failed';
              chain = chain.then(function () { return idb.put(rec); });
            }
          });
          return chain;
        });
      });
    }
    media.forEach(function (rec) {
      p = p.then(function () { return uploadOne(rec); });
    });
    return p.catch(function (err) {
      S.lastError = err.message;
      recs.forEach(function (r) { r.tries++; r.error = err.message; });
      return Promise.all(recs.map(function (r) { return idb.put(r).catch(function () { }); }));
    }).then(function () {
      S.syncing = false;
      store.set('cache', S.props);
      return refreshOutbox();
    }).then(function () {
      renderAll();
      if (S.outbox.length) {
        var fails = S.outbox.filter(function (r) { return r.tries > 0; });
        var wait = Math.min(60000, 4000 * Math.pow(2, Math.min(4, fails.length ? fails[0].tries : 0)));
        clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, wait);
      }
    });
  }

  function uploadOne(rec) {
    return blobToB64(rec.blob).then(function (b64) {
      rec.progress = 0;
      return api('upload', { id: rec.op.id, address: rec.op.address, name: rec.op.name, mime: rec.blob.type, b64: b64, opId: rec.opId },
        function (f) { rec.progress = f; renderSyncPill(); });
    }).then(function (res) {
      if (!res.ok) throw new Error(res.error || 'Upload failed');
      var p = byId(res.id); if (p && res.app) p.app = res.app;
      return idb.del(rec.opId).then(function () { toast('Uploaded ' + rec.op.name); });
    }).catch(function (err) {
      rec.tries++; rec.error = err.message;
      return idb.put(rec);
    });
  }

  function blobToB64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1]); };
      r.onerror = function () { rej(r.error); };
      r.readAsDataURL(blob);
    });
  }

  function renderSyncPill() {
    var pill = $('#sync-pill');
    var n = S.outbox.length, failed = S.outbox.filter(function (r) { return r.error; }).length;
    pill.className = 'sync-pill';
    if (S.syncing) { pill.textContent = '↻ Syncing'; pill.classList.add('pending'); }
    else if (failed) { pill.textContent = '⚠ ' + failed + ' failed'; pill.classList.add('fail'); }
    else if (n) { pill.textContent = (navigator.onLine ? '↻ ' : '⦸ ') + n + ' waiting'; pill.classList.add('pending'); }
    else if (!navigator.onLine && !S.demo) { pill.textContent = '⦸ Offline'; pill.classList.add('pending'); }
    else { pill.textContent = '✓ Synced'; pill.classList.add('ok'); }
  }

  $('#sync-pill').addEventListener('click', openSyncPanel);
  window.addEventListener('online', function () { renderSyncPill(); flush(); load(); });
  window.addEventListener('offline', renderSyncPill);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { flush(); load(); } });

  function openSyncPanel() {
    var rows = S.outbox.map(function (r) {
      var p = byId(r.op.id);
      var what = r.op.type === 'upload' ? 'Upload ' + r.op.name : r.op.type;
      return '<div class="section"><b>' + esc(what) + '</b><div class="muted">' + esc(p ? p.address : (r.op.address || '')) +
        '</div><div class="muted">Saved on this phone ' + new Date(r.created).toLocaleString() + '</div>' +
        (r.progress ? '<div>Upload ' + Math.round(r.progress * 100) + '%</div>' : '') +
        (r.error ? '<div class="error">Last try: ' + esc(r.error) + ' (' + r.tries + ' tries)</div>' : '<div class="muted">Waiting to send</div>') +
        '<div class="btn-row"><button class="btn small" data-retry="' + r.opId + '">Retry now</button>' +
        '<button class="btn small" data-drop="' + r.opId + '">Discard</button></div></div>';
    }).join('');
    openPanel('Sync status',
      '<p>' + (S.outbox.length ? S.outbox.length + ' change(s) are saved on this phone and will send automatically when there is signal.'
        : 'Everything is saved to your Google Sheet.') + '</p>' +
      '<p class="muted">Last full refresh from the sheet: ' + (S.lastSync ? new Date(S.lastSync).toLocaleString() : 'never') + '</p>' +
      '<button class="btn primary big" id="sync-now">Sync now</button>' + rows);
    $('#sync-now').onclick = function () { S.outbox.forEach(function (r) { r.tries = 0; }); flush().then(load).then(openSyncPanel); };
    $$('[data-retry]').forEach(function (b) { b.onclick = function () { flush().then(openSyncPanel); }; });
    $$('[data-drop]').forEach(function (b) {
      b.onclick = function () {
        if (!confirm('Discard this change? It has not reached the sheet.')) return;
        idb.del(b.dataset.drop).then(refreshOutbox).then(openSyncPanel);
      };
    });
  }

  /* ---------------- loading ---------------- */
  var loading = false;
  function load() {
    if (loading || (!S.token && !S.demo)) return Promise.resolve();
    if (!navigator.onLine && !S.demo) return Promise.resolve();
    loading = true;
    return api('load', {}).then(function (res) {
      loading = false;
      if (!res.ok) { toast(res.error || 'Could not load'); return; }
      // keep local optimistic state for ops not yet sent
      var pending = {};
      S.outbox.forEach(function (r) { pending[r.op.id] = true; });
      var old = {};
      S.props.forEach(function (p) { old[p.id] = p; });
      S.props = res.properties.map(function (p) {
        if (pending[p.id] && old[p.id]) p.app = old[p.id].app;
        return p;
      });
      S.routes = res.routes || [];
      S.lastSync = new Date().toISOString();
      store.set('cache', S.props); store.set('routes', S.routes); store.set('lastSync', S.lastSync);
      if (res.pendingGeocode) toast(res.pendingGeocode + ' new address(es) still being placed on the map');
      renderAll();
    }).catch(function (e) { loading = false; S.lastError = e.message; renderSyncPill(); });
  }

  /* ---------------- markers ---------------- */
  function shapeSvg(cls, size, sel) {
    var m = S.markers[cls] || L_.DEFAULT_MARKERS.none;
    var c = m.color, s = size || 30;
    var ring = '<circle cx="16" cy="16" r="14" fill="#fff" stroke="' + c + '" stroke-width="2.5"/>';
    var g = '';
    switch (m.shape) {
      case 'circle': g = '<circle cx="16" cy="16" r="12" fill="' + c + '" stroke="#fff" stroke-width="2.5"/>'; ring = ''; break;
      case 'up': g = '<path d="M16 6 L25 17 H19.5 V26 H12.5 V17 H7 Z" fill="' + c + '"/>'; break;
      case 'diag': g = '<path d="M9 23 L19 13 M12 10 H22 V20" fill="none" stroke="' + c + '" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>'; break;
      case 'line': g = '<rect x="7" y="13" width="18" height="6" rx="3" fill="' + c + '"/>'; break;
      case 'down': g = '<path d="M16 26 L25 15 H19.5 V6 H12.5 V15 H7 Z" fill="' + c + '"/>'; break;
      case 'x': g = '<path d="M9 9 L23 23 M23 9 L9 23" stroke="' + c + '" stroke-width="4.5" stroke-linecap="round"/>'; break;
      default: g = '<circle cx="16" cy="16" r="12" fill="' + c + '"/>';
    }
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 32 32">' + ring + g + '</svg>';
  }

  function renderLegend() {
    $('#legend').innerHTML = L_.CLASSES.map(function (c) {
      return '<div>' + shapeSvg(c, 16) + esc(S.markers[c].label) + '</div>';
    }).join('');
  }

  /* ---------------- map ---------------- */
  var map, markerLayer, routeLayer, meMarker, markersById = {};
  function initMap() {
    map = L.map('map', { zoomControl: false, preferCanvas: false }).setView([39.55, -84.3], 9);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap'
    }).addTo(map);
    L.control.zoom({ position: 'topright' }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    routeLayer = L.layerGroup().addTo(map);
  }

  function visibleProps() {
    return L_.filterProps(S.props, S.filters, origin());
  }

  var didFit = false;
  function renderMap() {
    if (!map) return;
    markerLayer.clearLayers(); markersById = {};
    var stopNum = {};
    if (S.route && S.route.stops) S.route.stops.forEach(function (id, i) { stopNum[id] = i + 1; });
    var pts = [];
    visibleProps().forEach(function (p) {
      if (!p.app || p.app.lat == null) return;
      var cls = p.app.cls || 'none';
      var html = '<div style="position:relative">' + shapeSvg(cls, 30) +
        (stopNum[p.id] && S.view !== 'select' ? '<span class="stopnum">' + stopNum[p.id] + '</span>' : '') +
        (p.app.secondVisit ? '<span class="second">2</span>' : '') + '</div>';
      var icon = L.divIcon({ className: 'pm' + (S.selected[p.id] ? ' sel' : '') + (p.status === 'canceled' ? ' canceled' : ''),
        html: html, iconSize: [30, 30], iconAnchor: [15, 15] });
      var m = L.marker([p.app.lat, p.app.lng], { icon: icon, title: p.address, keyboard: true });
      m.on('click', function () {
        if (S.selecting) { toggleSelect(p.id); } else { openProperty(p.id); }
      });
      m.addTo(markerLayer); markersById[p.id] = m;
      pts.push([p.app.lat, p.app.lng]);
    });
    if (!didFit && pts.length) { map.fitBounds(pts, { padding: [30, 30], maxZoom: 12 }); didFit = true; }
    renderRouteLine();
  }

  function renderRouteLine() {
    routeLayer.clearLayers();
    if (!S.route || !S.route.polyline) return;
    var line = L_.decodePolyline(S.route.polyline);
    L.polyline(line, { color: '#1e88e5', weight: 5, opacity: .8 }).addTo(routeLayer);
  }

  function toggleSelect(id) {
    if (S.selected[id]) delete S.selected[id]; else S.selected[id] = true;
    updateSel();
  }
  function updateSel() {
    $('#select-count').textContent = Object.keys(S.selected).length + ' selected';
    renderMap();
  }

  $('#fab-select').addEventListener('click', function () {
    S.selecting = !S.selecting;
    $('#fab-select').classList.toggle('on', S.selecting);
    $('#select-bar').classList.toggle('hidden', !S.selecting);
    $('#select-count').textContent = Object.keys(S.selected).length + ' selected';
    if (S.selecting) toast('Tap houses to add them to the route');
  });
  $('#select-visible').addEventListener('click', function () {
    visibleProps().forEach(function (p) { if (p.app && p.app.lat != null && p.status === 'active') S.selected[p.id] = true; });
    updateSel();
  });
  $('#select-clear').addEventListener('click', function () { S.selected = {}; updateSel(); });
  $('#select-done').addEventListener('click', function () {
    S.selecting = false; $('#fab-select').classList.remove('on'); $('#select-bar').classList.add('hidden');
    $('#rt-source').value = 'selected'; showView('route');
  });

  $('#fab-locate').addEventListener('click', function () { locate(true); });

  function locate(pan) {
    if (!navigator.geolocation) return Promise.resolve(null);
    return new Promise(function (resolve) {
      navigator.geolocation.getCurrentPosition(function (pos) {
        S.gps = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (map) {
          if (meMarker) meMarker.setLatLng([S.gps.lat, S.gps.lng]);
          else meMarker = L.circleMarker([S.gps.lat, S.gps.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#1e88e5', fillOpacity: 1 }).addTo(map);
          if (pan) map.setView([S.gps.lat, S.gps.lng], 13);
        }
        resolve(S.gps);
      }, function () { if (pan) toast('Location is off for this app'); resolve(null); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    });
  }

  /* ---------------- list ---------------- */
  function renderList() {
    var list = visibleProps();
    var o = origin();
    var sort = $('#list-sort').value;
    list.sort(function (a, b) {
      if (sort === 'distance' && o) return (L_.haversineMiles(o, a.app) || 9e9) - (L_.haversineMiles(o, b.app) || 9e9);
      if (sort === 'roi') return (L_.bestRoi(b) || -9) - (L_.bestRoi(a) || -9);
      if (sort === 'maxbid') return (L_.bestMaxBid(b) || 0) - (L_.bestMaxBid(a) || 0);
      if (sort === 'county') return (a.county + a.date).localeCompare(b.county + b.date);
      return (a.date || '9').localeCompare(b.date || '9');
    });
    $('#list-count').textContent = list.length + ' of ' + S.props.length + ' properties';
    $('#list').innerHTML = list.map(cardHtml).join('') || '<li class="muted pad">Nothing matches your filters.</li>';
    $$('#list .card').forEach(function (li) { li.onclick = function () { openProperty(li.dataset.id); }; });
  }

  function cardHtml(p) {
    var o = origin();
    var d = o && p.app ? L_.haversineMiles(o, p.app) : null;
    var cls = (p.app && p.app.cls) || 'none';
    return '<li class="card' + (p.status === 'canceled' ? ' canceled' : '') + '" data-id="' + p.id + '">' +
      '<div>' + shapeSvg(cls, 28) + '</div><div>' +
      '<div class="addr">' + esc(p.address) + '</div>' +
      '<div class="meta">' + esc(p.county) + ' · ' + L_.fmtDate(p.date) + (d != null ? ' · ' + d.toFixed(1) + ' mi' : '') + '</div>' +
      '<div>' + (p.status === 'canceled' ? '<span class="tag cancel">Canceled/postponed</span>' : '') +
      (p.status === 'passed' ? '<span class="tag passed">Passed' + (p.outcome ? ': ' + esc(p.outcome) : '') + '</span>' : '') +
      (p.app && p.app.secondVisit ? '<span class="tag second">2nd visit</span>' : '') +
      (p.auctionType === 'Tax sale' ? '<span class="tag">Tax sale</span>' : '') +
      (p.call ? '<span class="tag">' + esc(p.call.slice(0, 60)) + '</span>' : '') + '</div>' +
      '<div class="nums"><span>Open <b>' + L_.fmtMoney(p.minBid) + '</b></span><span>Max <b>' + L_.fmtMoney(L_.bestMaxBid(p)) +
      '</b></span><span>Reno <b>' + L_.fmtMoney(p.app && p.app.rehabEst != null ? p.app.rehabEst : p.estReno) + '</b></span><span>ROI <b>' +
      L_.fmtPct(L_.bestRoi(p)) + '</b></span></div></div></li>';
  }
  $('#list-sort').addEventListener('change', renderList);

  /* ---------------- property sheet ---------------- */
  var openId = null;
  function openProperty(id) {
    var p = byId(id); if (!p) return;
    openId = id;
    var cls = (p.app && p.app.cls) || 'none';
    var nav = L_.navLinks(p);
    var reno = p.app && p.app.rehabEst != null ? p.app.rehabEst : null;
    var media = (p.app && p.app.media) || [];
    var nextStop = routeNext(id);
    var html = '<button class="sheet-close" id="p-close" aria-label="Close">✕</button><h2>' + esc(p.address) + '</h2>' +
      '<div class="muted">' + esc(p.county) + ' County · ' + esc(p.auctionType) + ' · ' + L_.fmtDate(p.date) +
      (p.auctionTime ? ' ' + esc(p.auctionTime) : '') + ' · <a href="' + esc(p.auctionUrl) + '" target="_blank" rel="noopener">Auction site</a></div>' +
      '<div>' + (p.status === 'canceled' ? '<span class="tag cancel">Canceled / postponed</span>' : '') +
      (p.status === 'passed' ? '<span class="tag passed">Auction passed' + (p.outcome ? ': ' + esc(p.outcome) : '') + (p.soldPrice ? ' ' + L_.fmtMoney(p.soldPrice) : '') + '</span>' : '') +
      (p.verdict ? '<span class="tag">' + esc(p.verdict) + '</span>' : '') + '</div>' +
      '<div class="kv">' +
      kv('Opening bid', L_.fmtMoney(p.minBid)) + kv('My max bid', L_.fmtMoney(L_.bestMaxBid(p))) +
      kv('Est. rehab (sheet)', L_.fmtMoney(p.estReno)) + kv('Rehab (my inspection)', reno != null ? L_.fmtMoney(reno) : '—') +
      kv('Rent / mo', L_.fmtMoney(p.rent)) + kv('Net ROI', L_.fmtPct(L_.bestRoi(p))) +
      kv('ARV', L_.fmtMoney(p.arv)) + kv('Beds / baths / sqft', [p.beds, p.baths, p.sqft].map(function (x) { return x == null || x === '' ? '?' : x; }).join(' / ')) +
      '</div>' +
      '<h3>How was it?</h3><div class="classes">' + L_.CLASSES.map(function (c) {
        return '<button data-cls="' + c + '" class="' + (c === cls ? 'on' : '') + '">' + shapeSvg(c, 24) + esc(S.markers[c].label) + '</button>';
      }).join('') + '</div>' +
      '<div class="btn-row"><button class="btn" id="p-second">' + (p.app && p.app.secondVisit ? '✓ Needs 2nd visit' : 'Needs 2nd visit?') + '</button>' +
      '<button class="btn primary" id="p-inspect">✎ Inspect / notes</button></div>' +
      '<div class="btn-row" style="margin-top:8px"><a class="btn" href="' + nav.google + '" target="_blank" rel="noopener">Google Maps</a>' +
      '<a class="btn" href="' + nav.waze + '" target="_blank" rel="noopener">Waze</a>' +
      '<label class="btn" style="margin:0;text-align:center">📷 Photo/video<input id="p-media" type="file" accept="image/*,video/*" multiple hidden></label></div>' +
      (nextStop ? '<button class="btn big primary" id="p-next">Done here → next stop</button>' : '') +
      (p.app && p.app.summary ? '<h3>My inspection notes</h3><div class="notes">' + esc(p.app.summary) + '</div>' : '') +
      (media.length ? '<h3>Photos & videos</h3><div class="gallery">' + media.map(mediaThumb).join('') + '</div>' : '') +
      (p.call ? '<details open><summary>Call</summary><div class="notes">' + esc(p.call) + '</div></details>' : '') +
      (p.notes ? '<details><summary>Research notes</summary><div class="notes">' + esc(p.notes) + '</div></details>' : '') +
      (p.comp ? '<details><summary>Comps</summary><div class="notes">' + esc(p.comp) + '</div></details>' : '') +
      '<details id="p-hist"><summary>Inspection history</summary><div class="muted">Loading…</div></details>' +
      (p.listings && p.listings.length > 1 ? '<details><summary>Listed ' + p.listings.length + ' times</summary><div class="notes">' +
        p.listings.map(function (l) { return l.tab + ' · ' + l.date + ' · ' + l.status; }).join('\n') + '</div></details>' : '') +
      (p.app && p.app.lat == null ? '<p class="error">Not on the map yet (address not found). <button class="btn small" id="p-here">Use my location</button></p>' : '') +
      '<p class="muted">Sheet tab: ' + esc(p.tab) + '</p>';
    $('#sheet-body').innerHTML = html;
    $('#sheet').classList.remove('hidden');
    $('#sheet').scrollTop = 0;
    $$('#sheet [data-cls]').forEach(function (b) {
      b.onclick = function () {
        var c = b.dataset.cls;
        queue({ type: 'classify', id: p.id, address: p.address, cls: c });
        toast(c === 'none' ? 'Marked not visited' : 'Saved: ' + S.markers[c].label + ' · inspection logged');
        openProperty(p.id);
      };
    });
    $('#p-second').onclick = function () {
      queue({ type: 'secondVisit', id: p.id, address: p.address, value: !(p.app && p.app.secondVisit) });
      openProperty(p.id);
    };
    $('#p-inspect').onclick = function () { openInspection(p.id); };
    $('#p-close').onclick = closeSheet;
    $('#p-media').onchange = function (e) { addMedia(p, e.target.files); };
    if ($('#p-next')) $('#p-next').onclick = function () { markStopDone(p.id); };
    if ($('#p-here')) $('#p-here').onclick = function () {
      locate(false).then(function (g) { if (g) queue({ type: 'setLocation', id: p.id, address: p.address, lat: g.lat, lng: g.lng }); });
    };
    $('#p-hist').addEventListener('toggle', function (ev) {
      if (!ev.target.open || ev.target.dataset.loaded) return;
      ev.target.dataset.loaded = '1';
      api('history', { id: p.id }).then(function (res) {
        var h = (res.history || []).map(function (x) {
          return '<div class="section"><b>' + new Date(x.at).toLocaleString() + '</b> · ' + esc(S.markers[x.cls] ? S.markers[x.cls].label : x.cls) +
            (x.rehabEst ? ' · rehab ' + L_.fmtMoney(x.rehabEst) : '') + (x.opinion ? '<div>' + esc(x.opinion) + '</div>' : '') +
            (x.notes ? '<div class="notes">' + esc(x.notes) + '</div>' : '') +
            (x.transcript ? '<details><summary>Voice transcript</summary><div class="notes">' + esc(x.transcript) + '</div></details>' : '') + '</div>';
        }).join('');
        ev.target.querySelector('div').outerHTML = '<div>' + (h || '<p class="muted">No inspections yet.</p>') + '</div>';
      }).catch(function () { ev.target.querySelector('div').textContent = 'Needs signal.'; delete ev.target.dataset.loaded; });
    });
    if (map && p.app && p.app.lat != null && S.view === 'map') map.panTo([p.app.lat, p.app.lng]);
  }
  function kv(k, v) { return '<div><small>' + esc(k) + '</small><b>' + esc(v) + '</b></div>'; }
  function mediaThumb(m) {
    var thumb = 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(m.fileId) + '&sz=w300';
    return '<a href="' + esc(m.url) + '" target="_blank" rel="noopener"><img loading="lazy" src="' + thumb + '" alt="">' +
      (m.kind === 'video' ? '<span class="vid">▶</span>' : '') + '</a>';
  }
  function closeSheet() { $('#sheet').classList.add('hidden'); openId = null; }
  // swipe-down / tap-map to close
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeSheet(); closePanel(); } });
  (function () {
    var y0 = null, el = $('#sheet');
    el.addEventListener('touchstart', function (e) { if (el.scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
    el.addEventListener('touchmove', function (e) { if (y0 != null && e.touches[0].clientY - y0 > 90) { closeSheet(); y0 = null; } }, { passive: true });
    el.addEventListener('touchend', function () { y0 = null; });
    $('.sheet-handle').addEventListener('click', closeSheet);
  })();

  function addMedia(p, files) {
    Array.prototype.forEach.call(files || [], function (f) {
      if (f.size > 35 * 1024 * 1024) {
        toast(f.name + ' is over 35 MB. Trim the video or upload it in the Drive app.', 5000);
        return;
      }
      var stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      var name = stamp + '-' + (f.name || 'capture');
      queue({ type: 'upload', id: p.id, address: p.address, name: name }, f);
    });
    toast('Saved on the phone, uploading…');
  }

  /* ---------------- panels ---------------- */
  function openPanel(title, html) {
    $('#panel-title').textContent = title; $('#panel-body').innerHTML = html;
    $('#panel').classList.remove('hidden'); $('#panel-body').scrollTop = 0;
  }
  function closePanel() { $('#panel').classList.add('hidden'); }
  $('#panel-close').addEventListener('click', closePanel);

  /* ---------------- inspection ---------------- */
  var INSPECT_FIELDS = [
    ['general', 'General condition', ['Good', 'Fair', 'Poor', 'Unknown']],
    ['exterior', 'Exterior', ['Good', 'Fair', 'Poor']],
    ['roof', 'Roof', ['Newer', 'Good', 'Old / worn', 'Needs replacing', 'Tarp / damage']],
    ['windows', 'Windows', ['Newer vinyl', 'Original', 'Broken', 'Boarded']],
    ['siding', 'Siding', ['Good', 'Needs paint', 'Damaged', 'Brick']],
    ['foundation', 'Foundation', ['No concerns', 'Cracks seen', 'Bowing / settling', 'Not visible']],
    ['garage', 'Garage', ['None', 'Attached', 'Detached', 'Needs work']],
    ['neighborhood', 'Neighborhood', ['Strong', 'Decent', 'Mixed', 'Rough']],
    ['occupancy', 'Occupancy', ['Vacant', 'Occupied', 'Can’t tell']],
    ['problems', 'Potential problems', ['Water damage', 'Fire damage', 'Overgrown', 'Code notice', 'Busy street', 'Trash out', 'Animals']]
  ];
  var STATUSES = [['confirmed', 'Seen myself'], ['estimate', 'Estimate'], ['not_inspected', 'Couldn’t check']];

  function openInspection(id) {
    var p = byId(id); if (!p) return;
    closeSheet();
    var draftKey = 'draft.' + id;
    var d = store.get(draftKey, { fields: {}, notes: '', transcript: '', rehabEst: '', opinion: '', cls: (p.app && p.app.cls) || 'none', secondVisit: !!(p.app && p.app.secondVisit) });
    var html = '<p class="muted">' + esc(p.address) + '</p>' +
      '<div class="section"><h3>Speak your notes</h3><div class="mic"><button class="btn" id="i-mic">🎤 Start talking</button>' +
      '<span class="muted" id="i-mic-msg">Or tap the mic on your keyboard inside the notes box.</span></div>' +
      '<label>Notes<textarea id="i-notes" placeholder="What you saw…">' + esc(d.notes) + '</textarea></label>' +
      '<button class="btn small" id="i-organize">Sort my notes into the fields</button>' +
      '<div id="i-proposal"></div></div>' +
      INSPECT_FIELDS.map(function (f) {
        var v = d.fields[f[0]] || {};
        var multi = f[0] === 'problems';
        var chosen = multi ? String(v.value || '').split(', ').filter(Boolean) : [v.value];
        return '<div class="section" data-field="' + f[0] + '"><h3>' + esc(f[1]) + '</h3><div class="chips">' +
          f[2].map(function (o) { return '<button class="chip' + (chosen.indexOf(o) >= 0 ? ' on' : '') + '" data-opt="' + esc(o) + '"' + (multi ? ' data-multi="1"' : '') + '>' + esc(o) + '</button>'; }).join('') +
          '</div><input type="text" class="f-note" placeholder="Detail (optional)" value="' + esc(v.note || '') + '" style="margin-top:8px">' +
          (multi ? '' : '<div class="status3">' + STATUSES.map(function (s) {
            return '<button data-status="' + s[0] + '" class="' + ((v.status || 'confirmed') === s[0] ? 'on' : '') + '">' + s[1] + '</button>';
          }).join('') + '</div>') + '</div>';
      }).join('') +
      '<div class="section"><h3>Interior</h3><p class="muted">Exterior visits do not confirm the inside. Only fill this if you went in.</p>' +
      '<div class="chips" data-field="interior">' + ['Not inspected', 'Seen: good', 'Seen: needs cosmetics', 'Seen: heavy work'].map(function (o) {
        var cur = (d.fields.interior && d.fields.interior.value) || 'Not inspected';
        return '<button class="chip' + (cur === o ? ' on' : '') + '" data-opt="' + esc(o) + '">' + esc(o) + '</button>';
      }).join('') + '</div></div>' +
      '<div class="section"><h3>Money</h3><div class="row2">' +
      '<label>My rehab estimate ($)<input id="i-reno" type="number" inputmode="numeric" value="' + esc(d.rehabEst) + '"></label>' +
      '<label>I’d pay up to ($)<input id="i-maxp" type="number" inputmode="numeric" value="' + esc(d.maxPrice || '') + '"></label></div>' +
      '<label>Overall opinion<input id="i-opinion" type="text" value="' + esc(d.opinion) + '" placeholder="e.g. Worth a bid under $40K"></label></div>' +
      '<div class="section"><h3>Verdict</h3><div class="classes">' + L_.CLASSES.map(function (c) {
        return '<button data-icls="' + c + '" class="' + (c === d.cls ? 'on' : '') + '">' + shapeSvg(c, 24) + esc(S.markers[c].label) + '</button>';
      }).join('') + '</div><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="i-second" style="width:auto;min-height:0"' + (d.secondVisit ? ' checked' : '') + '> Needs a second visit</label></div>' +
      '<button class="btn primary big" id="i-save">Save inspection</button>' +
      '<p class="muted">Saves on the phone first, then to your sheet when there is signal.</p>';
    openPanel('Inspection', html);

    var body = $('#panel-body');
    function collect() {
      var fields = {};
      $$('[data-field]', body).forEach(function (sec) {
        var key = sec.dataset.field;
        var on = $$('.chip.on', sec).map(function (c) { return c.dataset.opt; });
        var note = $('.f-note', sec);
        var st = $('.status3 .on', sec);
        if (on.length || (note && note.value)) fields[key] = { value: on.join(', '), note: note ? note.value : '', status: st ? st.dataset.status : 'confirmed' };
      });
      if (fields.interior && fields.interior.value === 'Not inspected') fields.interior.status = 'not_inspected';
      var cls = $('[data-icls].on', body);
      return {
        fields: fields, notes: $('#i-notes').value, transcript: d.transcript || '', rehabEst: $('#i-reno').value,
        maxPrice: $('#i-maxp').value, opinion: $('#i-opinion').value, cls: cls ? cls.dataset.icls : 'none',
        secondVisit: $('#i-second').checked
      };
    }
    function saveDraft() { d = Object.assign(d, collect()); store.set(draftKey, d); }
    body.addEventListener('input', saveDraft);
    body.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.opt !== undefined) {
        var box = b.parentElement;
        if (!b.dataset.multi) $$('.chip', box).forEach(function (c) { if (c !== b) c.classList.remove('on'); });
        b.classList.toggle('on');
        saveDraft();
      } else if (b.dataset.status) {
        $$('button', b.parentElement).forEach(function (c) { c.classList.remove('on'); }); b.classList.add('on'); saveDraft();
      } else if (b.dataset.icls) {
        $$('[data-icls]', body).forEach(function (c) { c.classList.remove('on'); }); b.classList.add('on'); saveDraft();
      }
    });

    // voice
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    var rec = null;
    $('#i-mic').onclick = function () {
      if (!SR) { $('#i-mic-msg').textContent = 'Voice not available here: use the mic key on your keyboard.'; $('#i-notes').focus(); return; }
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true;
      var base = $('#i-notes').value ? $('#i-notes').value.trim() + ' ' : '';
      var finalText = '';
      rec.onresult = function (ev) {
        var interim = '';
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i].isFinal) finalText += ev.results[i][0].transcript + ' ';
          else interim += ev.results[i][0].transcript;
        }
        $('#i-notes').value = base + finalText + interim;
      };
      rec.onend = function () {
        $('#i-mic').textContent = '🎤 Start talking'; $('#i-mic').classList.remove('rec'); rec = null;
        d.transcript = ((d.transcript || '') + ' ' + finalText).trim();
        saveDraft(); proposeFromNotes();
      };
      rec.onerror = function (ev) { $('#i-mic-msg').textContent = 'Mic: ' + ev.error; };
      rec.start();
      $('#i-mic').textContent = '■ Stop'; $('#i-mic').classList.add('rec');
      $('#i-mic-msg').textContent = 'Listening… speak naturally.';
    };

    function proposeFromNotes() {
      var text = $('#i-notes').value;
      var o = L_.organizeNote(text);
      var items = [];
      Object.keys(o.fields).forEach(function (k) {
        items.push(['field', k, o.fields[k], k + ': ' + (o.fields[k].value || 'noted') + ' — "' + o.fields[k].note + '"']);
      });
      if (o.rehabEst) items.push(['reno', 'rehabEst', o.rehabEst, 'Rehab estimate ' + L_.fmtMoney(o.rehabEst) + ' (your estimate)']);
      if (o.maxPrice) items.push(['maxp', 'maxPrice', o.maxPrice, 'You’d pay up to ' + L_.fmtMoney(o.maxPrice)]);
      if (o.opinion) items.push(['op', 'opinion', o.opinion, 'Opinion: ' + o.opinion]);
      if (o.cls) items.push(['cls', 'cls', o.cls, 'Verdict: ' + S.markers[o.cls].label]);
      if (o.secondVisit) items.push(['second', 'secondVisit', true, 'Needs a second visit']);
      if (!items.length) { $('#i-proposal').innerHTML = '<p class="muted">Nothing to sort yet.</p>'; return; }
      $('#i-proposal').innerHTML = '<div class="proposal"><b>Suggested from your notes</b> — check before applying:<ul>' +
        items.map(function (it, i) { return '<li><label style="display:inline;font-weight:400"><input type="checkbox" data-pi="' + i + '" checked style="width:auto;min-height:0"> ' + esc(it[3]) + '</label></li>'; }).join('') +
        '</ul><button class="btn small primary" id="i-apply">Apply checked</button> <span class="ai-note">Sorted on your phone by keywords. Your original words stay saved.</span></div>';
      $('#i-apply').onclick = function () {
        $$('[data-pi]', body).forEach(function (cb) {
          if (!cb.checked) return;
          var it = items[Number(cb.dataset.pi)];
          if (it[0] === 'field') {
            var sec = $('[data-field="' + it[1] + '"]', body);
            if (sec) {
              var val = it[2].value;
              var chip = $$('.chip', sec).filter(function (c) { return c.dataset.opt.toLowerCase().indexOf(String(val).toLowerCase().split(' ')[0]) === 0; })[0];
              if (chip && !chip.classList.contains('on')) chip.click();
              var n = $('.f-note', sec); if (n && !n.value) n.value = it[2].note;
            }
          } else if (it[0] === 'reno') { $('#i-reno').value = it[2]; }
          else if (it[0] === 'maxp') { $('#i-maxp').value = it[2]; }
          else if (it[0] === 'op') { $('#i-opinion').value = it[2]; }
          else if (it[0] === 'cls') { var b2 = $('[data-icls="' + it[2] + '"]', body); if (b2) b2.click(); }
          else if (it[0] === 'second') { $('#i-second').checked = true; }
        });
        saveDraft(); $('#i-proposal').innerHTML = '<p class="muted">Applied. Review below, then save.</p>';
      };
    }
    $('#i-organize').onclick = proposeFromNotes;

    $('#i-save').onclick = function () {
      var c = collect();
      var opinion = c.opinion + (c.maxPrice ? (c.opinion ? ' · ' : '') + 'Would pay up to ' + L_.fmtMoney(c.maxPrice) : '');
      queue({ type: 'inspection', id: p.id, address: p.address, cls: c.cls, secondVisit: c.secondVisit, fields: c.fields,
        notes: c.notes, transcript: c.transcript, rehabEst: c.rehabEst ? Number(c.rehabEst) : '', opinion: opinion });
      store.del(draftKey);
      closePanel();
      toast('Inspection saved');
      // Offer to push a new rehab number into the sheet — only with an explicit yes
      if (c.rehabEst && Number(c.rehabEst) > 0 && p.status !== 'passed') proposeReno(p, Number(c.rehabEst));
      else if (routeNext(p.id)) markStopDone(p.id); else openProperty(p.id);
    };
  }

  function proposeReno(p, est) {
    var cur = p.estReno;
    var sqft = (Number(p.sqft) || 0) + (Number(p.basement) || 0);
    var per = sqft ? Math.round(est / sqft * 100) / 100 : null;
    openPanel('Update the sheet?',
      '<div class="proposal"><p><b>' + esc(p.address) + '</b></p><ul>' +
      '<li>Est. rehab: ' + L_.fmtMoney(cur) + ' → <b>' + L_.fmtMoney(est) + '</b></li>' +
      (per ? '<li>How: Reno $/sqft ' + esc(p.renoPerSqft == null ? '—' : p.renoPerSqft) + ' → <b>' + per + '</b> (your formulas stay; they recalculate max bid and ROI)</li>' : '<li class="error">No sqft on this row, so the sheet can’t take it as $/sqft.</li>') +
      '</ul><p>Your max bid is <b>not</b> changed by hand — the sheet’s own formulas will redo it.</p></div>' +
      '<div class="btn-row"><button class="btn" id="r-no">Keep the sheet as is</button>' +
      (per ? '<button class="btn primary" id="r-yes">Yes, update the sheet</button>' : '') + '</div>');
    $('#r-no').onclick = function () { closePanel(); after(); };
    if ($('#r-yes')) $('#r-yes').onclick = function () {
      queue({ type: 'applyReno', id: p.id, address: p.address, estReno: est });
      closePanel(); toast('Sending to the sheet…'); after();
    };
    function after() { if (routeNext(p.id)) markStopDone(p.id); else openProperty(p.id); }
  }

  /* ---------------- filters ---------------- */
  function uniq(arr) { return arr.filter(function (x, i) { return x && arr.indexOf(x) === i; }).sort(); }
  function openFilters() {
    var f = S.filters;
    var counties = uniq(S.props.map(function (p) { return p.county; }));
    var cities = uniq(S.props.map(function (p) { return p.city; }));
    var zips = uniq(S.props.map(function (p) { return p.zip; }));
    var types = uniq(S.props.map(function (p) { return p.auctionType; }));
    function chips(key, values, labels) {
      return '<div class="chips" data-fkey="' + key + '">' + values.map(function (v, i) {
        return '<button class="chip' + (f[key].indexOf(v) >= 0 ? ' on' : '') + '" data-v="' + esc(v) + '">' + esc(labels ? labels[i] : v) + '</button>';
      }).join('') + '</div>';
    }
    openPanel('Filters',
      '<label>County</label>' + chips('counties', counties) +
      '<label>Status</label><div class="chips" data-radio="visited">' + [['all', 'All'], ['no', 'Not visited'], ['yes', 'Visited']].map(function (o) {
        return '<button class="chip' + (f.visited === o[0] ? ' on' : '') + '" data-v="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>' +
      '<label>My verdict</label>' + chips('classes', L_.CLASSES, L_.CLASSES.map(function (c) { return S.markers[c].label; })) +
      '<label>Auction type</label>' + chips('types', types) +
      '<div class="row2"><label>Auction from<input type="date" id="f-from" value="' + esc(f.dateFrom) + '"></label>' +
      '<label>Auction to<input type="date" id="f-to" value="' + esc(f.dateTo) + '"></label></div>' +
      '<div class="chips" style="margin-top:8px"><button class="chip" id="f-week">Next 7 days</button><button class="chip" id="f-month">Next 30 days</button></div>' +
      '<div class="row2"><label>Max bid at least ($)<input type="number" id="f-mbmin" value="' + esc(f.maxBidMin == null ? '' : f.maxBidMin) + '"></label>' +
      '<label>Max bid at most ($)<input type="number" id="f-mbmax" value="' + esc(f.maxBidMax == null ? '' : f.maxBidMax) + '"></label></div>' +
      '<div class="row3"><label>Rehab up to ($)<input type="number" id="f-reno" value="' + esc(f.renoMax == null ? '' : f.renoMax) + '"></label>' +
      '<label>ROI at least (%)<input type="number" id="f-roi" value="' + esc(f.roiMin == null ? '' : f.roiMin) + '"></label>' +
      '<label>Within (mi)<input type="number" id="f-dist" value="' + esc(f.distanceMax == null ? '' : f.distanceMax) + '"></label></div>' +
      '<label class="toggle"><input type="checkbox" id="f-second"' + (f.secondVisit ? ' checked' : '') + ' style="width:auto;min-height:0"> Only “needs 2nd visit”</label>' +
      '<label class="toggle"><input type="checkbox" id="f-hrej"' + (f.hideRejected ? ' checked' : '') + ' style="width:auto;min-height:0"> Hide rejected</label>' +
      '<label class="toggle"><input type="checkbox" id="f-offmap"' + (f.showOffMap ? ' checked' : '') + ' style="width:auto;min-height:0"> Show properties taken off the map (ON MAP unchecked in the sheet)</label>' +
      '<label class="toggle"><input type="checkbox" id="f-hcan"' + (f.hideCanceled ? ' checked' : '') + ' style="width:auto;min-height:0"> Hide canceled / postponed (gray)</label>' +
      '<label class="toggle"><input type="checkbox" id="f-pass"' + (f.showPassed ? ' checked' : '') + ' style="width:auto;min-height:0"> Show past auctions (PASSED)</label>' +
      '<details><summary>City (' + cities.length + ')</summary>' + chips('cities', cities) + '</details>' +
      '<details><summary>ZIP (' + zips.length + ')</summary>' + chips('zips', zips) + '</details>' +
      '<div class="btn-row" style="margin-top:14px"><button class="btn" id="f-reset">Reset</button><button class="btn primary" id="f-apply">Show <span id="f-n"></span></button></div>');
    var body = $('#panel-body');
    function read() {
      $$('[data-fkey]', body).forEach(function (box) {
        f[box.dataset.fkey] = $$('.chip.on', box).map(function (c) { return c.dataset.v; });
      });
      var vr = $('[data-radio="visited"] .on', body); f.visited = vr ? vr.dataset.v : 'all';
      f.dateFrom = $('#f-from').value; f.dateTo = $('#f-to').value;
      function n(id) { var v = $(id).value; return v === '' ? null : Number(v); }
      f.maxBidMin = n('#f-mbmin'); f.maxBidMax = n('#f-mbmax'); f.renoMax = n('#f-reno'); f.roiMin = n('#f-roi'); f.distanceMax = n('#f-dist');
      f.secondVisit = $('#f-second').checked; f.hideRejected = $('#f-hrej').checked; f.showOffMap = $('#f-offmap').checked; f.hideCanceled = $('#f-hcan').checked; f.showPassed = $('#f-pass').checked;
      $('#f-n').textContent = '(' + visibleProps().length + ')';
    }
    body.addEventListener('click', function (e) {
      var b = e.target.closest('.chip'); if (!b) return;
      var radio = b.parentElement.dataset.radio;
      if (radio) $$('.chip', b.parentElement).forEach(function (c) { c.classList.remove('on'); });
      if (b.id === 'f-week' || b.id === 'f-month') {
        var t = L_.todayIso(); $('#f-from').value = t; $('#f-to').value = L_.addDays(t, b.id === 'f-week' ? 7 : 30);
      } else b.classList.toggle('on', radio ? true : undefined);
      read();
    });
    body.addEventListener('input', read);
    body.addEventListener('change', read);
    if (f.distanceMax && !origin()) locate(false);
    read();
    $('#f-reset').onclick = function () { S.filters = L_.emptyFilters(); store.set('filters', S.filters); openFilters(); renderAll(); };
    $('#f-apply').onclick = function () { read(); store.set('filters', f); closePanel(); didFit = false; renderAll(); };
  }
  $('#btn-filters').addEventListener('click', openFilters);
  var searchT;
  $('#search').addEventListener('input', function () {
    clearTimeout(searchT);
    searchT = setTimeout(function () { S.filters.text = $('#search').value.trim(); renderAll(); }, 200);
  });

  /* ---------------- route ---------------- */
  function renderRouteForm() {
    var counties = uniq(S.props.map(function (p) { return p.county; }));
    var picked = store.get('rtCounties', []);
    $('#rt-counties').innerHTML = counties.map(function (c) {
      return '<button class="chip' + (picked.indexOf(c) >= 0 ? ' on' : '') + '" data-c="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('');
    $$('#rt-counties .chip').forEach(function (b) {
      b.onclick = function () { b.classList.toggle('on'); store.set('rtCounties', $$('#rt-counties .chip.on').map(function (x) { return x.dataset.c; })); };
    });
    $('#rt-max').value = S.prefs.maxStops; $('#rt-inspect').value = S.prefs.inspectMin;
    if (!S.home) { $('#rt-start').value = 'gps'; }
    var saved = S.routes.filter(function (r) { return r.status !== 'done'; });
    $('#route-saved').innerHTML = (S.route ? '<div class="section"><b>Current route:</b> ' + esc(S.route.name) + ' · ' +
      S.route.done.length + '/' + S.route.stops.length + ' done <button class="btn small" id="rt-show">Show</button></div>' : '') +
      (saved.length ? '<details><summary>Saved routes (' + saved.length + ')</summary>' + saved.map(function (r) {
        return '<div class="section"><b>' + esc(r.name) + '</b> · ' + (r.done ? r.done.length : 0) + '/' + r.stops.length +
          ' done <button class="btn small" data-load="' + r.id + '">Continue</button> <button class="btn small" data-delr="' + r.id + '">Delete</button></div>';
      }).join('') + '</details>' : '');
    if ($('#rt-show')) $('#rt-show').onclick = function () { renderRouteResult(); };
    $$('[data-load]').forEach(function (b) {
      b.onclick = function () {
        var r = S.routes.filter(function (x) { return x.id === b.dataset.load; })[0];
        if (r) { S.route = r; S.route.done = S.route.done || []; store.set('activeRoute', S.route); renderRouteResult(); renderMap(); }
      };
    });
    $$('[data-delr]').forEach(function (b) {
      b.onclick = function () {
        if (!confirm('Delete this saved route?')) return;
        queue({ type: 'deleteRoute', routeId: b.dataset.delr });
        S.routes = S.routes.filter(function (x) { return x.id !== b.dataset.delr; }); renderRouteForm();
      };
    });
    if (S.route) renderRouteResult();
  }

  function routeCandidates() {
    var src = $('#rt-source').value;
    var counties = $$('#rt-counties .chip.on').map(function (x) { return x.dataset.c; });
    var list;
    if (src === 'selected') list = S.props.filter(function (p) { return S.selected[p.id]; });
    else {
      list = visibleProps().filter(function (p) { return p.status === 'active'; });
      if (src === 'unvisited') list = list.filter(function (p) { return !L_.isVisited(p); });
      if (src === 'week') { var t = L_.todayIso(), w = L_.addDays(t, 7); list = list.filter(function (p) { return p.date >= t && p.date <= w; }); }
    }
    if (counties.length) list = list.filter(function (p) { return counties.indexOf(p.county) >= 0; });
    return list.filter(function (p) { return p.app && p.app.lat != null; });
  }

  $('#rt-plan').addEventListener('click', function () {
    var cands = routeCandidates();
    if (!cands.length) { $('#rt-msg').textContent = 'No stops: pick houses on the map (＋ Route) or change the options.'; return; }
    S.prefs.maxStops = Number($('#rt-max').value) || 10; S.prefs.inspectMin = Number($('#rt-inspect').value) || 0; store.set('prefs', S.prefs);
    $('#rt-msg').textContent = 'Finding your location…';
    var getStart = $('#rt-start').value === 'home' && S.home ? Promise.resolve(S.home) : locate(false);
    getStart.then(function (start) {
      if (!start) { $('#rt-msg').textContent = 'Need your location or a saved home (More → Home).'; return; }
      var endSel = $('#rt-end').value;
      var end = endSel === 'home' && S.home ? S.home : null;
      var prio = $('#rt-priority').value;
      var hours = Number($('#rt-hours').value);
      $('#rt-msg').textContent = 'Planning the best order on real roads (' + cands.length + ' candidates)…';
      api('route', {
        start: start, end: end, roundTrip: endSel === 'return', priority: prio,
        maxStops: S.prefs.maxStops, maxMinutes: hours ? hours * 60 : null, inspectMinutes: S.prefs.inspectMin,
        stops: cands.map(function (p) {
          return { id: p.id, lat: p.app.lat, lng: p.app.lng, priority: prio === 'roi' ? (L_.bestRoi(p) || 0) : p.date };
        })
      }).then(function (res) {
        if (!res.ok) { $('#rt-msg').textContent = res.error || 'Route failed'; return; }
        var plan = res.plan;
        var t = new Date();
        S.route = {
          id: 'R' + uid(), name: t.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' + plan.order.length + ' stops',
          stops: plan.order, done: [], legs: plan.legs, meters: plan.meters, driveSeconds: plan.driveSeconds,
          totalMinutes: plan.totalMinutes, inspectMinutes: plan.inspectMinutes, polyline: plan.polyline, start: start,
          end: endSel === 'return' ? start : end, created: t.toISOString(), status: 'open'
        };
        store.set('activeRoute', S.route);
        queue({ type: 'saveRoute', route: S.route });
        $('#rt-msg').textContent = plan.dropped.length ? plan.dropped.length + ' stop(s) left out to fit your limits.' : '';
        S.selected = {};
        renderRouteResult(); renderMap();
      }).catch(function (e) { $('#rt-msg').textContent = 'Needs signal to plan: ' + e.message; });
    });
  });

  function routeNext(afterId) {
    if (!S.route) return null;
    var i = S.route.stops.indexOf(afterId);
    if (i < 0) return null;
    for (var k = 0; k < S.route.stops.length; k++) {
      var id = S.route.stops[k];
      if (id !== afterId && S.route.done.indexOf(id) < 0) return id;
    }
    return null;
  }
  function markStopDone(id) {
    if (!S.route) return;
    if (S.route.done.indexOf(id) < 0) S.route.done.push(id);
    saveActiveRoute();
    var next = S.route.stops.filter(function (x) { return S.route.done.indexOf(x) < 0; })[0];
    if (next) { toast('Next stop'); openProperty(next); }
    else { toast('Route finished 🎉'); S.route.status = 'done'; saveActiveRoute(); closeSheet(); showView('route'); }
  }
  function saveActiveRoute() {
    store.set('activeRoute', S.route);
    queue({ type: 'saveRoute', route: S.route, status: S.route.status });
  }

  function renderRouteResult() {
    var r = S.route; if (!r) { $('#rt-result').innerHTML = ''; return; }
    var stops = r.stops.map(byId).filter(Boolean);
    var remaining = stops.filter(function (p) { return r.done.indexOf(p.id) < 0; });
    var next = remaining[0];
    var miles = (r.meters || 0) / 1609.34;
    var eta = new Date(Date.now() + (r.totalMinutes || 0) * 60000);
    var gLinks = L_.googleMapsLinks(r.start, remaining.map(function (p) { return { lat: p.app.lat, lng: p.app.lng }; }), r.end);
    $('#rt-result').innerHTML =
      '<div class="totals"><span>' + stops.length + ' stops</span><span>' + miles.toFixed(1) + ' mi</span><span>Drive ' +
      L_.fmtMinutes((r.driveSeconds || 0) / 60) + '</span><span>Total ' + L_.fmtMinutes(r.totalMinutes) + '</span><span>Done ≈ ' +
      eta.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '</span></div>' +
      (next ? '<div class="next-card"><div>Next: <b>' + esc(next.address) + '</b></div><div class="btn-row" style="margin-top:8px">' +
        '<a class="btn" href="' + L_.navLinks(next).google + '" target="_blank" rel="noopener">Navigate</a>' +
        '<a class="btn" href="' + L_.navLinks(next).waze + '" target="_blank" rel="noopener">Waze</a>' +
        '<button class="btn" id="rt-arrive">I’m here</button></div></div>' : '<p><b>All stops done.</b></p>') +
      '<div class="btn-row">' + gLinks.map(function (u, i) {
        return '<a class="btn small" href="' + u + '" target="_blank" rel="noopener">Whole route in Google Maps' + (gLinks.length > 1 ? ' (part ' + (i + 1) + ')' : '') + '</a>';
      }).join('') + '</div>' +
      '<ul class="stops">' + stops.map(function (p, i) {
        var done = r.done.indexOf(p.id) >= 0;
        return '<li class="' + (done ? 'done' : '') + '"><span class="n">' + (i + 1) + '</span><div><b>' + esc(p.address) + '</b><div class="muted">' +
          esc(p.county) + ' · ' + L_.fmtDate(p.date) + (r.legs && r.legs[i] ? ' · ' + L_.fmtMinutes(r.legs[i].seconds / 60) + ' drive' : '') + '</div></div>' +
          '<div class="act"><button data-up="' + i + '" aria-label="Move up">↑</button><button data-down="' + i + '" aria-label="Move down">↓</button>' +
          '<button data-rm="' + i + '" aria-label="Remove">✕</button></div></li>';
      }).join('') + '</ul>' +
      '<div class="btn-row"><button class="btn" id="rt-addsel">＋ Add stops from map</button><button class="btn" id="rt-clear">End route</button></div>' +
      '<p class="muted">Reordering by hand keeps the drive times from the plan as estimates. Re-plan for exact times.</p>';
    if ($('#rt-arrive')) $('#rt-arrive').onclick = function () { openProperty(next.id); };
    $$('[data-up],[data-down],[data-rm]', $('#rt-result')).forEach(function (b) {
      b.onclick = function () {
        var i = Number(b.dataset.up || b.dataset.down || b.dataset.rm);
        var s = r.stops;
        if (b.dataset.up !== undefined && i > 0) { var t1 = s[i - 1]; s[i - 1] = s[i]; s[i] = t1; }
        else if (b.dataset.down !== undefined && i < s.length - 1) { var t2 = s[i + 1]; s[i + 1] = s[i]; s[i] = t2; }
        else if (b.dataset.rm !== undefined) { s.splice(i, 1); if (r.legs) r.legs.splice(i, 1); }
        r.polyline = ''; // line no longer matches; markers still numbered
        saveActiveRoute(); renderRouteResult(); renderMap();
      };
    });
    $('#rt-addsel').onclick = function () {
      r.stops.forEach(function (id) { S.selected[id] = true; });
      $('#rt-source').value = 'selected'; showView('map'); $('#fab-select').click();
      toast('Tap houses to add, then Plan route to re-plan');
    };
    $('#rt-clear').onclick = function () {
      if (!confirm('End this route? It stays in Saved routes if unfinished.')) return;
      S.route = null; store.del('activeRoute'); renderRouteForm(); renderMap(); $('#rt-result').innerHTML = '';
    };
  }

  /* ---------------- dashboard ---------------- */
  function renderDash() {
    var d = L_.dashboard(S.props);
    function tile(n, label, act) { return '<button class="tile" data-act="' + act + '"><b>' + n + '</b><small>' + label + '</small></button>'; }
    $('#dash').innerHTML = '<h2>Overview</h2><div class="tiles">' +
      tile(d.total, 'Active properties', 'all') + tile(d.notVisited, 'Not visited', 'unvisited') +
      tile(d.visited, 'Visited', 'visited') + tile(d.excellent, 'Excellent', 'excellent') + tile(d.good, 'Good', 'good') +
      tile(d.upcoming, 'Auctions next 7 days', 'week') + tile(d.incomplete, 'Research incomplete', 'incomplete') +
      tile(d.secondVisit, 'Need 2nd visit', 'second') + '</div>' +
      '<h2 style="margin-top:20px">Ready to bid</h2><p class="muted">Your Excellent and Good houses with auctions still ahead, soonest first. The app never bids or changes a max bid by itself.</p>' +
      (d.ready.length ? d.ready.map(function (p) {
        var media = (p.app.media || []).filter(function (m) { return m.kind === 'video'; });
        return '<div class="section" data-open="' + p.id + '"><div style="display:flex;gap:8px;align-items:center">' + shapeSvg(p.app.cls, 24) +
          '<b>' + esc(p.address) + '</b></div><div class="muted">' + L_.fmtDate(p.date) + ' · ' + esc(p.county) + '</div>' +
          '<div class="kv">' + kv('Opening', L_.fmtMoney(p.minBid)) + kv('My max bid', L_.fmtMoney(L_.bestMaxBid(p))) +
          kv('Rehab', L_.fmtMoney(p.app.rehabEst != null ? p.app.rehabEst : p.estReno)) + kv('ROI', L_.fmtPct(L_.bestRoi(p))) + '</div>' +
          (p.app.summary ? '<div class="notes">' + esc(p.app.summary.split('\n')[0]) + '</div>' : '') +
          (media.length ? '<div>' + media.map(function (m) { return '<a href="' + esc(m.url) + '" target="_blank" rel="noopener">▶ ' + esc(m.name) + '</a>'; }).join('<br>') + '</div>' : '') +
          '</div>';
      }).join('') : '<p class="muted">Nothing yet. Mark houses Excellent or Good after you see them.</p>');
    $$('#dash [data-open]').forEach(function (el) { el.onclick = function (e) { if (!e.target.closest('a')) openProperty(el.dataset.open); }; });
    $$('#dash [data-act]').forEach(function (b) {
      b.onclick = function () {
        var f = L_.emptyFilters(), a = b.dataset.act, t = L_.todayIso();
        if (a === 'unvisited') f.visited = 'no';
        if (a === 'visited') f.visited = 'yes';
        if (a === 'excellent' || a === 'good') f.classes = [a];
        if (a === 'week') { f.dateFrom = t; f.dateTo = L_.addDays(t, 7); }
        if (a === 'second') f.secondVisit = true;
        if (a === 'incomplete') f.text = '';
        S.filters = f; store.set('filters', f); showView('list');
        if (a === 'incomplete') {
          var ids = {}; S.props.forEach(function (p) { if (p.status === 'active' && (/need arv or rent/i.test(p.verdict || '') || /not yet/i.test(p.auditor || '') || (p.arv == null && p.rent == null))) ids[p.id] = 1; });
          $('#list').innerHTML = S.props.filter(function (p) { return ids[p.id]; }).map(cardHtml).join('');
          $$('#list .card').forEach(function (li) { li.onclick = function () { openProperty(li.dataset.id); }; });
          $('#list-count').textContent = Object.keys(ids).length + ' with incomplete research';
        }
      };
    });
  }

  /* ---------------- more / settings ---------------- */
  function renderMore() {
    $('#more').innerHTML = '<h2>More</h2>' +
      '<div class="section"><h3>Home (route start/end)</h3><p class="muted">' + (S.home ? 'Saved: ' + S.home.lat.toFixed(4) + ', ' + S.home.lng.toFixed(4) : 'Not set') + '</p>' +
      '<button class="btn" id="m-home">Use my current location as home</button></div>' +
      '<div class="section"><h3>Markers</h3><p class="muted">Change colors and labels. Shapes stay so you can tell them apart in sunlight.</p>' +
      L_.CLASSES.map(function (c) {
        return '<div style="display:flex;gap:8px;align-items:center;margin:6px 0">' + shapeSvg(c, 26) +
          '<input type="text" data-ml="' + c + '" value="' + esc(S.markers[c].label) + '" style="flex:1">' +
          '<input type="color" data-mc="' + c + '" value="' + esc(S.markers[c].color) + '" style="width:52px;min-height:44px;padding:2px">' +
          '<select data-ms="' + c + '" style="width:auto">' + ['circle', 'up', 'diag', 'line', 'down', 'x'].map(function (s) {
            return '<option' + (S.markers[c].shape === s ? ' selected' : '') + '>' + s + '</option>';
          }).join('') + '</select></div>';
      }).join('') + '<button class="btn small" id="m-mreset">Back to defaults</button></div>' +
      '<div class="section"><h3>Add a property</h3><button class="btn" id="m-add">＋ Add property</button></div>' +
      '<div class="section"><h3>Install on your phone</h3><p>In Chrome: ⋮ menu → <b>Add to Home screen</b> → Install. It then opens like a normal app.</p></div>' +
      '<div class="section"><h3>Account</h3><p class="muted">' + (S.demo ? 'Demo mode (sample data, nothing is saved to a sheet).' : 'Connected to your Google Sheet.') + '</p>' +
      '<button class="btn" id="m-refresh">Reload from the sheet</button> <button class="btn danger" id="m-out">Sign out on this phone</button></div>';
    $('#m-home').onclick = function () { locate(false).then(function (g) { if (g) { S.home = g; store.set('home', g); renderMore(); toast('Home saved'); } }); };
    $$('[data-ml],[data-mc],[data-ms]').forEach(function (inp) {
      inp.onchange = function () {
        var c = inp.dataset.ml || inp.dataset.mc || inp.dataset.ms;
        var m = Object.assign({}, S.markers[c]);
        if (inp.dataset.ml) m.label = inp.value; if (inp.dataset.mc) m.color = inp.value; if (inp.dataset.ms) m.shape = inp.value;
        S.markers[c] = m; store.set('markers', S.markers); renderLegend(); renderMore(); renderMap();
      };
    });
    $('#m-mreset').onclick = function () { S.markers = Object.assign({}, L_.DEFAULT_MARKERS); store.del('markers'); renderLegend(); renderMore(); renderMap(); };
    $('#m-add').onclick = openAdd;
    $('#m-refresh').onclick = function () { load().then(function () { toast('Reloaded'); }); };
    $('#m-out').onclick = function () { if (confirm('Sign out on this phone?')) signOut(false); };
  }

  function openAdd() {
    var counties = ['MONTGOMERY', 'BUTLER', 'WARREN', 'HAMILTON', 'CLERMONT', 'GREENE', 'MIAMI', 'PREBLE', 'CLARK', 'DARKE', 'CLINTON'];
    openPanel('Add property',
      '<label>Full address<input id="a-addr" type="text" placeholder="123 Main St, Dayton, OH 45402"></label>' +
      '<label>County<select id="a-county">' + counties.map(function (c) { return '<option>' + c + '</option>'; }).join('') + '</select></label>' +
      '<div class="row2"><label>Auction date<input id="a-date" type="date"></label><label>Opening bid ($)<input id="a-bid" type="number"></label></div>' +
      '<label>Notes<input id="a-notes" type="text"></label>' +
      '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="a-here" style="width:auto;min-height:0"> I’m standing at it: use my location for the map pin</label>' +
      '<button class="btn primary big" id="a-save">Add to the sheet</button><p class="muted">Goes into the month tab for its auction date, with your formulas copied in.</p>');
    $('#a-save').onclick = function () {
      var addr = $('#a-addr').value.trim();
      if (!/\d/.test(addr) || addr.split(',').length < 2) { toast('Type the full address with city and ZIP'); return; }
      var prop = { address: addr, county: $('#a-county').value, date: $('#a-date').value, minBid: $('#a-bid').value, notes: $('#a-notes').value };
      var go = function (g) {
        if (g) { prop.lat = g.lat; prop.lng = g.lng; }
        queue({ type: 'addProperty', id: 'new', property: prop });
        closePanel(); toast('Adding… it appears on the map after the next sync'); setTimeout(load, 4000);
      };
      if ($('#a-here').checked) locate(false).then(go); else go(null);
    };
  }
  $('#btn-add').addEventListener('click', openAdd);

  /* ---------------- views ---------------- */
  function showView(v) {
    S.view = v;
    ['map', 'list', 'route', 'dash', 'more'].forEach(function (x) { $('#view-' + x).classList.toggle('hidden', x !== v); });
    $$('.tabbar button').forEach(function (b) { b.classList.toggle('active', b.dataset.view === v); });
    closeSheet();
    if (v === 'map' && map) setTimeout(function () { map.invalidateSize(); }, 50);
    renderAll();
  }
  $$('.tabbar button').forEach(function (b) { b.onclick = function () { showView(b.dataset.view); }; });

  function renderAll() {
    var n = L_.activeFilterCount(Object.assign({}, S.filters, { text: '' }));
    $('#filter-count').textContent = n; $('#filter-count').classList.toggle('hidden', !n);
    if (S.view === 'map') renderMap();
    if (S.view === 'list') renderList();
    if (S.view === 'route') renderRouteForm();
    if (S.view === 'dash') renderDash();
    if (S.view === 'more') renderMore();
    renderSyncPill();
    if (openId && !$('#sheet').classList.contains('hidden') && document.activeElement && !document.activeElement.closest('#sheet')) {
      // keep an open sheet current after sync
      var keep = openId; openProperty(keep);
    }
  }

  /* ---------------- start ---------------- */
  function start() {
    $('#login').classList.add('hidden'); $('#main').classList.remove('hidden');
    if (!map) initMap();
    renderLegend();
    refreshOutbox().then(function () { renderAll(); flush(); return load(); });
    setInterval(function () { if (!document.hidden) load(); }, 120000);
    locate(false).then(function () { if (S.view === 'list') renderList(); });
  }

  function boot() {
    if ('serviceWorker' in navigator && !S.demo) navigator.serviceWorker.register('sw.js').catch(function () { });
    if (S.demo) {
      var sc = document.createElement('script'); sc.src = 'demo.js';
      sc.onload = function () { start(); toast('Demo mode — sample data'); };
      document.body.appendChild(sc);
      return;
    }
    if (!S.token || !S.api) showLogin(); else start();
  }
  boot();
})();
