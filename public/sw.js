const CACHE='estou-bem-v2';
const ASSETS=['./','index.html','styles.css','app.js','config.js','manifest.webmanifest','icon.svg','privacidade.html','termos.html'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;
  e.respondWith(fetch(e.request).then(r=>{const copy=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copy));return r}).catch(()=>caches.match(e.request)));
});
self.addEventListener('push',e=>{
  let data={};
  try{data=e.data?e.data.json():{}}catch{data={body:e.data?e.data.text():''}}
  const title=data.title||'Estou bem';
  const options={
    body:data.body||'Tens um aviso do «Estou bem».',
    icon:'icon.svg',
    badge:'icon.svg',
    tag:data.tag||'estou-bem',
    renotify:true,
    data:{url:data.url||'/'}
  };
  e.waitUntil(self.registration.showNotification(title,options));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const target=new URL(e.notification.data?.url||'/',location.origin).href;
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
    for(const client of list){
      if(new URL(client.url).origin===location.origin&&'focus' in client)return client.focus();
    }
    return clients.openWindow(target);
  }));
});
