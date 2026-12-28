// Mounted only in the isolated TEST container at /app/backend/preview.ts.
import { createHmac, randomBytes } from 'node:crypto'
import { createApp } from './src/app'
import { createBackendRuntime } from './src/runtime'

const origin = 'https://test.memoly.ru'
const env = process.env
const db = new URL(env.DATABASE_URL!)
if (env.NODE_ENV !== 'test' || env.WEBAPP_ORIGIN !== origin || env.CORS_ORIGINS !== origin ||
    env.COOKIE_SECURE !== 'true' || env.MAX_ENABLED !== 'false' || env.TELEGRAM_ENABLED !== 'false' ||
    env.MAX_BOT_TOKEN || env.TELEGRAM_BOT_TOKEN || db.protocol !== 'postgresql:' ||
    db.host !== 'db:5432' || db.username !== 'memoly_test' || db.pathname !== '/memoly_test' || db.search ||
    env.PRIVATE_STORAGE_DRIVER !== 'filesystem' || env.PRIVATE_STORAGE_LOCAL_PUBLIC_URL !== origin) {
  throw Error('Expected isolated memoLy TEST environment')
}
const runtime = createBackendRuntime()
// Ephemeral fixture key, never a real bot credential. No messaging processes.
const key = randomBytes(32).toString('hex')
const app = createApp({ ...runtime, previewTools: true, env: { ...runtime.env, MAX_BOT_TOKEN: key } })
const names = ['Александр', 'Лилия', 'Савелий', 'Гость']
const gate = '__Host-preview=' + randomBytes(32).toString('hex')
const wishlistGate = '__Host-wish-preview=' + randomBytes(32).toString('hex')
const page = await Bun.file('/app/backend/profiles.html').text()

function fixture(index: number) {
  const fields = new URLSearchParams({
    auth_date: String(Math.floor(Date.now()/1000)),
    query_id: crypto.randomUUID(),
    user: JSON.stringify({ id: 700001 + index, first_name: names[index] }),
  })
  const secret = createHmac('sha256','WebAppData').update(key).digest()
  fields.set('hash', createHmac('sha256',secret).update([...fields].map(([k,v])=> k+'='+v).join('\n')).digest('hex'))
  return fields.toString()
}

Bun.serve({
  port: 3000,
  async fetch(req) {
    const path = new URL(req.url).pathname
    const denied = () => new Response('Forbidden', { status: 403 })
    if (req.headers.get('host') !== 'test.memoly.ru') return denied()
    // Only the authenticated Caddy handler sets this identity.
    if (path === '/api/v1/auth/preview') {
      if (req.headers.get('X-Preview-User') !== 'test') return denied()
      if (req.method === 'GET' && new URL(req.url).search === '?wishlist') {
        return new Response(null, { status: 303, headers: {
          Location: '/wishlist', 'Set-Cookie': wishlistGate + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400',
          'Cache-Control': 'no-store',
        } })
      }
      if (req.method === 'GET') return new Response(page, { headers: {
        'Content-Type':'text/html;charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'",
      } })
      if (req.method !== 'POST' || req.headers.get('origin') !== origin ||
          req.headers.get('content-type') !== 'application/x-www-form-urlencoded') return denied()
      const input = await req.text()
      if (!/^profile=[0-3]$/.test(input)) return denied()
      const result = await app.request(origin + '/api/v1/auth/max', {
        method:'POST', headers: { Origin:origin, 'Content-Type':'application/json', Cookie:req.headers.get('cookie') || '' },
        body: JSON.stringify({ initData:fixture(Number(input.at(-1))) }),
      })
      const cookie = result.headers.get('set-cookie')
      if (!result.ok || !cookie) return new Response('Не удалось сменить профиль. Откройте выбор заново.', {status:result.ok?502:result.status})
      const headers = new Headers({Location:'/', 'Clear-Site-Data':'"cache", "storage"'})
      headers.append('Set-Cookie',cookie)
      headers.append('Set-Cookie',gate+'; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400')
      return new Response(null,{status:303,headers})
    }
    const allowed = req.headers.get('cookie')?.split(/;\s*/).includes(gate)
    const wish = req.headers.get('cookie')?.split(/;\s*/).includes(wishlistGate)
    if (path === '/_gate') return allowed || wish ? new Response(null,{status:204}) : Response.redirect(origin+'/api/v1/auth/preview',302)
    const freeList = path === '/api/v1/free-wishlist/list' || path === '/api/v1/free-wishlist/metadata' ||
      path === '/api/v1/free-wishlist/events' || path === '/api/v1/free-wishlist/invitation' || path === '/api/v1/free-wishlist/metrics'
    if ((!allowed && !(wish && freeList && req.method === 'POST')) || path === '/api/v1/auth/max') return denied()
    if (req.headers.get('authorization')?.startsWith('Basic ')) req.headers.delete('authorization')
    return app.fetch(req)
  },
})
