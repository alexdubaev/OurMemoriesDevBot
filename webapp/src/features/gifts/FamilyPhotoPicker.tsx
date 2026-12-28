import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { AlbumDto, AlbumEntryDto } from '@web-app-demo/contracts'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import type { PhotoLibraryProps } from '@/features/postcards'
import { albumsApi, type AlbumsApi } from '@/features/albums'
import { usePrivateImageResource } from '@/platform/media/use-private-image-url'
import type { FamilySource } from './event-api'

type Source = AlbumEntryDto['sources'][number]
type Photo = { id: string; preview: string; path: string }
type Collection = AlbumDto | 'feed'

function photo(item?: Source | null): Photo[] {
  const attachment = item?.attachment
  if (!item?.available || item.kind !== 'photo' || attachment?.source !== 'private_storage' || attachment.kind !== 'photo') return []
  const preview = attachment.previewPath ?? attachment.displayPath
  return preview ? [{ id: attachment.id, preview, path: attachment.displayPath ?? preview }] : []
}

// A year album omits each month's cover from the paged photos. Keep it exactly once.
function albumReader(collection: Collection) {
  let cursor: string | undefined
  let entries: AlbumEntryDto[] = []
  let sourceCursor: string | undefined
  let hasEntries = true
  return async (api: AlbumsApi, signal: AbortSignal) => {
    if (collection === 'feed') {
      const page = await api.picker('photo', cursor)
      cursor = page.nextCursor ?? undefined
      return { images: page.items.flatMap(item => item.sources.flatMap(photo)), more: !!cursor }
    }
    const images: Photo[] = []
    if (!entries.length && hasEntries) {
      const page = await api.entries(collection.id, cursor, undefined, undefined, collection.kind === 'year')
      cursor = page.nextCursor ?? undefined
      hasEntries = !!cursor
      entries = page.items.filter(entry => entry.month?.photoCount ?? entry.collection?.photoCount ?? entry.sourceCount)
    }
    while (entries.length && images.length < 24) {
      const entry = entries[0]
      const summary = entry.month ?? entry.collection
      const cover = photo(summary?.cover)
      if (!sourceCursor && (summary ? summary.photoCount === cover.length : entry.sources.length >= entry.sourceCount)) {
        images.push(...(summary ? cover : entry.sources.flatMap(photo)))
        entries.shift()
        continue
      }
      if (images.length) break
      const page = await api.monthSources(collection.id, entry.id, 'photo', sourceCursor, signal)
      if (entry.month && !sourceCursor) images.push(...cover)
      images.push(...page.items.flatMap(photo))
      sourceCursor = page.nextCursor ?? undefined
      if (!sourceCursor) entries.shift()
      break
    }
    return { images, more: hasEntries || !!entries.length }
  }
}

function PhotoChoice({ source, image, choose, index }: {
  source: FamilySource; image: Photo; choose: () => void; index: number
}) {
  const resource = usePrivateImageResource(source.accountId, image.preview, source.transport, true, undefined, source.scopeKey)
  return <button type="button" disabled={!resource.url} onClick={choose} aria-label={'Снимок ' + (index + 1)}>
    {resource.url ? <img src={resource.url} alt=""/> : <Text variant="memoryCaption">{resource.status === 'error' ? 'Недоступно' : 'Загрузка…'}</Text>}
  </button>
}

function Cover({ album, source }: { album: AlbumDto; source: FamilySource }) {
  const preview = photo(album.cover)[0]?.preview
  const resource = usePrivateImageResource(source.accountId, preview ?? null, source.transport, !!preview, undefined, source.scopeKey)
  return resource.url ? <img src={resource.url} alt=""/> : <WebpIcon name="photo" decorative/>
}

export function FamilyPhotoPicker({ source, finish, navigate, active }: PhotoLibraryProps & { source: FamilySource }) {
  const [albums, setAlbums] = useState<AlbumDto[]>([])
  const [collection, setCollection] = useState<Collection>()
  const [images, setImages] = useState<Photo[]>([])
  const [cursor, setCursor] = useState<string | null>()
  const [more, setMore] = useState(true)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const abort = useRef<AbortController | null>(null)
  const read = useRef<ReturnType<typeof albumReader> | null>(null)
  const gallery = useRef<HTMLDivElement>(null)
  const origin = useRef<HTMLButtonElement | null>(null)
  async function open(path?: string) {
    if (abort.current) return
    const controller = new AbortController()
    abort.current = controller
    const { signal } = controller
    setBusy(true)
    setProblem('')
    try {
      const api = albumsApi(source.transport, source.familyId, signal, () => {
        if (!signal.aborted) { setAlbums([]); setImages([]); setCursor(undefined); read.current = null }
      })
      if (path) {
        const response = await source.transport.raw(path, { signal, headers: { 'X-Private-Media-Purpose': 'image' } })
        if (!response.ok) throw response
        const blob = await response.blob()
        if (!signal.aborted) finish(blob)
      } else if (collection) {
        read.current ??= albumReader(collection)
        const page = await read.current(api, signal)
        if (signal.aborted) return
        setImages(prev => [...new Map([...prev, ...page.images].map(image => [image.id, image])).values()])
        setMore(page.more)
      } else {
        const page = await api.list('all', cursor ?? undefined)
        if (signal.aborted) return
        setAlbums(prev => [...prev, ...page.items])
        setCursor(page.nextCursor)
      }
    } catch {
      if (!signal.aborted) setProblem('Не удалось открыть снимки. Проверьте доступ и соединение.')
    } finally {
      if (abort.current === controller) { abort.current = null; setBusy(false) }
    }
  }
  useEffect(() => {
    if (!active && abort.current) {
      abort.current.abort()
      abort.current = null
      setBusy(false)
    }
  }, [active])
  const loadFirst = useEffectEvent(() => {
    if (!active) return
    if (!collection) origin.current?.focus()
    if (collection || cursor === undefined) void open()
    gallery.current?.focus()
  })
  useEffect(() => {
    const frame = requestAnimationFrame(() => loadFirst())
    return () => { cancelAnimationFrame(frame); abort.current?.abort(); abort.current = null }
  }, [collection])
  function show(next?: Collection, trigger?: HTMLButtonElement) {
    if (trigger) origin.current = trigger
    abort.current?.abort()
    abort.current = null
    read.current = null
    setBusy(false)
    setImages([])
    setMore(true)
    setProblem('')
    setCollection(next)
    navigate(next ? { title: next === 'feed' ? 'Из ленты' : next.title, back: () => show() } : undefined)
  }
  return <div className="wish-library">
    {collection && <div className="wish-photos" ref={gallery} tabIndex={-1}>{images.map((image, index) =>
        <PhotoChoice key={image.id} source={source} image={image} index={index} choose={() => void open(image.path)}/>)}</div>}
    <div hidden={!!collection} className="wish-library-menu">
      <button className="wish-album" type="button" onClick={e => show('feed', e.currentTarget)}>
        <WebpIcon name="home" decorative/><Text variant="memoryBodyMedium">Из ленты</Text><WebpIcon name="chevron" decorative size={16}/>
      </button>
      <Text as="h3" variant="memoryEmptyTitle">Семейные альбомы</Text>
      {albums.map(album => <button key={album.id} type="button" className="wish-album" onClick={e => show(album, e.currentTarget)}>
        <Cover album={album} source={source}/><Text variant="memoryBodyMedium">{album.title}</Text><WebpIcon name="chevron" decorative size={16}/>
      </button>)}
    </div>
    {busy && <Text variant="memoryBody" role="status">Открываем снимки…</Text>}
    {problem && <Text variant="memoryBody" role="alert">{problem}</Text>}
    {!problem && !busy && (collection ? !images.length : !albums.length && cursor === null) && <Text variant="memoryBody">
      {collection ? 'Здесь пока нет доступных снимков.' : 'У семьи пока нет альбомов.'}
    </Text>}
    {!busy && (collection ? more : !!cursor || problem) && <button type="button" onClick={() => void open()}>
      <Text variant="memoryButton">{problem ? 'Повторить' : collection ? 'Ещё фотографии' : 'Ещё альбомы'}</Text>
    </button>}
  </div>
}
