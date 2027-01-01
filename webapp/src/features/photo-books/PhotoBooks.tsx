import { Typography } from '@/components/typography'
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChildDto, PhotoBook } from '@web-app-demo/contracts'
import type { HostBridge } from '@/platform/telegram'
import type { AuthenticatedTransport } from '@/platform/api'
import { Button } from '@/components/ui/button'
import { photoBooksApi } from './api'
import { LibraryContext, useLibrary, type Start } from './scope'
import { CreateBook } from './CreateBook'
import { ReadBook } from './ReadBook'
import './books.css'

type Props = {
  familyId: string; familyName: string; timezone: string; role: 'full' | 'viewer'
  profiles: readonly ChildDto[]; hostBridge: HostBridge; onAccessLost: () => void
  transport: AuthenticatedTransport; children: ReactNode
}

export function PhotoBooks({ familyId, familyName, timezone, profiles, role, hostBridge, children, transport, onAccessLost }: Props) {
  const [session] = useState(() => {
    let current = transport
    let lose = onAccessLost
    const client: AuthenticatedTransport = {
      request: (path, schema, options) => current.request(path, schema, options),
      raw: (path, options) => current.raw(path, options),
    }
    return {
      client, lost: () => lose(),
      update: (next: AuthenticatedTransport, lost: () => void) => { current = next; lose = lost },
    }
  })
  useLayoutEffect(() => { session.update(transport, onAccessLost) }, [session, transport, onAccessLost])
  const scope = familyId + ':' + role
  const [visits, setVisits] = useState<{ scope: string; ids: string[] }>(() => ({ scope, ids: [] }))
  const recordOpen = useCallback((id: string) => {
    setVisits(old => ({ scope, ids: [id, ...(old.scope === scope ? old.ids.filter(value => value !== id) : [])] }))
  }, [scope])
  const recent = visits.scope === scope ? visits.ids : []
  if (visits.scope !== scope) setVisits({ scope, ids: [] })
  const api = useMemo(() => photoBooksApi(session.client, familyId, session.lost), [familyId, session])
  useLayoutEffect(() => { api.renew(); return api.abort }, [api, scope])
  const [start, setStart] = useState<Start | null>(null)
  const [prior, setPrior] = useState(scope)
  if (prior !== scope) { setPrior(scope); setStart(null) }
  const full = role === 'full'
  return <LibraryContext.Provider value={{ api, host: hostBridge, profiles, full, familyName, timezone, visible: start !== null, open: setStart, recent, recordOpen }}>
    <div inert={!!start} aria-hidden={start ? true : undefined} style={{ display: 'contents' }}>{children}</div>
    {start && (full || 'book' in start) ? <BookDialog start={start} host={hostBridge} close={() => setStart(null)} /> : null}
  </LibraryContext.Provider>
}

function BookDialog({ start, close, host }: { start: Start; close: () => void; host: HostBridge }) {
  const { api } = useLibrary()
  const element = useRef<HTMLDialogElement>(null)
  const [book, setBook] = useState<PhotoBook>()
  const [failed, setFailed] = useState(false)
  const [denied, setDenied] = useState<{ id: string; author: boolean }>()
  const back = useRef(close)
  const bind = (handler: (() => void) | null) => { back.current = handler ?? close }
  useLayoutEffect(() => {
    const dialog = element.current!
    dialog.showModal()
    const focus = new MutationObserver(() => {
      if (!dialog.contains(document.activeElement)) dialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    })
    focus.observe(dialog, { childList: true, subtree: true })
    const unbind = host.onBack(() => back.current())
    return () => { focus.disconnect(); unbind(); dialog.close() }
  }, [host])
  useLayoutEffect(() => {
    if ('book' in start) {
      let alive = true
      void api.open(start.book).then(value => { if (alive) setBook(value) }, () => { if (alive) setFailed(true) })
      return () => { alive = false }
    }
  }, [start, api])
  return <dialog className="book-dialog" aria-modal="true" aria-label="Фотокнига" ref={element} onCancel={event => { event.preventDefault(); back.current() }}>
    {denied ? <div className="book-panel">
      <Button variant="ghost" onClick={close}>Назад</Button>
      <div role="alert"><Typography as="span" variant="memoryBodyMedium">Книга или некоторые фото больше недоступны</Typography></div>
      {denied.author ? <Button onClick={async () => {
        try {
          const value = await api.open(denied.id)
          setBook(value); setDenied(undefined)
        } catch { setFailed(true) }
      }}>Проверить книгу</Button> : null}
      {failed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось открыть книгу</Typography></div> : null}
    </div> : book ? <ReadBook initial={book} fromShelf={'book' in start} confirmRemoval={'book' in start && start.confirmRemoval} back={bind} close={close} revoke={() => {
      back.current = close
      setDenied({ id: book.id, author: book.role === 'author' })
      setBook(undefined)
    }} /> :
      'create' in start ? <CreateBook start={start.create} back={bind} close={close} done={setBook} /> :
      <div className="book-panel"><Button variant="ghost" onClick={close}>Назад</Button>
        {failed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось открыть книгу</Typography></div> : <div role="status"><Typography as="span" variant="memoryBodyMedium">Открываем книгу…</Typography></div>}</div>}
  </dialog>
}

export function CreateAlbumBook({ albumId }: { albumId: string }) {
  const books = useContext(LibraryContext)
  return books?.full ? <button type="button" onClick={event => {
    event.currentTarget.closest('details')?.removeAttribute('open')
    books.open({ create: { source: 'album', albumId, entryIds: [] } })
  }}><Typography as="span" variant="memoryBodyMedium">Создать книгу</Typography></button> : null
}
