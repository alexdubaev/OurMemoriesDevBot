import { createContext, useState, useRef, useEffect, useLayoutEffect, useEffectEvent } from 'react'
import { flushSync } from 'react-dom'
import type { PhotoBookAuthor, PhotoBookContent } from '@web-app-demo/contracts'
import { ApiRequestError } from '@/platform/api'
import { useLibrary } from './scope'

export const SavingDraft = createContext(false)
export type Draft = Pick<PhotoBookContent, 'settings' | 'theme' | 'edits'>
const project = ({ settings, theme, edits }: PhotoBookContent): Draft => ({ settings, theme, edits })
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

export function useDraft(initial: PhotoBookAuthor, currentPage: () => number, unavailable: () => void, prepareRevision: boolean) {
  const { api } = useLibrary()
  const [book, setBook] = useState(initial)
  const [history, setHistory] = useState(() => [project(initial.content)])
  const [cursor, setCursor] = useState(0)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [conflict, setConflict] = useState<PhotoBookAuthor>()
  const [confirmed, setConfirmed] = useState(history[0]!)
  const [opening, setOpening] = useState(history[0]!)
  const draft = history[cursor]!
  // A saved book keeps its original print plan until the author requests
  // a new layout or edits it. Reuse normal revision and conflict handling.
  const [reflow, setReflow] = useState(prepareRevision)
  const dirty = reflow || !same(draft, confirmed)
  const request = useRef<{ input: string; key: string } | null>(null)
  const inflight = useRef<Promise<PhotoBookAuthor | undefined> | null>(null)
  const alive = useRef(true)
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  function apply(next: Partial<Draft>) {
    setHistory([...history.slice(0, cursor + 1), { ...draft, ...next }].slice(-100))
    setCursor(Math.min(99, cursor + 1))
    setFailed(false)
  }

  async function send() {
    const payload = { expectedRevision: book.revision, lastPage: currentPage(), ...draft }
    const input = JSON.stringify(payload)
    const key = request.current?.input === input ? request.current.key : crypto.randomUUID()
    request.current = { input, key }
    flushSync(() => { setSaving(true); setFailed(false) })
    try {
      const result = await api.update(book.id, payload, key)
      if (!alive.current) return
      if (result.role !== 'author' || result.job?.state === 'stale') { unavailable(); return }
      setBook(result); setConfirmed(draft); setReflow(false); request.current = null
      return result
    } catch (reason) {
      if (!alive.current) return
      if (reason instanceof ApiRequestError && reason.status === 404) { unavailable(); return }
      if (reason instanceof ApiRequestError && reason.status === 409) {
        try {
          const latest = await api.open(book.id)
          if (latest.role !== 'author' || latest.job?.state === 'stale') { unavailable(); return }
          setConflict(latest)
          return
        } catch (readError) {
          if (readError instanceof ApiRequestError && readError.status === 404) { unavailable(); return }
        }
      }
      setFailed(true)
    } finally { inflight.current = null; setSaving(false) }
  }
  async function save() {
    if (conflict) return
    if (inflight.current) return inflight.current
    if (!dirty) return book
    inflight.current = send()
    return inflight.current
  }
  const autosave = useEffectEvent(save)
  useEffect(() => {
    if (!dirty || saving || failed || conflict) return
    const timer = setTimeout(() => { void autosave() }, 500)
    return () => clearTimeout(timer)
  }, [dirty, saving, failed, conflict, draft])

  useEffect(() => {
    if (!dirty && !saving) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, saving])
  const revoked = useEffectEvent(unavailable)
  const [pollFailed, setPollFailed] = useState(false)
  useEffect(() => {
    if (dirty || saving || pollFailed || !book.job || !['queued', 'running'].includes(book.job.state)) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const response = await api.open(book.id)
        if (cancelled) return
        if (response.role !== 'author' || response.job?.state === 'stale') revoked()
        else if (response.revision === book.revision) setBook(response)
        else setConflict(response)
      } catch (reason) {
        if (cancelled) return
        if (reason instanceof ApiRequestError && reason.status === 404) revoked()
        else setPollFailed(true)
      }
    }, 1000)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [api, book, dirty, saving, pollFailed])
  function resolve(keepLocal: boolean) {
    if (!conflict) return
    const fresh = project(conflict.content)
    setReflow(false)
    setOpening(fresh)
    setBook(conflict); setConflict(undefined); setConfirmed(fresh)
    if (!keepLocal) { setHistory([fresh]); setCursor(0) }
    else {
      // Preserve simultaneous changes outside the fields changed on this device.
      const settings = { ...fresh.settings }
      for (const key of Object.keys({ ...draft.settings, ...confirmed.settings }) as (keyof Draft['settings'])[]) {
        if (draft.settings[key] !== confirmed.settings[key]) Object.assign(settings, { [key]: draft.settings[key] })
      }
      const edits = { ...fresh.edits }
      for (const key of Object.keys({ ...draft.edits, ...confirmed.edits }) as (keyof Draft['edits'])[]) {
        if (!same(draft.edits[key], confirmed.edits[key])) Object.assign(edits, { [key]: draft.edits[key] })
      }
      const merged = { settings, edits, theme: draft.theme === confirmed.theme ? fresh.theme : draft.theme }
      setHistory([fresh, merged]); setCursor(1)
    }
  }
  return {
    changed: !same(draft, opening), discard: () => apply(opening),
    draft, book, dirty, saving, apply, save, failed, conflict, resolve, pollFailed, retryPoll: () => setPollFailed(false),
    undo: cursor ? () => { setCursor(cursor - 1); setFailed(false) } : undefined,
    redo: cursor + 1 < history.length ? () => { setCursor(cursor + 1); setFailed(false) } : undefined,
  }
}
