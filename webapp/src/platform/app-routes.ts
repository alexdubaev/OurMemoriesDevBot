const productionOrigin = 'https://app.memoly.ru'
const testOrigin = 'https://test.memoly.ru'
const origin = typeof location === 'undefined' ? '' : location.origin

export const isTestApp = origin === testOrigin
export const isMemoLyApp = isTestApp || origin === productionOrigin
const testFamilyPath = '/api/v1/auth/preview'
const testWishlistPath = testFamilyPath + '?wishlist'
export const familyPath = isTestApp ? testFamilyPath : '/'
export const wishlistPath = isTestApp ? testWishlistPath : '/wishlist'

const productionEvent = productionOrigin + '/wishlist#event='
const testEvent = testOrigin + testWishlistPath + '#event='

// A non-deployed editor (local visual tests) never issues production capabilities.
export const eventPrefix = origin === productionOrigin ? productionEvent : testEvent

export function isEventUrl(value: string) {
  const valid = (prefix: string) => value.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(value.slice(prefix.length))
  return isMemoLyApp ? valid(eventPrefix) : valid(productionEvent) || valid(testEvent)
}
