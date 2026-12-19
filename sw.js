// Service worker for the phone version of Clothing Studio.
//  * makes the app work offline after the first visit (caches the app files)
//  * answers image addresses like api/projects/.../render from the app's on-phone storage
//    by asking the open app page (where the editing engine runs)
//  * adds the headers that let the AI model use several processor cores
// The computer version never registers this file.
const SHELL = 'cs-shell-v1'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

function isolate(res) {
  if (!res || res.type === 'opaque' || res.status === 0) return res
  const h = new Headers(res.headers)
  h.set('Cross-Origin-Opener-Policy', 'same-origin')
  h.set('Cross-Origin-Embedder-Policy', 'require-corp')
  h.set('Cross-Origin-Resource-Policy', 'same-origin')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h })
}

async function appClient(event) {
  const own = event.clientId && (await self.clients.get(event.clientId))
  if (own && own.type === 'window') return own
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return all.find((c) => c.visibilityState === 'visible') || all[0]
}

async function askApp(event) {
  const client = await appClient(event)
  if (!client) return new Response('Open Clothing Studio first.', { status: 503 })
  const req = event.request
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : await req.arrayBuffer()
  const reply = await new Promise((resolve) => {
    const ch = new MessageChannel()
    const timer = setTimeout(() => resolve({ status: 504, body: 'The app did not answer.' }), 120000)
    ch.port1.onmessage = (m) => {
      clearTimeout(timer)
      resolve(m.data)
    }
    client.postMessage({ type: 'cs-api', method: req.method, url: req.url, body }, [ch.port2])
  })
  return new Response(reply.body, { status: reply.status || 200, headers: reply.headers || {} })
}

async function shell(event) {
  const req = event.request
  const cache = await caches.open(SHELL)
  const isPage = req.mode === 'navigate'
  // hashed build files never change -> cache first; the page itself -> network first (updates)
  if (!isPage && /\/(assets|ort)\//.test(new URL(req.url).pathname)) {
    const hit = await cache.match(req)
    if (hit) return isolate(hit)
  }
  try {
    // the page: always ask the website whether it changed, never an old copy from the browser
    const res = await (isPage ? fetch(new Request(req, { cache: 'no-cache' })) : fetch(req))
    if (res.ok && req.method === 'GET' && !new URL(req.url).searchParams.has('v')) cache.put(req, res.clone())
    return isolate(res)
  } catch (e) {
    const hit = (await cache.match(req, { ignoreSearch: isPage })) || (isPage && (await cache.match(new URL('./', self.registration.scope).href)))
    if (hit) return isolate(hit)
    throw e
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  // big model files are downloaded and stored by the app itself
  if (url.pathname.includes('/models/')) return
  if (url.pathname.includes('/api/')) {
    event.respondWith(askApp(event))
    return
  }
  event.respondWith(shell(event))
})
