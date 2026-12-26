/* Academic Daily Digest — minimal network-first Service Worker for PWA installability. */
"use strict";

var CACHE_NAME = "digest-shell-v9";
var SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css?v=20261226-6",
  "./vendor/opencc-js/t2cn.js?v=1.4.2",
  "./app.js?v=20261226-8",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(SHELL_ASSETS.map(function (path) {
        return new Request(new URL(path, self.registration.scope), { cache: "reload" });
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return /^digest-shell-v[12345678]$/.test(k) ? caches.delete(k) : null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (!url.href.startsWith(self.registration.scope)) return;
  var path = url.pathname.slice(new URL(self.registration.scope).pathname.length);
  if (/^(user|notes|works)\//.test(path)) return;
  // Ignore timestamps in cache keys so offline fallback always uses the latest copy.
  url.searchParams.delete("t");
  var key = url.href;

  // Network-first so daily journal data and app updates stay fresh;
  // fall back to cache when offline.
  event.respondWith(
    fetch(req, { cache: "no-cache" }).then(function (res) {
      if (res && res.ok && res.type === "basic") {
        var copy = res.clone();
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(key, copy).catch(function () {});
        });
      }
      return res;
    }).catch(function () {
      return caches.open(CACHE_NAME).then(function (cache) {
        return cache.match(key);
      }).then(function (cached) {
        if (cached) return cached;
        if (req.mode === "navigate") return caches.open(CACHE_NAME).then(function (cache) {
          return cache.match("./index.html");
        });
        return Response.error();
      });
    })
  );
});
