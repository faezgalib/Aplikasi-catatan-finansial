// Service worker: simpan file aplikasi agar bisa dibuka tanpa internet.
const CACHE = 'catfin-v2.2';
const ASSETS = [
  './', 'index.html', 'css/style.css', 'fonts/schibsted-grotesk.woff2', 'manifest.webmanifest',
  'js/app.js', 'js/parser.js', 'js/store.js', 'js/defaults.js', 'js/export.js', 'js/ai.js', 'js/lock.js', 'js/version.js', 'js/i18n.js', 'js/donut.js',
  'vendor/xlsx.mini.min.js', 'vendor/anthropic-sdk.mjs',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];
// Batas tunggu jaringan sebelum memakai salinan di perangkat (internet lambat / WiFi tanpa internet).
const NETWORK_TIMEOUT_MS = 3000;
// Setelah jaringan terdeteksi lambat/putus, file berikutnya langsung diambil dari perangkat selama 30 detik.
let slowUntil = 0;

self.addEventListener('install', (e) => {
  // cache: 'reload' = ambil langsung dari server, lewati cache HTTP browser (GitHub Pages menyimpan 10 menit).
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function fromCache(request) {
  const cache = await caches.open(CACHE);
  const opts = { ignoreSearch: true, ignoreVary: true };
  let res = await cache.match(request, opts);
  // Halaman aplikasi: pakai index yang tersimpan apa pun alamat persisnya (mis. dari "Bagikan" di Notes).
  if (!res && request.mode === 'navigate') res = (await cache.match('./', opts)) || (await cache.match('index.html', opts));
  return res;
}

// Jaringan dulu supaya versi baru cepat terpakai, tapi tidak menunggu lebih dari 3 detik:
// bila jaringan lambat atau tidak ada, langsung pakai salinan di perangkat.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Permintaan dari "Check for update" (cache: no-store / reload) selalu menunggu server sampai selesai.
  const mustWait = e.request.cache === 'no-store' || e.request.cache === 'reload';

  const network = fetch(url.href, { cache: e.request.cache === 'no-store' ? 'no-store' : 'no-cache', credentials: 'same-origin' })
    .then(async (res) => {
      if (res.ok && e.request.cache !== 'no-store') {
        const cache = await caches.open(CACHE);
        await cache.put(url.search ? url.pathname : e.request, res.clone());
      }
      return res;
    });
  // Tetap perbarui salinan di latar belakang walaupun salinan lama sudah dipakai.
  e.waitUntil(network.catch(() => {}));

  if (mustWait) { e.respondWith(network); return; }

  e.respondWith((async () => {
    if (Date.now() < slowUntil) {
      const cached = await fromCache(e.request);
      if (cached) return cached;
    }
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS));
    try {
      return await Promise.race([network, timeout]);
    } catch {
      slowUntil = Date.now() + 30000;
      const cached = await fromCache(e.request);
      if (cached) return cached;
      return network; // belum ada salinan (pertama kali dibuka): tunggu jaringan
    }
  })());
});
