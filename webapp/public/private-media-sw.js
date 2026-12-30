const PRIVATE_MEDIA_PATH = /^\/api\/v1\/families\/[0-9a-f-]+\/media\/(?:[0-9a-f-]+|max-videos\/[0-9a-f-]+|avatars\/[0-9a-f-]+\/[0-9a-f-]+)\/(?:content|poster)$/i
const PRIVATE_IMAGE_PATH = /^\/api\/v1\/families\/[0-9a-f-]+\/media\/(?:[0-9a-f-]+\/content\?variant=(?:display|preview)|avatars\/[0-9a-f-]+\/[0-9a-f-]+\/content|max-videos\/[0-9a-f-]+\/poster)$/i
const clientCredentials = new Map()

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'private-media-token' || !event.source?.id) return
  const clientId = event.source.id
  const token = typeof event.data.token === 'string' ? event.data.token : null
  const userId = typeof event.data.userId === 'string' ? event.data.userId : null
  if (token && userId) clientCredentials.set(clientId, { token, userId })
  else clientCredentials.delete(clientId)
  event.ports[0]?.postMessage({ ready: true })
})
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  if (event.request.method === 'GET' && event.request.mode === 'navigate' &&
      (url.pathname === '/' || url.pathname === '/index.html')) {
    // Only network failures get this page. Never cache the app, drafts or session state.
    event.respondWith(fetch(event.request).catch(offlinePage))
    return
  }
  if (!PRIVATE_MEDIA_PATH.test(url.pathname)) return
  if (event.request.method !== 'GET' && event.request.method !== 'HEAD') return
  event.respondWith(fetchPrivateMedia(event.request, event.clientId))
})

function offlinePage() {
  return new Response(`<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Нет соединения · memoLy</title>
<style>
  body { margin: 0; background: #19171e; color: #fff4ea; font: 1.125rem/1.5 system-ui, sans-serif }
  main { max-width: 24rem; margin: 12vh auto 0; padding: 1.5rem; overflow-wrap: anywhere }
  h1 { font-size: 1.6em; line-height: 1.2 }
  a { display: inline-block; padding-block: .75rem; color: #ffad79; font-weight: 600 }
</style>
<main><strong>memoLy</strong><h1>Нет соединения</h1>
<p>После закрытия приложения несохранённый черновик не восстановится.</p>
<p>Если вы уже нажали «Опубликовать», проверьте ленту, когда появится связь.</p>
<a href="">Попробовать снова</a></main></html>`, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer',
    },
  })
}

async function fetchPrivateMedia(request, clientId) {
  const headers = new Headers(request.headers)
  const credentials = clientCredentials.get(clientId)
  if (!headers.has('Authorization') && !credentials?.token) {
    return new Response(null, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  }
  if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${credentials.token}`)
  const imageRequest = request.method === 'GET'
    && !headers.has('Range')
    && headers.get('X-Private-Media-Purpose') === 'image'
    && PRIVATE_IMAGE_PATH.test(`${new URL(request.url).pathname}${new URL(request.url).search}`)
  return fetch(request.url, {
    method: request.method,
    headers,
    credentials: 'include',
    cache: imageRequest ? 'no-cache' : 'no-store',
  })
}
