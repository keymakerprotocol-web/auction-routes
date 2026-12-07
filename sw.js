/* Offline support: app shell + recently viewed map tiles. Data and notes are stored by the app itself. */
var SHELL = 'ar-shell-v1';
var TILES = 'ar-tiles-v1';
var SHELL_FILES = ['./', 'index.html', 'app.css', 'app.js', 'logic.js', 'manifest.webmanifest', 'icons/icon-192.png',
  'icons/icon-512.png', 'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(SHELL_FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== SHELL && k !== TILES; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function trimTiles() {
  return caches.open(TILES).then(function (c) {
    return c.keys().then(function (keys) {
      if (keys.length <= 3000) return;
      return Promise.all(keys.slice(0, keys.length - 3000).map(function (k) { return c.delete(k); }));
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;                       // API calls (POST) always go to the network
  var url = new URL(req.url);
  if (/tile\.openstreetmap\.org$/.test(url.hostname)) {
    // tiles: cache first, keep the ones you've looked at for offline use
    e.respondWith(caches.open(TILES).then(function (c) {
      return c.match(req).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) { if (res.ok || res.type === 'opaque') { c.put(req, res.clone()); trimTiles(); } return res; });
      });
    }));
    return;
  }
  if (url.hostname.indexOf('script.google') >= 0 || url.hostname.indexOf('drive.google') >= 0) return;
  // app files: network first so updates arrive, cache when offline
  e.respondWith(fetch(req).then(function (res) {
    if (res.ok && (url.origin === location.origin)) {
      var copy = res.clone(); caches.open(SHELL).then(function (c) { c.put(req, copy); });
    }
    return res;
  }).catch(function () {
    return caches.match(req, { ignoreSearch: true }).then(function (hit) { return hit || caches.match('index.html'); });
  }));
});
