import { createContext, useLayoutEffect, useRef, useState } from 'react'
import { accountAccentSchema, type CinemaAccent } from '@web-app-demo/contracts'
import type { AuthContextValue } from '@/features/auth'

type AccentState = {
  accent: CinemaAccent
  status: 'loading' | 'ready' | 'saving' | 'read-error' | 'save-error'
}

const initial: AccentState = { accent: 'orange', status: 'ready' }
const path = '/api/users/me/accent'

export const AccentContext = createContext<AccentState & {
  select: (accent: CinemaAccent) => void
  retry: () => void
}>({ ...initial, select: () => undefined, retry: () => undefined })

export function useAccountAccent(auth: AuthContextValue | null) {
  const userId = auth?.isAuthenticated && !auth.isBootstrapping && !auth.sessionError ? auth.user?.id : null
  const [identity, setIdentity] = useState(userId)
  const [state, setState] = useState<AccentState>(userId ? { ...initial, status: 'loading' } : initial)
  const transport = useRef(auth?.transport)
  const actions = useRef<{ select: (accent: CinemaAccent) => void; retry: () => void } | null>(null)

  // Reset during render so no descendant or portal sees the previous account's choice.
  if (identity !== userId) {
    setIdentity(userId)
    setState(userId ? { ...initial, status: 'loading' } : initial)
  }

  // Token refresh alone does not reset a preference or interrupt an in-flight queue.
  useLayoutEffect(() => { transport.current = auth?.transport }, [auth?.transport])
  useLayoutEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    const { signal } = controller
    let confirmed: CinemaAccent = 'orange'
    let pending: CinemaAccent | undefined
    let failed: CinemaAccent | undefined
    let saving = false
    const load = async () => {
      try {
        const result = await transport.current!.request(path, accountAccentSchema, { signal, timeoutMs: 15000 })
        if (signal.aborted) return
        confirmed = result.accent
        setState({ accent: confirmed, status: 'ready' })
      } catch {
        if (!signal.aborted) setState({ ...initial, status: 'read-error' })
      }
    }
    const save = async () => {
      saving = true
      while (pending && !signal.aborted) {
        const accent = pending
        pending = undefined
        try {
          const result = await transport.current!.request(path, accountAccentSchema, {
            method: 'PATCH', body: { accent }, signal, timeoutMs: 20000,
          })
          confirmed = result.accent
          failed = undefined
        } catch {
          failed = accent
        }
      }
      saving = false
      if (!signal.aborted) setState({ accent: confirmed, status: failed ? 'save-error' : 'ready' })
    }
    const select = (accent: CinemaAccent) => {
      pending = accent
      setState({ accent, status: 'saving' })
      if (!saving) void save()
    }
    actions.current = {
      select,
      retry: () => {
        if (failed) return select(failed)
        setState({ ...initial, status: 'loading' })
        void load()
      },
    }
    void load()
    return () => {
      controller.abort()
      actions.current = null
    }
  }, [userId])

  const accent = userId ? state.accent : initial.accent
  useLayoutEffect(() => {
    if (/^\/admin(?:\/|$)/.test(window.location.pathname)) return
    const root = document.documentElement.dataset
    root.cinema = ''
    root.cinemaAccent = accent
    return () => { root.cinemaAccent = 'orange' }
  }, [accent])

  return {
    ...state,
    accent,
    select: (next: CinemaAccent) => actions.current?.select(next),
    retry: () => actions.current?.retry(),
  }
}
