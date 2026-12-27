// Gets fresh files when online; uses the saved copy when offline.
const CACHE='noxa-v12';
const FILES=['./','index.html','app.html','css/landing.css','css/app.css','js/config.js','js/landing.js','js/crypto.js','js/push.js','js/media.js','js/calls.js','js/vendor/qrcode.js','js/extras.js','js/app.js','js/more.js','js/world.js','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES))));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(e.request.method!=='GET'||url.origin!==location.origin) return;
  e.respondWith(fetch(e.request).then(r=>{ if(r.ok){ const copy=r.clone(); caches.open(CACHE).then(c=>c.put(e.request,copy)); } return r; }).catch(()=>caches.match(e.request,{ignoreSearch:true})));
});

self.addEventListener('push',e=>{
  const d=e.data?e.data.json():{};
  e.waitUntil(self.registration.showNotification('NOXA',{body:d.body||'New activity',tag:d.tag,renotify:!!d.tag,icon:'icons/icon-192.png',vibrate:d.tag==='call'?[500,300,500,300,500]:[200]}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(clients.matchAll({type:'window'}).then(list=>{ const open=list.find(c=>c.url.includes('app.html')); return open?open.focus():clients.openWindow('app.html'); }));
});
