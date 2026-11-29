// Service worker: keeps the app available offline without serving stale code when the
// network works. Only same-origin GET requests are handled. Supabase (login, requests,
// phone numbers) and Open-Meteo are cross-origin: never touched, never cached.
const CACHE = 'bd-shell-v2';
const SHELL = ['./index.html', './app.css', './app.js', './alarms.js', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];
const NETWORK_WAIT_MS = 4000;

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE)
            .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
            .then(() => self.clients.claim())
    );
});

function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('slow network')), ms);
        promise.then(
            (value) => { clearTimeout(timer); resolve(value); },
            (error) => { clearTimeout(timer); reject(error); }
        );
    });
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;

    const isPage = request.mode === 'navigate';
    const key = isPage ? new Request('./index.html') : request;

    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        try {
            // Always revalidate with the server, so a new deploy shows up on the next open.
            const fresh = await withTimeout(fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' }), NETWORK_WAIT_MS);
            if (fresh.ok) {
                cache.put(key, fresh.clone());
                return fresh;
            }
            const stale = await cache.match(key);
            return stale || fresh;
        } catch (error) {
            const cached = await cache.match(key);
            if (cached) return cached;
            return new Response('مفيش نت دلوقتي، والصفحة دي مش متخزنة. اتصل بالنت وافتح التطبيق مرة.', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
        }
    })());
});
