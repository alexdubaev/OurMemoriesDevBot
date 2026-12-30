import { createContext, useContext, useEffect, useState } from 'react'

export const DraftScope = createContext<string | null>(null)
const markerPrefix = 'memoly:unsaved:'
const day = 86_400_000

// Scope is account, family and membership epoch. Never store their IDs, names,
// file references, text, or any material that could be submitted on restart.
async function scopedPrefix(scope: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope))
  return markerPrefix + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') + ':'
}

/** A live editor holds its own lock. A second tab must not consume its marker. */
function markDraft(scope: string) {
  let cancelled = false
  let release: (() => void) | undefined
  void scopedPrefix(scope).then(prefix => {
    if (cancelled) return
    const key = prefix + crypto.randomUUID()
    return navigator.locks.request(key, async () => {
      if (cancelled) return
      // Keep the 24-hour window relative to recent use, even after a suspended tab wakes.
      const renew = () => {
        if (cancelled) return
        try { localStorage.setItem(key, String(Date.now() + day)) } catch { /* Optional storage. */ }
      }
      renew()
      const timer = window.setInterval(renew, 60 * 60 * 1000)
      document.addEventListener('visibilitychange', renew)
      try {
        await new Promise<void>(resolve => { release = resolve })
      } finally {
        window.clearInterval(timer)
        document.removeEventListener('visibilitychange', renew)
        localStorage.removeItem(key)
      }
    })
  }).catch(() => { /* Storage and Web Locks are optional in embedded browsers. */ })
  return () => { cancelled = true; release?.() }
}

export function useUnsavedChanges(dirty: boolean) {
  const scope = useContext(DraftScope)
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    const clear = scope && navigator.locks ? markDraft(scope) : undefined
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      clear?.()
    }
  }, [dirty, scope])
}

export function useInterruptedDraft(active: boolean) {
  const scope = useContext(DraftScope)
  const [interrupted, setInterrupted] = useState<string | null>(null)
  useEffect(() => {
    if (!active || !scope || !navigator.locks) return
    let cancelled = false
    void scopedPrefix(scope).then(async prefix => {
      for (const key of Object.keys(localStorage)) {
        if (cancelled || !key.startsWith(markerPrefix)) continue
        if (!key.startsWith(prefix) && Number(localStorage.getItem(key)) > Date.now()) continue
        await navigator.locks.request(key, { ifAvailable: true }, lock => {
          if (!lock || cancelled) return
          const expires = Number(localStorage.getItem(key))
          localStorage.removeItem(key)
          // Expiry only limits cleanup of other scopes. The OS may have killed a
          // long-frozen editor without giving it any chance to renew this marker.
          if (key.startsWith(prefix) && Number.isFinite(expires) && expires > 0) setInterrupted(scope)
        })
      }
    }).catch(() => { /* A missing marker must never prevent access to the feed. */ })
    return () => { cancelled = true }
  }, [active, scope])
  return { visible: active && scope !== null && interrupted === scope, dismiss: () => setInterrupted(null) }
}
