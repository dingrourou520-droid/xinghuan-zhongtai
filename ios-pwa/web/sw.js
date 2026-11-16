/* 星环 · 苹果网页版 Service Worker：收推送 → 通知栏；静态资源缓存，弱网也能打开 */
const CACHE = 'xinghuan-v1';
const SHELL = ['./', 'index.html', 'ring3d.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png',
  'lib/three.min.js', 'lib/EffectComposer.js', 'lib/RenderPass.js', 'lib/ShaderPass.js', 'lib/CopyShader.js', 'lib/LuminosityHighPassShader.js', 'lib/UnrealBloomPass.js',
  'fonts/jbmono-400.woff2', 'fonts/jbmono-600.woff2', 'fonts/michroma.woff2'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

/* 页面先走网络（拿最新版），断网再用缓存；接口一律不缓存 */
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/gw/')) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});

/* 网关推来的提醒：{title, body, tag, taskId} */
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (err) { m = {title: '星环', body: e.data ? e.data.text() : ''}; }
  e.waitUntil(self.registration.showNotification(m.title || '星环', {
    body: m.body || '', tag: m.tag || undefined, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: {taskId: m.taskId || ''}
  }));
});

/* 点通知：已打开就切过去并跳到任务，没打开就新开 */
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const id = (e.notification.data || {}).taskId || '';
  e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(list => {
    const w = list[0];
    if (w) { w.postMessage({task: id}); return w.focus(); }
    return self.clients.openWindow('./' + (id ? '?task=' + encodeURIComponent(id) : ''));
  }));
});
