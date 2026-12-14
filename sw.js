const CACHE='concrete-heating-shell-v6-2'
const shell=['./','./index.html','./help.html','./manifest.webmanifest','./icon.svg','./ui.css','./planner.js','./app.js']
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE)
  await cache.addAll(shell.map(path=>new Request(path,{cache:'reload'})))
  await self.skipWaiting()
})()))
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const keys=await caches.keys()
  await Promise.all(keys.filter(k=>k.startsWith('concrete-heating-shell-')&&k!==CACHE).map(k=>caches.delete(k)))
  await self.clients.claim()
})()))
self.addEventListener('fetch',event=>{
  const request=event.request, url=new URL(request.url)
  if(request.method!=='GET'||url.origin!==self.location.origin||!url.href.startsWith(self.registration.scope))return
  const path=url.pathname.slice(new URL(self.registration.scope).pathname.length)
  if(!shell.includes('./'+path))return
  event.respondWith((async()=>{
    try{return await fetch(request,{cache:'no-cache'})}
    catch{return (await caches.match(request,{ignoreSearch:true}))||Response.error()}
  })())
})
