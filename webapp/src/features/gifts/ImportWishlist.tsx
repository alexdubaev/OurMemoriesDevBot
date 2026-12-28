import { useEffect, useRef, useState } from 'react'
import type { FreeList } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import { uploadFamilyPhoto } from '@/features/family'
import type { AuthenticatedTransport } from '@/platform/api'
import { freeList } from './free-list-api'
import { createGift } from './api'
import { fetchGiftFallbackIcon } from './fallback-photo'

export function ImportWishlist({ familyId, child, existing, transport, refresh }: {
  familyId: string; child: { id: string; name: string }; existing: string[]
  transport: AuthenticatedTransport; refresh: () => Promise<unknown>
}) {
  const [list, setList] = useState<FreeList | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const attempts = useRef(new Map<string, { key: string; media?: string }>())
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    let live = true
    void freeList({ action: 'open' }).then(data => { if (live) setList(data) }).catch(() => undefined)
    return () => { live = false; controller.current?.abort() }
  }, [])
  if (!list?.items.length) return <a className="wish-enter" href="/api/v1/auth/preview?wishlist"><Typography as="span" variant="memoryButton">Создать вишлист без регистрации</Typography></a>
  const missing = list.items.filter(item => !existing.includes(item.url))
  async function copy() {
    const abort = new AbortController()
    controller.current = abort
    setBusy(true)
    setNotice('')
    try {
      const current = await freeList({ action: 'open' })
      if (!current || !list || current.link !== list.link || current.version !== list.version) {
        setList(current)
        setNotice('Список изменился. Проверьте его и повторите.')
        return
      }
      for (const item of missing) {
        abort.signal.throwIfAborted()
        const image = item.photo ? new File([Uint8Array.from(atob(item.photo), c => c.charCodeAt(0))], 'gift.webp', { type: 'image/webp' })
          : await fetchGiftFallbackIcon(abort.signal, 'v2')
        const attempt = attempts.current.get(item.id) ?? { key: crypto.randomUUID() }
        attempts.current.set(item.id, attempt)
        const { key } = attempt
        const media = attempt.media ?? await uploadFamilyPhoto(transport, familyId, image, 'image/webp', 'gift', abort.signal, undefined, key)
        attempt.media = media
        await createGift(transport, familyId, {
          title: item.title, url: item.url, ...(item.price ? { price: item.price } : {}), childId: child.id, photoMediaId: media,
        }, key, abort.signal)
      }
      setNotice('Подарки добавлены в семейный список.')
    } catch { setNotice('Не всё удалось перенести. Проверьте список и повторите.') }
    finally { setConfirm(false); setBusy(false); if (!abort.signal.aborted) await refresh() }
  }
  return <section className="gift-form">
    {notice && <Typography as="p" variant="memoryCaption" role="status">{notice}</Typography>}
    {confirm ? <>
      <Typography as="p" variant="memoryBody">Скопировать подарки из «{list.title}» в список «{child.name}»? Новых подарков — {missing.length}. Брони не переносятся.</Typography>
      <button className="gift-button gift-button--primary" disabled={busy} onClick={() => void copy()}><Typography as="span" variant="memoryButton">{busy ? 'Добавляем…' : 'Скопировать подарки'}</Typography></button>
      <button className="gift-button" disabled={busy} onClick={() => setConfirm(false)}><Typography as="span" variant="memoryButton">Отмена</Typography></button>
    </> : missing.length ? <button className="gift-button" onClick={() => setConfirm(true)}><Typography as="span" variant="memoryButton">Из бесплатного списка</Typography></button> : null}
    <a className="wish-enter" href="/api/v1/auth/preview?wishlist"><Typography as="span" variant="memoryButton">Открыть бесплатный список</Typography></a>
  </section>
}
