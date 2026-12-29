// Opens from the saved copy at once, then quietly fetches newer files for next time.
const CACHE='noxa-v19';
const FILES=['./','index.html','app.html','css/landing.css','css/app.css','css/theme.css','js/config.js','js/look.js','js/crypto.js','js/push.js','js/media.js','js/calls.js','js/vendor/qrcode.js','js/extras.js','js/app.js','js/more.js','js/world.js','js/ui.js','js/chatplus.js','js/safety.js','js/group4.js','js/fun.js','privacy.html','rules.html','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(e.request.method!=='GET'||url.origin!==location.origin) return;
  e.respondWith(caches.open(CACHE).then(async cache=>{
    const saved=await cache.match(e.request,{ignoreSearch:true});
    const fresh=fetch(e.request,{cache:'no-cache'}).then(r=>{ if(r.ok) cache.put(e.request,r.clone()); return r; });
    if(saved){ e.waitUntil(fresh.catch(()=>{})); return saved; }
    return fresh;
  }));
});

self.addEventListener('push',e=>{
  const d=e.data?e.data.json():{};
  e.waitUntil(self.registration.showNotification('NOXA',{body:d.body||'New activity',tag:d.tag,renotify:!!d.tag,icon:'icons/icon-192.png',vibrate:d.tag==='call'?[500,300,500,300,500]:[200]}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(clients.matchAll({type:'window'}).then(list=>{ const open=list.find(c=>c.url.includes('app.html')); return open?open.focus():clients.openWindow('app.html'); }));
});
