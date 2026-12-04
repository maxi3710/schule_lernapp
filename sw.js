/* =========================================================
   Service Worker
   ---------------------------------------------------------
   Läuft im Hintergrund zwischen App und Internet. Zwei Aufgaben:

   1. Offline: Die App-Dateien und die Bibliotheken werden im
      Browser gespeichert. Nach dem ersten Laden startet die App
      auch ohne Internet (z. B. in der Schule ohne WLAN).
      - App-Dateien: zuerst aus dem Internet (immer die neueste
        Version), ohne Internet oder nach 3 Sekunden aus dem Speicher.
      - Bibliotheken von cdn.jsdelivr.net: einmal laden, danach
        immer aus dem Speicher (die Version steht fest in der Adresse).
      - Das Whisper-Modell speichert transformers.js selbst.

   2. Tempo: Er setzt zwei Kopfzeilen (COOP/COEP). Erst damit darf
      die Spracherkennung mehrere Rechenkerne gleichzeitig nutzen
      ("Cross-Origin-Isolation"). GitHub Pages kann diese Kopfzeilen
      nicht selbst setzen, deshalb macht das der Service Worker.

   Neue Dateien der App unten in APP_FILES eintragen.
   ========================================================= */

const CACHE = 'schulapp-v1';
const NETWORK_TIMEOUT = 3000;   // so lange auf das Internet warten, dann den Speicher nehmen

const APP_FILES = [
  './',
  'index.html',
  'css/style.css',
  'js/calendar.js',
  'js/gemeinsam.js',
  'js/mitschrift.js',
  'js/ordner.js',
  'js/verknuepfung.js',
  'js/handschrift.js',
  'js/diktat.js',
  'js/app.js',
  'js/whisper-worker.js',
  'js/aufnahme-worklet.js',
  'js/lib/opentype.min.js',
  'fonts/Caveat.ttf',
  'fonts/Caveat-Bold.ttf',
];

// Installieren: alle App-Dateien gleich speichern (auch die, die erst später gebraucht werden)
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(APP_FILES.map((file) => cache.add(file).catch((error) => console.warn('Nicht gespeichert:', file, error))));
    await self.skipWaiting();   // neue Version sofort benutzen
  })());
});

// Aktivieren: Speicher alter Versionen löschen und die offene App sofort übernehmen
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('schulapp-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) event.respondWith(networkFirst(request));
  else if (url.hostname === 'cdn.jsdelivr.net') event.respondWith(cacheFirst(request));
  // Alles andere (z. B. das Modell von Hugging Face) lädt der Browser ganz normal
});

// App-Dateien: zuerst Internet, sonst Speicher
async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  const fromNetwork = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());   // Speicher gleich aktualisieren
    return response;
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT));
  let response = await Promise.race([fromNetwork.catch(() => null), timeout]);
  if (!response) response = await fromCache(cache, request);
  if (!response) response = await fromNetwork;   // nichts gespeichert → doch auf das Internet warten
  return withIsolation(response);
}

async function fromCache(cache, request) {
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached || request.mode !== 'navigate') return cached;
  return (await cache.match('index.html')) || cache.match('./');   // Startseite
}

// Bibliotheken: einmal laden, danach aus dem Speicher
async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

// Die zwei Kopfzeilen für mehrere Rechenkerne dazuschreiben
function withIsolation(response) {
  if (!response || response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
