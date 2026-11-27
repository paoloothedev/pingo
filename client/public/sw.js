const cacheName = 'pingo-offline-v1'
const offlinePage = '/offline.html'

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([offlinePage, '/brand/pingo-192.png'])).then(() => self.skipWaiting()))
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('pingo-offline-') && key !== cacheName)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname === '/brand/pingo-192.png') {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request, { cacheName })) || Response.error()))
    return
  }
  if (request.mode !== 'navigate' || (url.pathname !== '/' && !url.pathname.startsWith('/p/'))) return

  // Only the public offline screen and its logo are stored. Workspace responses go straight to the server.
  event.respondWith(fetch(request).catch(async () => (await caches.match(offlinePage, { cacheName })) || Response.error()))
})

function notificationPath(value) {
  return typeof value === 'string' && /^\/p\/[A-Za-z0-9_%.-]+\/(?:tasks|campaigns)$/.test(value) ? value : '/'
}

self.addEventListener('push', event => {
  let payload = {}
  try { payload = event.data?.json() || {} } catch {}
  const campaign = payload.kind === 'campaign'
  event.waitUntil(self.registration.showNotification(campaign ? 'Pingo campaign ready' : 'Pingo task reminder', {
    body: campaign ? 'Your campaign preparation is ready to review.' : 'You have a task due. Open Pingo to view it.',
    icon: '/brand/pingo-192.png',
    tag: typeof payload.tag === 'string' ? payload.tag.slice(0, 200) : 'pingo-task',
    data: { url: notificationPath(payload.url) },
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = new URL(notificationPath(event.notification.data?.url), self.location.origin).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const current = windows.find(client => client.url === url)
    if (current) await current.focus()
    else await self.clients.openWindow(url)
  })())
})
