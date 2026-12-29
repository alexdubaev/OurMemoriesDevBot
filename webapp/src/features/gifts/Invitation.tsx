import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { GiftInvitationAction, GiftInvitationPage } from '@web-app-demo/contracts'
import { Typography as Text } from '@/components/typography'
import { wishlistPath } from '@/platform/app-routes'
import { trackWishlist } from '@/features/family'
import { Postcard } from '@/features/postcards'
import {
  appendPage, conflict, failure, idempotentRequest, money, parseRubles, postcard,
  rubles, statusOf, unavailable, visit, type GuestItem,
} from './event-api'
import { Button, Field, Product, PurchaseSummary } from './EventControls'

type Booking = Exclude<GiftInvitationAction, { action: 'open' }>
type Draft = { giftId: string; action: Booking['action']; name: string; value: string; version: number }

function invitationNoteSeen() {
  try { return localStorage.getItem('memoly.wishlist.suggested') === '1' } catch { return false }
}

export function Invitation({ token }: { token: string }) {
  const valid = /^[A-Za-z0-9_-]{43}$/.test(token)
  const [page, setPage] = useState<GiftInvitationPage>()
  const [revoked, setRevoked] = useState(!valid)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [draft, setDraft] = useState<Draft>()
  const [success, setSuccess] = useState('')
  const [suggest, setSuggest] = useState(false)
  const offered = useRef(invitationNoteSeen())
  const viewed = useRef(false)
  const request = useRef(idempotentRequest())
  const pending = useRef<AbortController | null>(null)
  const background = useRef<AbortController | null>(null)
  const list = useRef<HTMLElement>(null)
  const card = useMemo(() => page && postcard(page.card, token), [page, token])
  const active = page?.gifts.find(gift => gift.id === draft?.giftId)

  async function load(action?: Booking | 'more', quiet = false) {
    if (revoked) return
    if (!quiet && background.current) {
      background.current.abort()
      background.current = null
      pending.current = null
    }
    if (pending.current) return
    const controller = new AbortController()
    if (quiet) background.current = controller
    pending.current = controller
    const { signal } = controller
    if (!quiet) {
      setBusy(true)
      setIssue('')
      setSuccess('')
    }
    const open = (cursor?: string) => visit({ action: 'open', token, cursor }, signal)
    try {
      let next: GiftInvitationPage
      let collided = false
      if (action === 'more' && page?.nextCursor) {
        try {
          next = await open(page.nextCursor)
          next.gifts = appendPage(page.gifts, next.gifts)
        } catch (error) {
          if (statusOf(error) !== 409) throw error
          next = await open()
          collided = true
          setIssue(conflict)
        }
      } else {
        try {
          next = action && action !== 'more' ? await visit(action, signal) : await open()
        } catch (error) {
          if (statusOf(error) !== 409) throw error
          collided = true
          next = await open()
        }
        // A successful reservation may move the gift behind every open wish.
        const target = draft?.giftId
        while (next.nextCursor && (next.gifts.length < (page?.gifts.length ?? 0)
          || (target && !next.gifts.some(item => item.id === target)))) {
          const more = await open(next.nextCursor)
          next = { ...more, gifts: appendPage(next.gifts, more.gifts) }
        }
      }
      if (signal.aborted) return
      if (!viewed.current) {
        viewed.current = true
        trackWishlist('view')
      }
      if (action && action !== 'more' && !collided) {
        setDraft(undefined)
        setSuccess(action.action === 'cancel' ? 'Договорённость отменена.'
          : (action.action === 'reserve' ? 'Подарок за вами. ' : 'Ваша доля сохранена. ') +
          'Чтобы изменить или отменить выбор, откройте приглашение в этом же браузере. Если доступ потерян, обратитесь к организатору.')
        if (action.action !== 'cancel') {
          trackWishlist(action.action)
          if (!offered.current) {
            offered.current = true
            setSuggest(true)
            try { localStorage.setItem('memoly.wishlist.suggested', '1') } catch { /* Session-only when storage is disabled. */ }
          }
        }
        list.current?.scrollIntoView({ block: 'start' })
      } else if (draft) {
        const updated = next.gifts.find(gift => gift.id === draft.giftId)
        if (!updated) {
          setIssue('Подарка больше нет в списке.')
          setDraft(undefined)
        } else {
          if (collided || updated.version !== draft.version) {
            setDraft(previous => previous?.giftId === updated.id ? { ...previous, version: updated.version } : previous)
            setIssue(conflict)
          }
          // Preserve focus and reading position until the amount editor closes.
          const rank = new Map(page?.gifts.map((item, index) => [item.id, index]))
          next.gifts.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
        }
      }
      setPage(next)
    } catch (error) {
      if (signal.aborted) return
      if ([401, 403, 404, 410].includes(statusOf(error))) {
        setRevoked(true)
        setPage(undefined)
        setDraft(undefined)
        setSuccess('')
      } else if (!quiet) {
        trackWishlist('error')
        setIssue(failure(error))
      }
    } finally {
      if (background.current === controller) background.current = null
      if (pending.current === controller) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  const refresh = useEffectEvent(load)
  useEffect(() => {
    if (revoked) return
    const frame = requestAnimationFrame(() => void refresh())
    const recheck = () => { if (!document.hidden) void refresh(undefined, true) }
    const timer = window.setInterval(recheck, 30000)
    document.addEventListener('visibilitychange', recheck)
    window.addEventListener('pageshow', recheck)
    return () => {
      cancelAnimationFrame(frame)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', recheck)
      window.removeEventListener('pageshow', recheck)
      pending.current?.abort()
      background.current = null
      pending.current = null
    }
  }, [revoked])

  function begin(gift: GuestItem, action: Draft['action']) {
    if (background.current) {
      background.current.abort()
      background.current = null
      pending.current = null
    }
    setIssue('')
    setSuccess('')
    setDraft({ giftId: gift.id, version: gift.version, action, name: gift.mine?.name ?? '', value: gift.mine?.amount ? rubles(gift.mine.amount) : '' })
  }

  function renderEditor(gift: GuestItem, current: Draft) {
    const { plan, mine, status } = gift
    const limit = (plan?.remaining ?? 0) + (mine?.amount ?? 0)
    const amount = parseRubles(current.value)
    const share = current.action === 'pledge'
    const cancel = current.action === 'cancel'
    const allowed = status !== 'purchased' && (cancel ? !!mine : share ? limit > 0 && !(!mine && status === 'taken') : status === 'free')
    const invalid = !amount || amount > limit
    const action = { token, giftId: gift.id, expectedVersion: current.version }
    const name = current.name.trim()
    const input = cancel ? { ...action, action: 'cancel' as const }
      : share ? { ...action, action: 'pledge' as const, name, amount: amount ?? 0 }
      : { ...action, action: 'reserve' as const, name }
    return <form className="wish-fields" onSubmit={event => {
      event.preventDefault()
      if (busy || !allowed || (!cancel && (!name || (share && invalid)))) return
      void load({ ...input, requestId: request.current(input) })
    }}>
      {!cancel && <Field value={current.name} maxLength={80} required disabled={busy}
        onChange={event => setDraft({ ...current, name: event.target.value })}>Имя для организатора</Field>}
      {share && <>
        <Field value={current.value} inputMode="decimal" maxLength={13} required disabled={busy}
          onChange={event => setDraft({ ...current, value: event.target.value })}>Ваша доля, ₽</Field>
        <Button disabled={busy || !allowed} onClick={() => setDraft({ ...current, value: rubles(limit) })}>Взять остаток</Button>
        <Text variant="memoryBody">{invalid ? 'Укажите сумму от 0,01 до ' + money(limit) + ' с точностью до копейки.' : 'Вы обещаете ' + money(amount)}</Text>
        <Text variant="memoryCaption">Вы договариваетесь о сумме. Оплату и покупку участники организуют сами</Text>
      </>}
      {cancel && <Text variant="memoryBody">{mine?.amount ? 'Отменить долю ' + money(mine.amount) + '?' : 'Снять бронь?'}</Text>}
      {!allowed && <Text variant="memoryBody">Этот вариант больше недоступен.</Text>}
      {issue && <Text role="alert" variant="memoryBody">{issue}</Text>}
      <Button type="submit" kind={cancel ? 'danger' : 'primary'} disabled={busy || !allowed || (!cancel && (!name || (share && invalid)))}>
        {cancel ? 'Подтвердить отмену' : share ? 'Подтвердить долю' : 'Подтвердить бронь'}
      </Button>
      <Button disabled={busy} onClick={() => { setDraft(undefined); setIssue(''); void load() }}>Назад</Button>
    </form>
  }

  if (revoked) return <main className="gifts-page wish-standalone"><Text role="alert" variant="memoryBody">{unavailable}</Text></main>
  return <main className="gifts-page wish-standalone wish-invitation">
    {card && <>
      <header className="gifts-header">
        <Text as="h1" variant="memoryScreen" className="gifts-title">{card.title}</Text>
        <Text variant="memoryCaption" tone="muted">{[card.occasion, card.date && new Date(card.date).toLocaleDateString('ru-RU', {
          timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
        })].filter(Boolean).join(' · ')}</Text>
      </header>
      <Postcard data={card}/>
      <Button kind="primary" onClick={() => list.current?.scrollIntoView()}>Посмотреть желания</Button>
    </>}
    <section ref={list} className="wish-fields">
      <div className="gift-card-actions wish-section">
        <Text as="h2" variant="memoryEmptyTitle">Желания</Text>
        <Button kind="link" disabled={busy} onClick={() => void load()}>Обновить</Button>
      </div>
      {busy && !page && <Text variant="memoryBody">Открываем приглашение…</Text>}
      {issue && !active && <Text variant="memoryBody" role="alert">{issue}</Text>}
      {success && <Text className="gifts-notice" variant="memoryBody" role="status">{success}</Text>}
      {page?.gifts.length === 0 && <Text variant="memoryBody">Пока нет желаний.</Text>}
      <ul className="gifts-list">{page?.gifts.map(gift => <li className="gift-card" key={gift.id}>
        <Product gift={gift}/>
        <PurchaseSummary gift={gift}/>
        {gift.mine?.amount && <Text variant="memoryBodyMedium">Ваша доля {money(gift.mine.amount)}</Text>}
        <div className="wish-fields">{draft?.giftId === gift.id ? renderEditor(gift, draft) : gift.status !== 'purchased' && <div className="gift-card-actions">
          {gift.mine ? <>
            {gift.mine.amount && <Button kind="primary" disabled={busy} onClick={() => begin(gift, 'pledge')}>Изменить долю</Button>}
            <Button kind="link" disabled={busy} onClick={() => begin(gift, 'cancel')}>{gift.mine.amount ? 'Отменить долю' : 'Снять бронь'}</Button>
          </> : <>
            {gift.status === 'free' && <Button kind="primary" disabled={busy} onClick={() => begin(gift, 'reserve')}>Подарю сам</Button>}
            {gift.plan && gift.status !== 'taken' && gift.plan.remaining > 0 && <Button kind={gift.status === 'free' ? 'link' : 'primary'} disabled={busy} onClick={() => begin(gift, 'pledge')}>Участвовать</Button>}
          </>}
        </div>}</div>
      </li>)}</ul>
      {page?.nextCursor && <Button disabled={busy} onClick={() => void load('more')}>Показать ещё</Button>}
      {suggest && <div className="wish-fields">
        <Text variant="memoryBody">А у вас скоро праздник? Создайте свой вишлист бесплатно и без регистрации</Text>
        <div className="gift-card-actions">
          <a className="wish-enter" href={wishlistPath} target="_blank" rel="noopener noreferrer"><Text variant="memoryButton">Создать свой вишлист</Text></a>
          <Button kind="link" onClick={() => { setSuggest(false); trackWishlist('decline') }}>Закрыть</Button>
        </div>
      </div>}
    </section>
  </main>
}
