import type { GiftEventAction, GiftEventPage } from '@web-app-demo/contracts'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Typography as Text } from '@/components/typography'
import { Button as SharedButton } from '@/components/ui/button'
import { WebpIcon } from '@/components/WebpIcon'
import { trackWishlist } from '@/features/family'
import { Postcard, PostcardActions } from '@/features/postcards'
import { EventEditor } from './EventEditor'
import { EventCarousel } from './EventCarousel'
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
const labels = { draft: 'Черновик', published: '', closed: 'Праздник завершён', archived: 'В архиве' }
const actions = { revoke: 'Отключить приглашение', reissue: 'Создать новую ссылку', close: 'Завершить праздник', archive: 'Убрать в архив' }
type Operation = keyof typeof actions
type Mutation = Exclude<GiftEventAction, { action: 'open' }>
type WithoutKey<T> = T extends Mutation ? Omit<T, 'requestId'> : never
type Command = WithoutKey<Mutation>

function Sharing({ event, busy, perform, edit, expanded }: {
  expanded: boolean
  event: SelectedEvent; busy: boolean; perform: (action: Operation) => void; edit: () => void
}) {
  const [confirm, setConfirm] = useState<Operation>()
  const [access, setAccess] = useState(false)
  const data = useMemo(() => postcard({ ...event.card, photo: event.photoConsent ? event.card.photo : null }, event.token), [event])
  const open = event.state === 'published'
  const mutable = open || event.state === 'draft'
  const choices: Operation[] = []
  if (open && event.active) choices.push('revoke')
  if (open) choices.push('reissue')
  if (mutable) choices.push('close')
  if (event.state !== 'archived') choices.push('archive')
  const options = <section className="wish-fields">
    {open && <Button disabled={busy} onClick={edit}>Изменить приглашение</Button>}
    {choices.length > 0 && <Button kind="link" aria-expanded={access} onClick={() => { setConfirm(undefined); setAccess(!access) }}>
      Ссылка и архив
    </Button>}
    {access && !confirm && choices.map(action =>
      <Button key={action} disabled={busy} onClick={() => setConfirm(action)}>{actions[action]}</Button>)}
    {confirm && <div className="wish-fields">
      <Text variant="memoryBody">{actions[confirm]}? Старая ссылка и QR перестанут работать. Сохранённые изображения останутся у гостей. Договорённости сохранятся для вас.</Text>
      {(confirm === 'close' || confirm === 'archive') && <Text variant="memoryBody">Позже изменить приглашение или снова открыть его не получится.</Text>}
      <div className="gift-card-actions">
        <Button kind="danger" disabled={busy} onClick={() => { perform(confirm); setConfirm(undefined) }}>Подтвердить</Button>
        <Button disabled={busy} onClick={() => setConfirm(undefined)}>Отмена</Button>
      </div>
    </div>}
  </section>
  if (event.token) return <>
    {expanded && <>{options}</>}
    <PostcardActions data={data} invitation={expanded ? 'options' : 'ready'}>
      {open && !expanded && <SharedButton type="button" size="icon" variant="secondary" aria-label="Редактировать приглашение" disabled={busy} onClick={edit}>
        <WebpIcon name="edit" decorative size={20}/>
      </SharedButton>}
    </PostcardActions>
  </>
  return <div className="wish-fields wish-preview">
    <Postcard data={data}/>
    {open && !event.active && <Text variant="memoryBody">Приглашение отключено. Для гостей понадобится новая ссылка.</Text>}
    {event.state === 'draft' && <Button kind="primary" disabled={busy} onClick={edit}>Продолжить приглашение</Button>}
    {expanded && <>{options}</>}
  </div>
}

export function EventBoard({ source, childName, birthday, birthdayStart, onBirthdayHandled, creating, createBusy, active = true, canEdit,
  revision, added, onCreate, onDenied, onVersion, children, renderFamily, renderRemove }: Props) {
  const [page, setPage] = useState<GiftEventPage>()
  const [editing, setEditing] = useState<{ initial: SelectedEvent | null; suggestion?: Birthday }>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [problemId, setProblemId] = useState('')
  const [suggest, setSuggest] = useState(false)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [partiesOpen, setPartiesOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const request = useRef(idempotentRequest())
  const section = useRef<HTMLElement>(null)
  const [selectedId, setSelectedId] = useState<string>()
  const listTop = useRef<number | undefined>(undefined)
  const pendingScroll = useRef<number | 'start' | undefined>(undefined)
  const event = page?.event
  const channel = source ? 'family' : 'free'

  useLayoutEffect(() => {
    const target = pendingScroll.current
    pendingScroll.current = undefined
    if (target === undefined || !section.current) return
    if (target === 'start') section.current.scrollIntoView({ block: 'start' })
    else {
      window.scrollTo(0, target)
      section.current.querySelector<HTMLButtonElement>('.wish-cover')?.focus({ preventScroll: true })
    }
  }, [page])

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
      if (!more && !collided) {
        setOptionsOpen(false)
        setPartiesOpen(false)
      }
      if (page && !more && !collided && (event?.id !== next.event?.id || command.action === 'save')) {
        pendingScroll.current = !next.event && !edit ? listTop.current ?? 0 : 'start'
      }
      setPage(next)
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
  const openParty = (id: string) => {
    listTop.current = window.scrollY
    setSelectedId(id)
    open(id)
  }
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
  const published = current.filter(item => item.active && item.state === 'published').sort((a, b) => a.date.localeCompare(b.date))
  return <section className="wish-fields" ref={section}>
    {page && editing && canEdit ? <EventEditor suspended={!active || !!creating} initial={editing.initial} birthdayShortcut={!!editing.suggestion} birthday={editing.suggestion ?? birthday}
      childName={childName} source={source} gifts={list} added={added} onCreate={onCreate}
      more={!!page.nextCursor} onMore={more} busy={busy} issue={issue} save={input => void send(input)} onCancel={() => open(editing.initial?.id)}/>
      : <>
        {page && !event && !creating && <EventCarousel events={published} selected={selectedId} select={setSelectedId} open={openParty} busy={busy}/>}
        {page && !event && !creating && page.events.length > 0 && <div className="wish-parties">
          <button type="button" className="wish-row" aria-expanded={partiesOpen} disabled={busy}
            onClick={() => setPartiesOpen(!partiesOpen)}>
            <WebpIcon name="calendar" decorative size={20}/>
            <Text variant="memoryBodyMedium">Мои приглашения</Text>
            <WebpIcon name="chevron" decorative size={16}/>
          </button>
          {partiesOpen && [...current, ...archived].map(item =>
            <button type="button" className="wish-row" disabled={busy} key={item.id} value={item.id} onClick={e => openParty(e.currentTarget.value)}>
              <Text variant="memoryBodyMedium">{item.title}</Text>
              <Text variant="memoryCaption">{[new Date(item.date).toLocaleDateString('ru-RU', {
                timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
              }), labels[item.state]].filter(Boolean).join(' · ')}</Text>
              <WebpIcon name="chevron" decorative size={16}/>
            </button>)}
        </div>}
        {page && !event && !creating && canEdit && (!published.length || (source && partiesOpen)) && <div className="wish-toolbar">
          {!published.length && <Button kind="primary" disabled={busy || createBusy} onClick={onCreate}>Добавить подарок</Button>}
          {(source || !page.events.length) && <Button disabled={busy || createBusy} onClick={() => begin(null)}>Пригласить гостей</Button>}
        </div>}
        {event && <>
          <div className="wish-nav">
            <button className="gift-link-button" type="button" disabled={busy} onClick={() => open()}>
              <WebpIcon name="chevron" decorative size={16}/><Text variant="memoryButton">К вишлисту</Text>
            </button>
            {canEdit && event.state !== 'archived' && <button type="button" className="gift-manage-button" aria-label={optionsOpen ? 'Закрыть меню приглашения' : 'Ещё о приглашении'}
              disabled={busy} aria-expanded={optionsOpen} onClick={() => setOptionsOpen(!optionsOpen)}>
              <WebpIcon name={optionsOpen ? 'close' : 'more'} decorative/>
            </button>}
          </div>
          {labels[event.state] && <Text variant="memoryBodyMedium">{labels[event.state]}</Text>}
          {canEdit ? <Sharing key={event.id + event.version} event={event} expanded={optionsOpen} busy={busy} edit={() => begin(event)}
            perform={action => void send({ action, eventId: event.id, expectedVersion: event.version })}/>
            : <div className="wish-preview"><Postcard data={postcard(event.card)}/></div>}
        </>}
        {page && !event && children}
        {issue && !list.some(gift => gift.id === problemId) && <Text role="alert" variant="memoryBody">{issue}</Text>}
        {busy && !page && <Text variant="memoryBody">Открываем список…</Text>}
        <div className="gift-card-actions wish-section">
          <Text as="h2" variant="memoryBodyMedium">{event ? 'Подарки к празднику' : 'Желания'}</Text>
          {!event && !creating && canEdit && published.length > 0 && <Button kind="link" aria-label="Добавить подарок"
            disabled={busy || createBusy} onClick={onCreate}><WebpIcon name="plus" decorative size={16}/>Добавить</Button>}
          <button type="button" className="gift-manage-button" aria-label="Обновить подарки" disabled={busy} onClick={() => open(event?.id)}>
            <WebpIcon name="retry" decorative size={18}/>
          </button>
        </div>
        {page && <>
          {!list.length && <Text variant="memoryBody">{event ? 'В этом событии пока нет желаний.' : 'Здесь появятся первые желания.'}</Text>}
          <ul className="gifts-list">{list.filter(gift => gift.status !== 'gifted').map(render)}</ul>
          {!!history.length && <>
            <Button aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>Подарено ({history.length})</Button>
            {historyOpen && <ul className="gifts-list">{history.map(render)}</ul>}
          </>}
          {event && suggest && <div className="gift-card-actions">
            <a className="wish-enter" href="/?max=1" onClick={() => trackWishlist('archive', 'free')}><Text variant="memoryButton">Начать семейную историю</Text></a>
            <Button kind="link" onClick={() => { setSuggest(false); trackWishlist('decline', 'free') }}>Не сейчас</Button>
          </div>}
          {page.nextCursor && <Button disabled={busy} onClick={more}>Показать ещё</Button>}
        </>}
      </>}
  </section>
}
