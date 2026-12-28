import { introViewSchema, type IntroAction, type WishlistMetric } from '@web-app-demo/contracts'
import type { AuthenticatedTransport } from '@/platform/api'

export const maxPreview = typeof location !== 'undefined' && location.hostname === 'test.memoly.ru'

export function trackWishlist(event: WishlistMetric['event'], source: WishlistMetric['source'] = 'guest') {
  if (!maxPreview) return
  void fetch('/api/v1/free-wishlist/metrics', {
    method: 'POST', credentials: 'same-origin', keepalive: true, referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event, source }),
  }).catch(() => undefined)
}

export function introRequest(transport: AuthenticatedTransport, body: IntroAction, signal?: AbortSignal) {
  return transport.request('/api/v1/max/intro', introViewSchema, { method: 'POST', body, signal, timeoutMs: 20000 })
}

export function recordIntro(transport: AuthenticatedTransport, input: IntroAction) {
  if (maxPreview) void introRequest(transport, input).catch(() => undefined)
}

export function dateLabel(date: string) {
  return new Date(date).toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
}

export type IntroDestination = {
  familyId: string
  productHint?: { childId: string; url: string }
  birthdayHint?: { childId: string; date: string; age: number }
  show?: 'albums' | 'voice' | 'photo'
  childId?: string
}
