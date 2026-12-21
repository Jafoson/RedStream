const shell = 'redstream-offline-shell-v1'
const media = 'redstream-offline-media-v1'
const offlinePage = '/offline.html'

self.addEventListener('install', event => {
  event.waitUntil(caches.open(shell).then(cache => cache.addAll([offlinePage, '/offline.js'])).then(() => self.skipWaiting()))
})
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

async function play(request, url) {
  const cached = await (await caches.open(media)).match(url.href)
  if (!cached) return new Response('Download fehlt', { status: 404 })
  const range = request.headers.get('Range')
  if (!range) return cached
  const blob = await cached.blob()
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  let start = 0
  let end = blob.size - 1
  if (match && match[1]) {
    start = Number(match[1])
    if (match[2]) end = Math.min(end, Number(match[2]))
  } else if (match && match[2]) {
    start = Math.max(0, blob.size - Number(match[2]))
  }
  if (!match || (!match[1] && !match[2]) || start > end || start >= blob.size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } })
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': cached.headers.get('Content-Type') || 'video/mp4',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + blob.size,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  })
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return
  if (url.pathname.startsWith('/offline-media/')) {
    event.respondWith(play(event.request, url))
  } else if (url.pathname === offlinePage || url.pathname === '/offline.js') {
    event.respondWith(fetch(event.request).catch(() => caches.match(url.pathname)))
  } else if (event.request.mode === 'navigate' && !url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(event.request).catch(() => caches.match(offlinePage)))
  }
})
