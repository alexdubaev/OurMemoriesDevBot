import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Typography as Text } from '@/components/typography'
import { MemolyBottomSheet } from '@/components/MemolyBottomSheet'
import { DrawerDescription, DrawerTitle } from '@/components/ui/drawer'
import { loadFeed } from '@/features/feed/api'
import { usePrivateImageResource } from '@/platform/media/use-private-image-url'
import type { FamilySource } from './event-api'
import { Button } from './EventControls'

type Photo = { id: string; preview: string; path: string }

function PhotoChoice({ source, photo, choose, index }: {
  source: FamilySource; photo: Photo; choose: () => void; index: number
}) {
  const resource = usePrivateImageResource(source.accountId, photo.preview, source.transport, true, undefined, source.scopeKey)
  return <button type="button" disabled={!resource.url} onClick={choose} aria-label={'Снимок ' + (index + 1)}>
    {resource.url ? <img src={resource.url} alt=""/> : <Text variant="memoryCaption">{resource.status === 'error' ? 'Недоступно' : 'Загрузка…'}</Text>}
  </button>
}

export function FamilyPhotoPicker({ source, finish }: { source: FamilySource; finish: (photo: Blob | null) => void }) {
  const [images, setImages] = useState<Photo[]>([])
  const [cursor, setCursor] = useState<string | null>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const abort = useRef<AbortController | null>(null)
  async function open(path?: string) {
    if (abort.current) return
    const controller = new AbortController()
    abort.current = controller
    const { signal } = controller
    setBusy(true)
    setProblem('')
    try {
      if (path) {
        const response = await source.transport.raw(path, { signal, headers: { 'X-Private-Media-Purpose': 'image' } })
        if (!response.ok) throw response
        const blob = await response.blob()
        if (!signal.aborted) finish(blob)
      } else {
        const result = await loadFeed(source.transport, source.familyId, 'all', cursor, signal)
        if (signal.aborted) return
        const photos = result.items.flatMap(memory => memory.attachments.flatMap(item => {
          if (item.source !== 'private_storage' || item.kind !== 'photo') return []
          const preview = item.previewPath ?? item.displayPath
          return preview ? [{ id: item.id, preview, path: item.displayPath ?? preview }] : []
        }))
        setImages(prev => [...new Map([...prev, ...photos].map(photo => [photo.id, photo])).values()])
        setCursor(result.nextCursor)
      }
    } catch {
      if (!signal.aborted) setProblem('Не удалось открыть снимки. Проверьте доступ и соединение.')
    } finally {
      if (abort.current === controller) { abort.current = null; setBusy(false) }
    }
  }
  const loadFirst = useEffectEvent(() => open())
  useEffect(() => {
    const frame = requestAnimationFrame(() => void loadFirst())
    return () => { cancelAnimationFrame(frame); abort.current?.abort(); abort.current = null }
  }, [])
  return <MemolyBottomSheet open onOpenChange={show => { if (!show) finish(null) }}>
    <div className="gift-form">
      <DrawerTitle className="gift-form-title">Снимки семьи</DrawerTitle>
      <DrawerDescription className="gift-form-subtitle">Выберите фото из ленты. Кадр и разрешение на показ можно изменить перед публикацией.</DrawerDescription>
      <div className="wish-photos">{images.map((photo, index) =>
        <PhotoChoice key={photo.id} source={source} photo={photo} index={index} choose={() => void open(photo.path)}/>)}</div>
      {busy && <Text variant="memoryBody">Открываем снимки…</Text>}
      {problem && <Text variant="memoryBody" role="alert">{problem}</Text>}
      {!problem && !busy && !images.length && <Text variant="memoryBody">{cursor ? 'Среди последних записей нет фото.' : 'В ленте пока нет доступных снимков.'}</Text>}
      {cursor !== null && <Button disabled={busy} onClick={() => void open()}>{problem ? 'Повторить' : 'Более ранние снимки'}</Button>}
      <Button onClick={() => finish(null)}>Отмена</Button>
    </div>
  </MemolyBottomSheet>
}
