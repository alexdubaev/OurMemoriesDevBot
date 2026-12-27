import { useEffect, useRef, useState, type CSSProperties } from 'react'

import { WebpIcon } from '@/components/WebpIcon'
import { Typography } from '@/components/typography'
import { ApiRequestError, type AuthenticatedTransport } from '@/platform/api'
import { isSafeExternalLink } from '@/platform/external-link'
import type { HostBridge } from '@/platform/host-bridge'

import { guestGifts } from './api'
import { shopName } from './model'

import './gifts.css'

type GuestGift = Awaited<ReturnType<typeof guestGifts>>['gifts'][number]

type GuestGiftsPageProps = {
  hostBridge: Pick<HostBridge, 'openExternalLink'>
  style: CSSProperties
  token: string | null
  transport: AuthenticatedTransport
}

function GuestPhoto({ transport, token, id }: { transport: AuthenticatedTransport; token: string; id: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | undefined
    async function read() {
      try {
        const response = await transport.raw('/api/v1/gift-guest/preview', {
          method: 'POST', body: { token, giftId: id }, signal: controller.signal,
        })
        if (!response.ok || response.headers.get('content-type') !== 'image/webp') return
        const photo = await response.blob()
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(photo)
          setUrl(objectUrl)
        }
      } catch { /* Missing thumbnail must not prevent booking. */ }
    }
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (entries.some(item => item.isIntersecting)) { observer?.disconnect(); void read() }
    })
    if (observer && box.current) observer.observe(box.current)
    else void read()
    return () => {
      observer?.disconnect()
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [transport, token, id])
  return <span className="gift-card-photo" ref={box}>{url ? <img alt="" src={url} /> : <WebpIcon name="gift" decorative size={42} />}</span>
}

/** Keep the invitation and the guest response out of family queries and persistent caches. */
export function GuestGiftsPage({ hostBridge, style, token, transport }: GuestGiftsPageProps) {
  const [gifts, setGifts] = useState<GuestGift[] | null>(null)
  const [filter, setFilter] = useState('Все')
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  async function open(gift?: GuestGift) {
    if (!token || busy || gift?.status === 'taken') return
    setBusy(true)
    setNotice(null)
    try {
      const result = await guestGifts(transport, token, gift ? {
        action: gift.status === 'mine' ? 'cancel' : 'reserve',
        giftId: gift.id,
        expectedVersion: gift.version,
      } : undefined)
      setGifts(result.gifts)
    } catch (error) {
      if (error instanceof ApiRequestError && [401, 403, 404, 410].includes(error.status)) {
        setGifts(null)
        setUnavailable(true)
      } else if (error instanceof ApiRequestError && error.status === 409) {
        setNotice('Подарок уже изменился. Обновите список.')
      } else {
        setNotice('Не удалось обновить вишлист. Проверьте соединение и повторите попытку.')
      }
    } finally {
      setBusy(false)
    }
  }

  function shop(url: string) {
    setNotice(isSafeExternalLink(url) && hostBridge.openExternalLink?.(url) ? null : 'Не удалось открыть магазин в MAX.')
  }

  return <main className="gifts-page wish-guest" style={style}>
    <header className="gifts-header">
      <Typography as="h1" className="gifts-title" variant="memoryScreen">Вишлист</Typography>
      <Typography as="p" tone="muted" variant="memoryMeta">Гостевой доступ</Typography>
    </header>
    {notice ? <Typography as="p" className="gifts-notice" role="status" variant="memoryCaption">{notice}</Typography> : null}
    {!token || unavailable ? (
      <Typography as="p" role="alert" variant="memoryBody">Ссылка недоступна для этого профиля. Откройте её в MAX с нужного аккаунта или попросите новую.</Typography>
    ) : gifts === null ? (
      <section className="gift-card">
        <Typography as="p" variant="memoryBody">Выберите подарок и забронируйте его. Другие гости увидят, что он занят. Бронь связана с вашим профилем MAX. По личной ссылке владелец увидит ваше имя.</Typography>
        <Typography as="p" tone="muted" variant="memoryCaption">Сохраните ссылку, чтобы вернуться к своим броням.</Typography>
        <button className="gift-button gift-button--primary" disabled={busy} onClick={() => void open()} type="button">
          <Typography as="span" variant="memoryButton">{busy ? 'Открываем…' : 'Открыть вишлист'}</Typography>
        </button>
      </section>
    ) : <>
      <button className="gift-button" disabled={busy} onClick={() => void open()} type="button">
        <Typography as="span" variant="memoryButton">{busy ? 'Обновляем…' : 'Обновить список'}</Typography>
      </button>
      {gifts.length === 0 ? <Typography as="p" className="gifts-state-text" variant="memoryBody">Пока нет подарков.</Typography> : null}
      {gifts.length ? <div className="gifts-children" role="group" aria-label="Показать подарки">
        {['Все', 'Свободные', 'Мои брони'].map(name => <button key={name} type="button" aria-pressed={name === filter} onClick={() => setFilter(name)}><Typography as="span" variant="memoryButton">{name}</Typography></button>)}
      </div> : null}
      {gifts.length > 0 && filter !== 'Все' && !gifts.some(g => g.status === (filter === 'Свободные' ? 'free' : 'mine'))
        ? <Typography as="p" variant="memoryBody">{filter === 'Свободные' ? 'Все подарки заняты.' : 'У вас пока нет броней.'}</Typography> : null}
      <ul className="gifts-list">
        {gifts.filter(g => filter === 'Все' || g.status === (filter === 'Свободные' ? 'free' : 'mine')).map((gift) => <li className="gift-card" key={gift.id}>
          <button aria-label={`${gift.title}. Открыть в магазине`} className="gift-card-link" onClick={() => shop(gift.url)} type="button">
            {typeof location !== 'undefined' && location.hostname === 'test.memoly.ru' &&
              <GuestPhoto id={gift.id} key={gift.version} token={token} transport={transport} />}
            <span className="gift-card-body">
              <Typography as="span" className="gift-card-title" variant="memoryBodyMedium">{gift.title}</Typography>
              <Typography as="span" className="gift-card-meta" variant="memoryCaption">{[gift.price, shopName(gift.url)].filter(Boolean).join(' · ')}</Typography>
              <Typography as="span" variant="memoryButton">В магазин</Typography>
            </span>
          </button>
          {gift.status !== 'free' ? <Typography as="p" className="gift-card-status" data-status={gift.status} variant="memoryCaption">
            {gift.status === 'mine' ? 'Ваша бронь' : 'Уже забронировано'}
          </Typography> : null}
          {gift.status !== 'taken' ? <button className={gift.status === 'mine' ? 'gift-button' : 'gift-button gift-button--primary'} disabled={busy} onClick={() => void open(gift)} type="button">
            <Typography as="span" variant="memoryButton">{gift.status === 'mine' ? 'Снять бронь' : 'Забронировать'}</Typography>
          </button> : null}
        </li>)}
      </ul>
    </>}
  </main>
}
