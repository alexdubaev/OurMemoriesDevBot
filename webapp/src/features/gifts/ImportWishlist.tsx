import { useEffect, useRef, useState } from 'react'
import type { FreeList } from '@web-app-demo/contracts'
import { Typography as Text } from '@/components/typography'
import { uploadFamilyPhoto } from '@/features/family'
import { wishlistPath } from '@/platform/app-routes'
import { freeList } from './free-list-api'
import { createGift } from './api'
import { fetchGiftFallbackIcon } from './fallback-photo'
import { manage, money, type FamilySource, type GiftItem } from './event-api'
import { Button } from './EventControls'

type Preview = { list: FreeList; missing: GiftItem[]; commitments: GiftItem[] }

async function collect(source: FamilySource | undefined, signal: AbortSignal) {
  let cursor: string | undefined
  const items = new Map<string, GiftItem>()
  do {
    const page = await manage(source, { action: 'open', limit: 100, cursor }, signal)
    for (const gift of page.gifts) items.set(gift.id, gift)
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return [...items.values()]
}

export function ImportWishlist({ source, name, refresh }: {
  source: FamilySource; name: string; refresh: () => Promise<unknown>
}) {
  const { transport, familyId, childId } = source
  const [present, setPresent] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const attempts = useRef(new Map<string, { key: string; media?: string }>())
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    let live = true
    void freeList({ action: 'open', limit: 1 }).then(data => { if (live) setPresent(!!data?.items.length) })
      .catch(() => { if (live) setNotice('Не удалось проверить бесплатный список.') })
    return () => { live = false; controller.current?.abort() }
  }, [])

  async function transfer() {
    if (controller.current) return
    const abort = new AbortController()
    controller.current = abort
    setBusy(true)
    setNotice('')
    try {
      const current = await freeList({ action: 'open', limit: 1 })
      if (!current?.link) throw Error()
      if (!preview) {
        const [family, free] = await Promise.all([collect(source, abort.signal), collect(undefined, abort.signal)])
        if (free.some(item => item.version !== current.version)) throw Error()
        const existing = new Set(family.map(item => item.url))
        setPreview({ list: current, missing: free.filter(item => !existing.has(item.url)),
          commitments: free.filter(item => item.status !== 'free') })
        return
      }
      if (current.link !== preview.list.link || current.version !== preview.list.version) {
        setNotice('Список изменился. Проверьте его и повторите.')
        return
      }
      for (const [index, item] of preview.missing.entries()) {
        abort.signal.throwIfAborted()
        setNotice('Переносим ' + (index + 1) + ' из ' + preview.missing.length)
        const image = item.freePhoto ? new File([Uint8Array.from(atob(item.freePhoto), c => c.charCodeAt(0))], 'gift.webp', { type: 'image/webp' })
          : await fetchGiftFallbackIcon(abort.signal)
        const identity = item.id + ':' + current.version
        const attempt = attempts.current.get(identity) ?? { key: crypto.randomUUID() }
        attempts.current.set(identity, attempt)
        const { key } = attempt
        const media = attempt.media ?? await uploadFamilyPhoto(transport, familyId, image, 'image/webp', 'gift', abort.signal, undefined, key)
        attempt.media = media
        await createGift(transport, familyId, {
          title: item.title, url: item.url, ...(item.price ? { price: item.price } : {}), childId, photoMediaId: media,
          priority: item.basePriority, transfer: { id: item.id, version: current.version, confirmed: true },
        }, key, abort.signal)
      }
      setNotice('Подарки добавлены в семейный список.')
    } catch { setNotice('Не удалось завершить перенос. Проверьте списки и повторите.') }
    finally {
      controller.current = null
      setBusy(false)
      if (preview && !abort.signal.aborted) { setPreview(undefined); await refresh() }
    }
  }
  if (!present && !preview && !notice) return null
  return <section className="wish-fields">
    {notice && <Text variant="memoryCaption" role="status">{notice}</Text>}
    {preview ? <>
      <Text variant="memoryBody">Скопировать подарки из «{preview.list.title}» в список «{name}»? Новых подарков — {preview.missing.length}.</Text>
      <Text variant="memoryBody">Брони и обещанные доли останутся в бесплатном списке. В семье появятся отдельные желания.</Text>
      {preview.commitments.map(item => <Text key={item.id} variant="memoryCaption">
        {item.title} · {item.pledges.map(p => p.name + ' — ' + (p.amount ? money(p.amount) : 'весь подарок')).join(', ') || 'Забронировано'}
      </Text>)}
      <Button kind="primary" disabled={busy || !preview.missing.length} onClick={() => void transfer()}>{busy ? 'Добавляем…' : 'Скопировать подарки'}</Button>
      <Button disabled={busy} onClick={() => setPreview(undefined)}>Отмена</Button>
    </> : present && <Button disabled={busy} onClick={() => void transfer()}>Из бесплатного списка</Button>}
    {present && <a className="wish-enter" href={wishlistPath}><Text variant="memoryButton">Открыть бесплатный список</Text></a>}
  </section>
}
