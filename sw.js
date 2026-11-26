/* عيادة د. سليمان الميس — Service Worker
   يخلّي البرنامج يتثبّت كتطبيق ويفتح حتى بلا إنترنت.

   • صفحة البرنامج: «الشبكة أولاً» — كل ملف جديد يُرفع يوصل فوراً، وبلا إنترنت (أو إذا تأخرت الشبكة) تُفتح آخر نسخة محفوظة.
   • مكتبة Firebase وخط Cairo: تُحفظ على الجهاز أول مرة وتُقرأ منه بعدها.
   • كل اتصالات Firebase نفسها (الدخول والمزامنة) تمرّ للشبكة كما هي، بلا أي تدخّل.
   • لا يمسّ إلا مخازنه (almais-clinic-…)، ولا يتدخّل بأي برنامج آخر على نفس الموقع. */
'use strict';
const PREFIX = 'almais-clinic-';
const SHELL = PREFIX + 'shell-v1';          /* صفحة البرنامج والأيقونات */
const CDN = PREFIX + 'cdn-v1';              /* مكتبة Firebase والخط */
const BASE = new URL(self.registration.scope).pathname;
const ASSETS = ['manifest.json', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
const ANY = { ignoreVary: true };

const pageKey = url => url.origin + url.pathname;
const isHome = p => p === BASE || p === BASE + 'index.html';
/* صفحة من صفحات هذا البرنامج = ملف في مجلّده مباشرة. ما في مجلّد فرعي هو برنامج آخر ولا يُمسّ. */
const isOurPage = p => {
  if (p.indexOf(BASE) !== 0) return false;
  const rel = p.slice(BASE.length);
  return rel === '' || (rel.indexOf('/') < 0 && /\.html?$/i.test(rel));
};
/* الردّ «المعتم» (opaque) من موقع آخر بلا CORS حالته 0 وليس ok — لكنه صالح ويُحفظ */
const storable = res => !!res && (res.ok || res.type === 'opaque');
const plain = res => (res && res.redirected) ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res;
const quiet = p => p.then(() => {}, () => {});

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL)
      .then(cache => Promise.all(['./'].concat(ASSETS).map(u => cache.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.indexOf(PREFIX) === 0 && k !== SHELL && k !== CDN).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then(list => caches.open(SHELL).then(cache => Promise.all(list.map(c => {
        const u = new URL(c.url);                      /* الصفحة المفتوحة الآن تُحفظ باسمها كما هو */
        return isOurPage(u.pathname) ? cache.add(new Request(pageKey(u), { cache: 'reload' })).catch(() => {}) : null;
      }))))
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') { if (isOurPage(url.pathname)) event.respondWith(page(event, url)); return; }
    if (url.pathname.indexOf(BASE) === 0 && ASSETS.indexOf(url.pathname.slice(BASE.length)) >= 0) event.respondWith(fresh(event, req, SHELL));
    return;
  }
  if (url.hostname === 'www.gstatic.com' && url.pathname.indexOf('/firebasejs/') === 0) event.respondWith(kept(req));
  else if (url.hostname === 'fonts.gstatic.com') event.respondWith(kept(req));
  else if (url.hostname === 'fonts.googleapis.com') event.respondWith(fresh(event, req, CDN));
  /* كل ما عدا ذلك (Firebase، واتساب…) لا نلمسه */
});

/* صفحة البرنامج: الشبكة أولاً، والمحفوظ عند انقطاعها أو إذا تأخرت أكثر من 4 ثوانٍ */
function page(event, url) {
  const key = pageKey(url);
  return caches.open(SHELL).then(cache => {
    const saved = () => cache.match(key, ANY).then(r => r || (isHome(url.pathname)
      ? cache.match(url.origin + BASE, ANY).then(x => x || cache.match(url.origin + BASE + 'index.html', ANY)) : undefined));
    const net = fetch(key, { cache: 'no-cache', credentials: 'same-origin' }).then(res => {
      if (res.ok) cache.put(key, res.clone()).catch(() => {});
      return res;
    });
    event.waitUntil(quiet(net));                       /* الحفظ يكتمل حتى لو أُجيبت الصفحة من المخزن */
    return new Promise(resolve => {
      let done = false;
      const give = r => { if (done || !r) return false; done = true; clearTimeout(timer); resolve(plain(r)); return true; };
      const timer = setTimeout(() => saved().then(give), 4000);
      net.then(
        res => { if (res.ok) give(res); else saved().then(r => give(r || res)); },
        () => saved().then(r => { if (!give(r) && !done) { done = true; clearTimeout(timer); resolve(Response.error()); } })
      );
    });
  });
}

/* من موقع آخر: نطلبه بـ CORS أولاً (ردّ عادي خفيف على المخزن)، وإن لم يُسمح فكما طلبته الصفحة */
function grab(req) {
  if (new URL(req.url).origin === self.location.origin) return fetch(req);
  return fetch(req.url, { mode: 'cors', credentials: 'omit' }).catch(() => fetch(req));
}

/* ملفات لا تتغيّر (مكتبة بإصدار محدَّد، ملفات الخط): من المخزن إن وُجدت */
function kept(req) {
  return caches.open(CDN).then(cache => cache.match(req.url, ANY).then(hit => hit || grab(req).then(res => {
    if (storable(res)) cache.put(req.url, res.clone()).catch(() => {});
    return res;
  })));
}

/* ملفات قد تتغيّر (الأيقونات، تعريف الخط): المحفوظ فوراً، والتحديث بالخلفية */
function fresh(event, req, name) {
  return caches.open(name).then(cache => cache.match(req.url, ANY).then(hit => {
    const net = grab(req).then(res => {
      if (storable(res)) {
        cache.put(req.url, res.clone()).catch(() => {});
        if (name === CDN && res.type !== 'opaque') event.waitUntil(quiet(fontFiles(res.clone(), cache)));
      }
      return res;
    });
    if (hit) { event.waitUntil(quiet(net)); return hit; }
    return net;
  }));
}

/* ملفات الخط المذكورة في تعريفه تُحفظ سلفاً، فيظهر Cairo حتى بلا إنترنت */
function fontFiles(cssRes, cache) {
  return cssRes.text().then(css => {
    const urls = Array.from(new Set(css.match(/https:\/\/fonts\.gstatic\.com\/[^)'"\s]+/g) || [])).slice(0, 16);
    return Promise.all(urls.map(u => cache.match(u, ANY).then(hit => hit || fetch(u, { mode: 'cors', credentials: 'omit' }).then(res => (res.ok ? cache.put(u, res) : null)))));
  });
}
