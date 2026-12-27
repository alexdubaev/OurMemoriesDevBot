import { useState } from 'react'

import { MemolyBottomSheet } from '@/components/MemolyBottomSheet'
import { Typography } from '@/components/typography'
import { DrawerDescription, DrawerTitle } from '@/components/ui/drawer'
import type { AuthenticatedTransport } from '@/platform/api'
import { createMaxGiftLink } from '@/platform/max/host-bridge'

import { createGiftShare, loadGiftShares, revokeGiftShare } from './api'

type SharingProps = {
  childId?: string
  familyId: string
  onRevoke: () => void
  transport: AuthenticatedTransport
}

type Share = Awaited<ReturnType<typeof loadGiftShares>>['shares'][number]

export function GiftSharing(props: SharingProps) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="gift-button" onClick={() => setOpen(true)} type="button">
      <Typography as="span" variant="memoryButton">Поделиться вишлистом</Typography>
    </button>
    {open ? <SharingSheet {...props} onClose={() => setOpen(false)} /> : null}
  </>
}

function SharingSheet({ childId, familyId, onClose, onRevoke, transport }: SharingProps & { onClose: () => void }) {
  const [shares, setShares] = useState<Share[]>([])
  const [url, setUrl] = useState<string | null>(null)
  const [group, setGroup] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const preview = typeof location !== 'undefined' && location.hostname === 'test.memoly.ru'
  const username = import.meta.env.VITE_MAX_BOT_USERNAME

  async function update(action: 'load' | 'create' | 'circle' | 'revoke') {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      if (action === 'create' || action === 'circle') {
        setGroup(action === 'circle')
        const { token } = await createGiftShare(transport, familyId, childId, action === 'circle')
        const link = preview
          ? location.origin + '/api/v1/auth/preview#gift=' + token
          : createMaxGiftLink(token, username)
        if (!link) throw new Error('Invalid link')
        setUrl(link)
      }
      if (action === 'revoke' && confirmId) {
        await revokeGiftShare(transport, familyId, confirmId)
        setConfirmId(null)
        setUrl(null)
        onRevoke()
      }
      const result = await loadGiftShares(transport, familyId, undefined, childId)
      setShares(result.shares)
      setLoaded(true)
    } catch {
      setLoaded(false)
      setNotice('Не удалось обновить гостевой доступ. Проверьте соединение и обновите список.')
    } finally {
      setBusy(false)
    }
  }

  async function send(share: boolean) {
    if (!url) return
    setNotice(null)
    try {
      if (share && navigator.share) await navigator.share({ url })
      else {
        await navigator.clipboard.writeText(url)
        setNotice('Ссылка скопирована.')
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      setNotice('Выделите ссылку и скопируйте вручную.')
    }
  }

  return <MemolyBottomSheet dismissible={!busy} onOpenChange={(next) => { if (!next && !busy) onClose() }} open>
    <div className="gift-form">
      <DrawerTitle className="gift-form-title">Гостевой доступ</DrawerTitle>
      <DrawerDescription className="gift-form-subtitle">{preview ? 'Гости увидят только подарки и их фото. Личную ссылку может принять один человек. Общую можно отправить в чат близких. У каждого будет своя бронь.' : 'Гость увидит только вишлист и сможет бронировать подарки. Ссылка закрепится за первым, кто примет её в MAX. Отправьте её одному человеку в личном чате.'}</DrawerDescription>
      {url ? <>
        <label className="gift-field">
          <Typography as="span" variant="memoryCaption">{group ? 'Общая ссылка' : 'Ссылка для одного гостя'} · принять за 7 дней</Typography>
          <input onFocus={(event) => event.currentTarget.select()} readOnly type="text" value={url} />
        </label>
        <div className="gift-card-actions">
          {typeof navigator.share === 'function' ? <button className="gift-button gift-button--primary" onClick={() => void send(true)} type="button">
            <Typography as="span" variant="memoryButton">Поделиться</Typography>
          </button> : null}
          <button className="gift-button" onClick={() => void send(false)} type="button">
            <Typography as="span" variant="memoryButton">Скопировать</Typography>
          </button>
        </div>
      </> : username ? <><button className="gift-button gift-button--primary" disabled={busy || Boolean(confirmId)} onClick={() => void update('create')} type="button">
        <Typography as="span" variant="memoryButton">Создать ссылку на 7 дней</Typography>
      </button>
      {preview && <button className="gift-button" disabled={busy || Boolean(confirmId)} onClick={() => void update('circle')} type="button">
        <Typography as="span" variant="memoryButton">Общая ссылка на 7 дней</Typography>
      </button>}</> : <Typography as="p" variant="memoryCaption">Ссылки MAX пока недоступны.</Typography>}
      {notice ? <Typography as="p" className="gifts-notice" role="status" variant="memoryCaption">{notice}</Typography> : null}
      <button className="gift-button" disabled={busy} onClick={() => void update('load')} type="button">
        <Typography as="span" variant="memoryButton">{busy ? 'Обновляем…' : loaded ? 'Обновить список гостей' : 'Гости и приглашения'}</Typography>
      </button>
      {loaded && shares.length === 0 ? <Typography as="p" tone="muted" variant="memoryCaption">Гостей и приглашений пока нет.</Typography> : null}
      {loaded ? shares.map((share) => (
        <div className="gift-card" key={share.id}>
          <Typography as="p" className="gift-card-status" variant="memoryBodyMedium">{share.name ?? 'Приглашение не принято'}</Typography>
          <Typography as="p" tone="muted" variant="memoryCaption">{new Date(share.createdAt).toLocaleString('ru-RU')}</Typography>
          {confirmId === share.id ? <>
            <Typography as="p" variant="memoryCaption">{share.group ? 'Отключить общую ссылку и снять все брони по ней?' : 'Закрыть доступ? Ссылка перестанет работать, брони гостя освободятся.'}</Typography>
            <div className="gift-card-actions">
              <button className="gift-button gift-button--danger" disabled={busy} onClick={() => void update('revoke')} type="button">
                <Typography as="span" variant="memoryButton">Закрыть доступ</Typography>
              </button>
              <button className="gift-button" disabled={busy} onClick={() => setConfirmId(null)} type="button">
                <Typography as="span" variant="memoryButton">Отмена</Typography>
              </button>
            </div>
          </> : <button className="gift-button" disabled={busy} onClick={() => setConfirmId(share.id)} type="button">
            <Typography as="span" variant="memoryButton">{share.name ? 'Отозвать доступ' : 'Отозвать ссылку'}</Typography>
          </button>}
        </div>
      )) : null}
      <button className="gift-button" disabled={busy} onClick={onClose} type="button">
        <Typography as="span" variant="memoryButton">Готово</Typography>
      </button>
    </div>
  </MemolyBottomSheet>
}
