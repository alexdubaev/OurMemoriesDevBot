import { useState, type CSSProperties } from 'react'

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

/** Keep the invitation and the guest response out of family queries and persistent caches. */
export function GuestGiftsPage({ hostBridge, style, token, transport }: GuestGiftsPageProps) {
  const [gifts, setGifts] = useState<GuestGift[] | null>(null)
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

  return <main className="gifts-page" style={style}>
    <header className="gifts-header">
      <Typography as="h1" className="gifts-title" variant="memoryScreen">Вишлист</Typography>
      <Typography as="p" tone="muted" variant="memoryMeta">Гостевой доступ</Typography>
    </header>
    {notice ? <Typography as="p" className="gifts-notice" role="status" variant="memoryCaption">{notice}</Typography> : null}
    {!token || unavailable ? (
      <Typography as="p" role="alert" variant="memoryBody">Ссылка недоступна для этого профиля. Откройте её в MAX с нужного аккаунта или попросите новую.</Typography>
    ) : gifts === null ? (
      <section className="gift-card">
        <Typography as="p" variant="memoryBody">Откройте список, чтобы выбрать и забронировать подарок. При первом входе ссылка закрепится за вашим профилем MAX. Владелец увидит ваше имя.</Typography>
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
      <ul className="gifts-list">
        {gifts.map((gift) => <li className="gift-card" key={gift.id}>
          <button aria-label={`${gift.title}. Открыть в магазине`} className="gift-card-link" onClick={() => shop(gift.url)} type="button">
            <span className="gift-card-body">
              <Typography as="span" className="gift-card-title" variant="memoryBodyMedium">{gift.title}</Typography>
              <Typography as="span" className="gift-card-meta" variant="memoryCaption">{[gift.price, shopName(gift.url)].filter(Boolean).join(' · ')}</Typography>
            </span>
            <Typography as="span" variant="memoryButton">В магазин</Typography>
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
