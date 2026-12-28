import type { GiftEventAction, GiftEventPage } from '@web-app-demo/contracts'
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { Typography as Text } from '@/components/typography'
import { trackWishlist } from '@/features/family'
import { Postcard, PostcardActions } from '@/features/postcards'
import { EventEditor } from './EventEditor'
import { Button, Product } from './EventControls'
import { PurchaseEditor } from './PurchaseEditor'
import {
  appendPage, conflict, failure, idempotentRequest, manage, postcard, statusOf, type Birthday, type FamilySource, type GiftItem, type SelectedEvent,
} from './event-api'

type Props = {
  source?: FamilySource; childName?: string; birthday?: Birthday; birthdayStart?: Birthday; onBirthdayHandled?: () => void
  creating?: boolean; createBusy?: boolean; active?: boolean; canEdit: boolean; revision: number; added?: string; onCreate: () => void
  onDenied: () => void; onVersion?: (version: number) => void; children?: ReactNode; renderRemove?: (gift: GiftItem) => ReactNode
  renderFamily?: (gift: GiftItem, details: ReactNode, busy: boolean) => ReactNode
}
const labels = { draft: 'Черновик', published: 'Опубликовано', closed: 'Закрыто', archived: 'В архиве' }
const actions = { revoke: 'Отключить приглашение', reissue: 'Перевыпустить приглашение', close: 'Закрыть событие', archive: 'В архив' }
type Operation = keyof typeof actions
type Mutation = Exclude<GiftEventAction, { action: 'open' }>
type WithoutKey<T> = T extends Mutation ? Omit<T, 'requestId'> : never
type Command = WithoutKey<Mutation>

function Sharing({ event, busy, perform, edit }: {
  event: SelectedEvent; busy: boolean; perform: (action: Operation) => void; edit: () => void
}) {
  const [confirm, setConfirm] = useState<Operation>()
  const [expanded, setExpanded] = useState(true)
  const data = useMemo(() => postcard({ ...event.card, photo: event.photoConsent ? event.card.photo : null }, event.token), [event])
  const open = event.state === 'published'
  const mutable = open || event.state === 'draft'
  const choices: Operation[] = []
  if (open && event.active) choices.push('revoke')
  if (open) choices.push('reissue')
  if (mutable) choices.push('close')
  if (event.state !== 'archived') choices.push('archive')
  return <section className="wish-fields">
    {(mutable || event.token) && <div className="gift-card-actions">
      {mutable && <Button kind="primary" disabled={busy} onClick={edit}>Изменить событие</Button>}
      {event.token && <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Свернуть приглашение' : 'Приглашение и QR'}</Button>}
    </div>}
    {event.token && expanded && <>
      <a className="wish-enter" href={data.url} target="_blank" rel="noopener noreferrer"><Text variant="memoryButton">Посмотреть как гость</Text></a>
      <PostcardActions data={data}/>
    </>}
    {open && !event.active && <Text variant="memoryBody">Приглашение отключено. Для гостей понадобится новая ссылка.</Text>}
    {choices.length > 0 && <details onToggle={e => { if (!e.currentTarget.open) setConfirm(undefined) }}>
      <summary><Text variant="memoryButton">Управление событием</Text></summary>
      <div className="wish-fields">{choices.map(action =>
        <Button key={action} disabled={busy} onClick={() => setConfirm(action)}>{actions[action]}</Button>)}</div>
    </details>}
    {confirm && <div className="wish-fields">
      <Text variant="memoryBody">{actions[confirm]}? Старая ссылка и QR перестанут работать. Сохранённые изображения останутся у гостей. Договорённости сохранятся для вас.</Text>
      {(confirm === 'close' || confirm === 'archive') && <Text variant="memoryBody">Изменить или снова открыть событие будет нельзя.</Text>}
      <div className="gift-card-actions">
        <Button kind="danger" disabled={busy} onClick={() => { perform(confirm); setConfirm(undefined) }}>Подтвердить</Button>
        <Button disabled={busy} onClick={() => setConfirm(undefined)}>Отмена</Button>
      </div>
    </div>}
  </section>
}

export function EventBoard({ source, childName, birthday, birthdayStart, onBirthdayHandled, creating, createBusy, active = true, canEdit,
  revision, added, onCreate, onDenied, onVersion, children, renderFamily, renderRemove }: Props) {
  const [page, setPage] = useState<GiftEventPage>()
  const [editing, setEditing] = useState<{ initial: SelectedEvent | null; suggestion?: Birthday }>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [problemId, setProblemId] = useState('')
  const [suggest, setSuggest] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const request = useRef(idempotentRequest())
  const section = useRef<HTMLElement>(null)
  const event = page?.event
  const channel = source ? 'family' : 'free'

  async function send(command: Command | { action: 'open'; eventId?: string; cursor?: string }, edit?: { initial: SelectedEvent | null; suggestion?: Birthday }) {
    if (controller.current || !active) return
    const abort = new AbortController()
    controller.current = abort
    setBusy(true)
    setIssue('')
    setProblemId('giftId' in command ? command.giftId : '')
    const call = (action: GiftEventAction) => manage(source, action, abort.signal)
    const more = command.action === 'open' && command.cursor
    try {
      let next: GiftEventPage
      let collided = false
      try {
        next = await call(command.action === 'open' ? command : { ...command, requestId: request.current(command) })
      } catch (error) {
        if (statusOf(error) !== 409) throw error
        collided = true
        next = await call({ action: 'open', eventId: editing ? undefined : command.eventId })
      }
      if (abort.signal.aborted) return
      if (more && page && !collided) next.gifts = appendPage(page.gifts, next.gifts)
      if (collided) {
        setIssue(conflict)
        if (editing?.initial) {
          const version = next.events.find(item => item.id === editing.initial?.id)?.version
          if (version) setEditing({ ...editing, initial: { ...editing.initial, version } })
        }
      }
      if (command.action === 'save' && !collided) {
        setEditing(undefined)
        if (command.publish && editing?.initial?.state !== 'published') {
          trackWishlist('publish', channel)
          if (!source) setSuggest(true)
        }
      }
      if (command.action === 'open' && !more && !collided) {
        setEditing(edit)
        if (edit?.suggestion && birthdayStart) onBirthdayHandled?.()
      }
      if (command.action !== 'open' || !more) setHistoryOpen(false)
      if (next.gifts[0]) onVersion?.(next.gifts[0].version)
      setPage(next)
      if (page && !more && !collided && event?.id !== next.event?.id) section.current?.scrollIntoView({ block: 'start' })
    } catch (error) {
      if (abort.signal.aborted) return
      if ([401, 403, 404, 410].includes(statusOf(error))) {
        setEditing(undefined)
        setPage(undefined)
        onDenied()
      } else {
        trackWishlist('error', channel)
        setIssue(failure(error))
      }
    } finally {
      if (controller.current === abort) { controller.current = null; setBusy(false) }
    }
  }
  const open = (eventId?: string) => void send({ action: 'open', eventId })
  const begin = (initial: SelectedEvent | null, suggestion?: Birthday) => void send({ action: 'open' }, { initial, suggestion })
  const reload = useEffectEvent(() => {
    if (birthdayStart && canEdit) begin(null, birthdayStart)
    else void send({ action: 'open', eventId: event?.id }, editing)
  })
  const start = birthdayStart?.date ?? editing?.suggestion?.date
  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => reload())
    return () => { cancelAnimationFrame(frame); controller.current?.abort(); controller.current = null }
  }, [active, revision, start])
  useEffect(() => { trackWishlist('view', channel) }, [channel])

  const list = page?.gifts ?? []
  const more = () => { if (page?.nextCursor) void send({ action: 'open', eventId: event?.id, cursor: page.nextCursor }) }
  const render = (gift: GiftItem) => {
    const children = <PurchaseEditor key={gift.id + gift.version} gift={gift} canEdit={canEdit} busy={busy} issue={problemId === gift.id ? issue : ''}
      change={command => void send({ ...command, expectedVersion: gift.version, giftId: gift.id, eventId: event?.id })}/>
    return <li key={gift.id}>{renderFamily ? renderFamily(gift, children, busy) : <article className="gift-card">
      <Product gift={gift} photo={gift.freePhoto}/>
      <div className="wish-fields">{children}</div>{!event && gift.status === 'free' && renderRemove?.(gift)}
    </article>}</li>
  }
  const history = list.filter(gift => gift.status === 'gifted')
  const archived = page?.events.filter(item => item.state === 'archived' || item.state === 'closed') ?? []
  const current = page?.events.filter(item => item.state !== 'archived' && item.state !== 'closed') ?? []
  return <section className="wish-fields" ref={section}>
    {page && editing && canEdit ? <EventEditor suspended={!active || !!creating} initial={editing.initial} birthdayShortcut={!!editing.suggestion} birthday={editing.suggestion ?? birthday}
      childName={childName} source={source} gifts={list} added={added} onCreate={onCreate}
      more={!!page.nextCursor} onMore={more} busy={busy} issue={issue} save={input => void send(input)} onCancel={() => open(editing.initial?.id)}/>
      : <>
        {page && page.events.length > 0 && <label className="gift-field">
          <Text variant="memoryMeta">Показать желания</Text>
          <select disabled={busy} value={event?.id ?? ''} onChange={e => open(e.target.value || undefined)}>
            <option value="">Все желания</option>
            {current.length > 0 && <optgroup label="События">{current.map(item =>
              <option key={item.id} value={item.id}>{item.title} · {new Date(item.date).toLocaleDateString('ru-RU', { timeZone: 'UTC' })}{item.state === 'draft' ? ' · Черновик' : ''}</option>)}</optgroup>}
            {archived.length > 0 && <optgroup label="Архив">{archived.map(item =>
              <option key={item.id} value={item.id}>{item.title} · {new Date(item.date).toLocaleDateString('ru-RU', { timeZone: 'UTC' })}</option>)}</optgroup>}
          </select>
        </label>}
        {page && !event && !creating && canEdit && <div className="wish-toolbar">
          <Button kind="primary" disabled={busy || createBusy} onClick={onCreate}>Добавить подарок</Button>
          {(source || !page.events.length) && <Button disabled={busy || createBusy} onClick={() => begin(null)}>Создать событие</Button>}
        </div>}
        {event && <>
          <Text as="h2" variant="memoryEmptyTitle">{event.title}</Text>
          <Text variant="memoryCaption">{labels[event.state]} · {new Date(event.date).toLocaleDateString('ru-RU', { timeZone: 'UTC' })} · {event.timezone} · Желаний {event.count}</Text>
          {canEdit ? <Sharing key={event.id + event.version} event={event} busy={busy} edit={() => begin(event)}
            perform={action => void send({ action, eventId: event.id, expectedVersion: event.version })}/>
            : <Postcard data={postcard(event.card)}/>}
          {suggest && <div className="gift-card-actions">
            <a className="wish-enter" href="/?max=1" onClick={() => trackWishlist('archive', 'free')}><Text variant="memoryButton">Начать семейную историю</Text></a>
            <Button kind="link" onClick={() => { setSuggest(false); trackWishlist('decline', 'free') }}>Не сейчас</Button>
          </div>}
        </>}
        {page && !event && children}
        {issue && !list.some(gift => gift.id === problemId) && <Text role="alert" variant="memoryBody">{issue}</Text>}
        {busy && !page && <Text variant="memoryBody">Открываем список…</Text>}
        <div className="gift-card-actions wish-section">
          <Text as="h2" variant="memoryBodyMedium">{event ? 'Желания на праздник' : 'Подарки'}</Text>
          <Button kind="link" disabled={busy} onClick={() => open(event?.id)}>Обновить</Button>
        </div>
        {page && <>
          {!list.length && <Text variant="memoryBody">{event ? 'В этом событии пока нет желаний.' : 'Здесь появятся первые желания.'}</Text>}
          <ul className="gifts-list">{list.filter(gift => gift.status !== 'gifted').map(render)}</ul>
          {!!history.length && <>
            <Button aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>Подарено ({history.length})</Button>
            {historyOpen && <ul className="gifts-list">{history.map(render)}</ul>}
          </>}
          {page.nextCursor && <Button disabled={busy} onClick={more}>Показать ещё</Button>}
        </>}
      </>}
  </section>
}
