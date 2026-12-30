import { useEffect, useEffectEvent } from 'react'
import type { PhotoBook } from '@web-app-demo/contracts'
import { ApiRequestError } from '@/platform/api'
import { useLibrary } from './scope'

// A loaded Blob has no server-side lifetime. Revalidate the exact shared edition,
// even on a stationary page, and unmount the entire private view on denial.
export function useBookAccess(book: PhotoBook, edition: string | undefined, revoke: () => void) {
  const { api } = useLibrary()
  const { id, role } = book
  const copy = role === 'reader' ? book.editionId : edition
  const stale = role === 'author' && book.job?.state === 'stale'
  const denied = useEffectEvent(revoke)
  useEffect(() => {
    if (stale) return
    let active: AbortController | undefined
    async function check() {
      if (document.hidden) return
      active?.abort()
      const request = new AbortController()
      active = request
      try {
        const next = await api.open(id, copy, request.signal)
        if (request.signal.aborted) return
        if (next.id !== id || next.role !== role || (next.role === 'reader' ?
          next.editionId !== copy : next.job?.state === 'stale' || next.job?.error === 'unavailable')) denied()
      } catch (reason) {
        if (request.signal.aborted) return
        // A temporary connection failure must not discard an author's unsaved changes.
        if (role === 'reader' || (reason instanceof ApiRequestError && [401, 403, 404, 409].includes(reason.status))) denied()
      } finally { if (active === request) active = undefined }
    }
    const timer = window.setInterval(() => { if (!active) void check() }, 10_000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', check)
    return () => {
      window.clearInterval(timer)
      active?.abort()
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', check)
    }
  }, [api, id, copy, role, stale])
}
