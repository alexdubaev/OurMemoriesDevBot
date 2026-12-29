import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { diagnosticsAccessSchema } from '@web-app-demo/contracts'

import { Button } from '@/components/ui/button'
import { Typography } from '@/components/typography'
import { AuthContext, currentBrowserSessionEpoch } from '@/features/auth'
import type { AuthenticatedTransport } from '@/platform/api'

export function DiagnosticsReportAction() {
  const auth = useContext(AuthContext)
  if (!auth?.isAuthenticated || auth.isBootstrapping || auth.sessionError || !auth.user) return null
  return <ConfirmedAction key={auth.user.id} userId={auth.user.id} transport={auth.transport} />
}

function ConfirmedAction({ userId, transport }: { userId: string; transport: AuthenticatedTransport }) {
  const [authorized, setAuthorized] = useState<AuthenticatedTransport | null>(null)
  const [fallback, setFallback] = useState<string | null>(null)
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'unavailable'>('idle')
  const lifetime = useRef<AbortController | null>(null)

  useLayoutEffect(() => {
    const reset = () => {
      lifetime.current?.abort()
      setAuthorized(null)
      setFallback(null)
      setStatus('idle')
    }
    const check = () => {
      lifetime.current?.abort()
      const controller = new AbortController()
      lifetime.current = controller
      void canExport(transport, userId, controller.signal).then((allowed) => {
        if (!controller.signal.aborted) setAuthorized(allowed ? transport : null)
      })
    }
    const restore = (event: PageTransitionEvent) => { if (event.persisted) check() }
    check()
    window.addEventListener('pagehide', reset)
    window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('pagehide', reset)
      window.removeEventListener('pageshow', restore)
      reset()
    }
  }, [transport, userId])

  if (authorized !== transport) return null

  const copyReport = async () => {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || status === 'copying') return
    setFallback(null)
    setStatus('copying')
    const epoch = currentBrowserSessionEpoch()
    const allowed = await canExport(transport, userId, signal)
    if (signal.aborted) return
    if (!allowed || currentBrowserSessionEpoch() !== epoch) {
      setAuthorized(null)
      return
    }
    // Read only a freshly persisted, allowlisted sample. A quota error must
    // never fall back to stale or untrusted contents already in storage.
    let report: string | null = null
    try {
      if (window.__MEMOLY_DIAGNOSTICS__?.flush()) report = localStorage.getItem('memoly:pwa-diagnostics:v1')
    } catch { /* local storage can be disabled */ }
    if (!report) {
      setStatus('unavailable')
      return
    }
    try {
      await navigator.clipboard.writeText(report)
      if (!signal.aborted) setStatus('copied')
    } catch {
      if (signal.aborted || currentBrowserSessionEpoch() !== epoch) return
      setStatus('idle')
      setFallback(report)
    }
  }

  return <div className="grid gap-3">
    <Button className="min-h-12 w-full" disabled={status === 'copying'} onClick={() => void copyReport()} type="button">
      <Typography variant="memoryButton">{status === 'copied' ? 'Отчёт скопирован' : 'Скопировать отчёт об ошибке'}</Typography>
    </Button>
    {status === 'unavailable' && <Typography variant="memoryCaption" role="alert">Не удалось подготовить отчёт. Попробуйте ещё раз.</Typography>}
    {fallback !== null ? <textarea aria-label="Отчёт об ошибке для ручного копирования" className="min-h-36 w-full select-text rounded-xl border bg-background p-3 text-left" onFocus={(event) => event.currentTarget.select()} readOnly value={fallback} /> : null}
  </div>
}

async function canExport(transport: AuthenticatedTransport, userId: string, signal: AbortSignal) {
  try {
    const result = await transport.request('/api/users/me/diagnostics', diagnosticsAccessSchema, { signal, timeoutMs: 10000 })
    return result.userId === userId && result.allowed === true
  } catch {
    return false
  }
}
