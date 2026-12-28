import { useRef, useState } from 'react'

import { MemolyBottomSheet } from '@/components/MemolyBottomSheet'
import { Typography as Text } from '@/components/typography'
import { DrawerDescription, DrawerTitle } from '@/components/ui/drawer'
import type { AuthenticatedTransport } from '@/platform/api'
import { familyPath, isTestApp } from '@/platform/app-routes'
import { createMaxGiftLink } from '@/platform/max/host-bridge'

import { createGiftShare, loadGiftShares, revokeGiftShare } from './api'

type SharingProps = {
  childId: string
  familyId: string
  onRevoke: () => void
  transport: AuthenticatedTransport
}

type Step = 'link' | 'confirm' | 'closed'

export function GiftSharing({ childId, familyId, onRevoke, transport }: SharingProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [step, setStep] = useState<Step | null>(null)
  const [url, setUrl] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<string[]>([])

  function close() {
    if (busy) return
    setStep(null)
    setUrl('')
    setNotice('')
    setPending([])
  }

  async function prepare() {
    if (busy) return
    setStep('link')
    setNotice('')
    setBusy(true)
    try {
      const { token } = await createGiftShare(transport, familyId, childId)
      const link = isTestApp
        ? location.origin + familyPath + '#gift=' + token
        : createMaxGiftLink(token, import.meta.env.VITE_MAX_BOT_USERNAME)
      if (!link) throw new Error('Invalid link')
      setUrl(link)
    } catch {
      setNotice('Не удалось получить ссылку. Проверьте соединение и попробуйте ещё раз.')
    } finally { setBusy(false) }
  }

  async function send(share: boolean) {
    setNotice('')
    try {
      if (share) await navigator.share({ url })
      else {
        await navigator.clipboard.writeText(url)
        setNotice('Ссылка скопирована.')
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      setNotice('Нажмите на ссылку и скопируйте её вручную.')
    }
  }

  async function confirmClose() {
    setBusy(true)
    setNotice('')
    try {
      // Take a child-scoped snapshot before confirmation. Include legacy invitations,
      // but never revoke a new link created on another device after the prompt.
      const { shares } = await loadGiftShares(transport, familyId, undefined, childId)
      setPending(shares.map(share => share.id))
      if (shares.length) setStep('confirm')
      else { setUrl(''); setStep('closed') }
    } catch {
      setNotice('Не удалось проверить доступ. Попробуйте ещё раз.')
    } finally { setBusy(false) }
  }

  async function revoke() {
    setBusy(true)
    setNotice('')
    setUrl('')
    try {
      for (const id of pending) await revokeGiftShare(transport, familyId, id)
      setStep('closed')
    } catch {
      setStep('link')
      setNotice('Не удалось закрыть доступ по всем ссылкам. Нажмите «Закрыть доступ» ещё раз.')
    } finally {
      setPending([])
      setBusy(false)
      onRevoke()
    }
  }

  const nativeShare = typeof navigator.share === 'function'
  return <>
    <button className="gift-button gift-share-entry" onClick={() => void prepare()} type="button" ref={trigger}>
      <Text as="span" variant="memoryButton">Поделиться вишлистом</Text>
    </button>
    {step && <MemolyBottomSheet returnFocusRef={trigger} dismissible={!busy} onOpenChange={open => { if (!open) close() }} open>
      <div className="gift-form">
        <DrawerTitle className="gift-form-title">
          {step === 'confirm' ? 'Закрыть доступ?' : step === 'closed' ? 'Доступ закрыт' : 'Ссылка на вишлист'}
        </DrawerTitle>
        <DrawerDescription className="gift-form-subtitle">
          {step === 'confirm' ? 'Все ссылки на этот вишлист перестанут работать. Гостевые брони освободятся. Приглашения на события сохранятся.'
            : step === 'closed' ? 'Гостевые брони сняты. Чтобы получить новую ссылку, снова нажмите «Поделиться вишлистом».'
              : 'Отправьте ссылку близким. В MAX они увидят подарки и их фото и смогут выбрать, что подарить.'}
        </DrawerDescription>
        {step === 'link' && <>
          {url ? <>
            <label className="gift-field">
              <Text as="span" variant="memoryCaption">Общая ссылка</Text>
              <input onFocus={event => event.currentTarget.select()} readOnly type="text" value={url} />
            </label>
            {nativeShare && <button className="gift-button gift-button--primary" disabled={busy} onClick={() => void send(true)} type="button">
              <Text as="span" variant="memoryButton">Отправить</Text>
            </button>}
            <button className={nativeShare ? 'gift-button' : 'gift-button gift-button--primary'} disabled={busy} onClick={() => void send(false)} type="button">
              <Text as="span" variant="memoryButton">Скопировать ссылку</Text>
            </button>
          </> : busy ? <Text as="p" variant="memoryCaption" role="status">Готовим ссылку…</Text> :
            <button className="gift-button" onClick={() => void prepare()} type="button">
              <Text as="span" variant="memoryButton">Получить ссылку</Text>
            </button>}
          {notice && <Text as="p" variant="memoryCaption" role="status">{notice}</Text>}
          <button className="gift-button" disabled={busy} onClick={() => void confirmClose()} type="button">
            <Text as="span" variant="memoryButton">Закрыть доступ</Text>
          </button>
        </>}
        {step === 'confirm' ? <>
          <button className="gift-button gift-button--danger" disabled={busy} onClick={() => void revoke()} type="button">
            <Text as="span" variant="memoryButton">Закрыть и снять брони</Text>
          </button>
          <button className="gift-button" disabled={busy} onClick={() => { setStep('link'); setPending([]) }} type="button">
            <Text as="span" variant="memoryButton">Отмена</Text>
          </button>
        </> : <button className="gift-button" disabled={busy} onClick={close} type="button">
          <Text as="span" variant="memoryButton">Готово</Text>
        </button>}
      </div>
    </MemolyBottomSheet>}
  </>
}
