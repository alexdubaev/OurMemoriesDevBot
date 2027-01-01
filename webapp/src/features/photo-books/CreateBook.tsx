import { Typography } from '@/components/typography'
import { useState, useLayoutEffect, useEffect, useRef, type RefCallback } from 'react'
import { photoBookLayout } from '@web-app-demo/contracts'
import type { AlbumDto, PhotoBook, PhotoBookAuthor, PhotoBookChoice, PhotoBookPage, PhotoBookSelection, PhotoBookSource } from '@web-app-demo/contracts'
import { Button } from '@/components/ui/button'
import { ApiRequestError } from '@/platform/api'
import { BookImage } from './BookImage'
import { BookFormat } from './BookFormat'
import { fiveMonths, useLibrary } from './scope'
import { affectedPages, eventDate, photoIds, retainedEdits, selectionDelta, toggleIds } from './selection'
import { artifact } from './api'
import { DraftPage } from './DraftPage'
import { bookFonts, previewPlan, type Format } from './preview'

type Props = {
  start: PhotoBookSource | null; close: () => void; done: (value: PhotoBook) => void; back: RefCallback<() => void>
  current?: PhotoBookAuthor; unavailable?: () => void
}

function Albums({ choose }: { choose: (album: AlbumDto) => void }) {
  const { api } = useLibrary()
  const [albums, setAlbums] = useState<AlbumDto[]>()
  const [cursor, setCursor] = useState<string | null>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let alive = true
    void api.albums(cursor ?? undefined).then(page => {
      if (!alive) return
      setAlbums(old => [...(old ?? []), ...page.items])
      setFailed(false)
      if (page.nextCursor) setCursor(page.nextCursor)
    }, () => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [api, cursor, retry])
  return <div className="book-list">
    {albums?.map(album => <Button variant="secondary" key={album.id} onClick={() => choose(album)}>{album.title}</Button>)}
    {failed ? <Button onClick={() => setRetry(n => n + 1)}>Повторить</Button> : albums?.length === 0 ? <Typography as="span">Пока нет альбомов</Typography> : null}
  </div>
}

function Period({ source, change }: { source: Extract<PhotoBookSource, { source: 'feed' }>; change: (value: PhotoBookSource) => void }) {
  const { profiles, timezone } = useLibrary()
  const { from, to, childIds } = source
  const preset = fiveMonths(timezone)
  return <>
    <div className="book-row">
      <Button variant="secondary" aria-pressed={from === preset.from && to === preset.to} onClick={() => change({ ...source, ...preset })}>5 месяцев</Button>
      <details className="book-filters">
        <summary><Typography as="span" variant="memoryBodyMedium">{profiles.filter(p => childIds.includes(p.id)).map(p => p.name).join(', ') || 'Вся семья'}</Typography></summary>
        <div className="book-list">
          <Button variant="ghost" aria-pressed={!childIds.length} onClick={() => change({ ...source, childIds: [], includeUntagged: false })}>Вся семья</Button>
          {profiles.map(child => <label key={child.id}><input type="checkbox" checked={childIds.includes(child.id)} onChange={event => {
            const ids = [...toggleIds(new Set(childIds), [child.id], event.target.checked)]
            change({ ...source, childIds: ids, includeUntagged: !!ids.length && source.includeUntagged })
          }} /><Typography as="span" variant="memoryBodyMedium">{child.name}</Typography></label>)}
          {childIds.length ? <label><input type="checkbox" checked={source.includeUntagged} onChange={e => change({ ...source, includeUntagged: e.target.checked })} /><Typography as="span" variant="memoryBodyMedium">Включить без отметок</Typography></label> : null}
        </div>
      </details>
    </div>
    <div className="book-dates">
      <input type="date" aria-label="Начало периода" value={from} max={to} onChange={e => change({ ...source, from: e.target.value })} />
      <input type="date" aria-label="Конец периода" value={to} min={from} onChange={e => change({ ...source, to: e.target.value })} />
    </div>
    {(!from || !to || from > to) ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Проверьте даты</Typography></div> : null}
  </>
}

function Picker({ selection, excluded, exclude, text, includeText, image }: {
  selection: PhotoBookSelection; excluded: Set<string>; exclude: (value: Set<string>) => void
  text: Set<string>; includeText: (value: Set<string>) => void; image: (id: string) => string
}) {
  const ids = photoIds(selection.chapters)
  const toggle = (group: string[]) => exclude(toggleIds(excluded, group, group.every(id => !excluded.has(id))))
  return <div className="book-list">
    <div className="book-row">
      <Button variant="link" onClick={() => exclude(toggleIds(excluded, ids, false))}>Выбрать всё</Button>
      <Button variant="ghost" onClick={() => { exclude(toggleIds(excluded, ids, true)); includeText(new Set()) }}>Снять выбор</Button>
    </div>
    {selection.chapters.map(chapter => {
      const group = photoIds([chapter])
      return <section key={chapter.id} className="book-group">
        {chapter.textOnly ? <label><input type="checkbox" checked={text.has(chapter.id)} onChange={e => includeText(toggleIds(text, [chapter.id], e.target.checked))} />
          <Typography as="span" variant="memoryBodyMedium">{chapter.title} · Включить страницу с текстом</Typography></label> :
          chapter.title ? <Button variant="ghost" aria-pressed={group.every(id => !excluded.has(id))} onClick={() => toggle(group)}>{chapter.title}</Button> : null}
        {chapter.stories.map(story => {
          const photos = story.photos.map(photo => photo.id)
          return <div key={story.id} className="book-list">
            <label><input type="checkbox" checked={photos.every(id => !excluded.has(id))} onChange={() => toggle(photos)} />
              <Typography as="span" variant="memoryBodyMedium">{[eventDate(story.date ?? chapter.date), story.text?.slice(0, 100)].filter(Boolean).join(' · ') || 'Все фото истории'}</Typography></label>
            <div className="book-grid">
              {story.photos.map((photo, index) => <button key={photo.id} type="button" aria-label={`Фото ${index + 1}${photo.repeat ? ', повтор' : ''}`}
                aria-pressed={!excluded.has(photo.id)} onClick={() => toggle([photo.id])}>
                <BookImage lazy path={image(photo.id)} /><Typography as="span" variant="memoryBodyMedium">{photo.repeat ? 'Повтор' : null}</Typography>
              </button>)}
            </div>
          </div>
        })}
      </section>
    })}
  </div>
}

export function CreateBook({ start, close, done, back, current, unavailable = close }: Props) {
  const { api, timezone } = useLibrary()
  const [source, setSource] = useState(start)
  const [format, setFormat] = useState<Format>(current?.content.edits.format ?? 'square')
  const trim = photoBookLayout.formats[format]
  const [albums, setAlbums] = useState(false)
  const [manual, setManual] = useState(false)
  const [split, setSplit] = useState(false)
  const [review, setReview] = useState<{ numbers: number[]; pages: PhotoBookPage[]; index: number }>()
  const [selection, setSelection] = useState<PhotoBookSelection>()
  const [excluded, exclude] = useState(() => new Set(current?.content.edits.removedIds))
  const [text, includeText] = useState(() => new Set(current?.content.chapters.filter(c => c.textOnly).map(c => c.id)))
  const [changes, setChanges] = useState('')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [initialIds] = useState(() => current ? photoIds(current.content.chapters) : undefined)
  const previous = useRef(initialIds)
  const known = useRef(new Set(initialIds))
  const selectionChange = useRef<'range' | 'refresh'>('refresh')
  const submissions = useRef(new Map<string, string>())
  const [completed, setCompleted] = useState<{ ids: string[]; book: PhotoBook }[]>([])
  const submitted = useRef(false)
  const top = useRef<HTMLDivElement>(null)
  function change(value: PhotoBookSource | null) {
    setReview(undefined)
    const sameSource = !!source && !!value && source.source === value.source &&
      (source.source !== 'album' || value.source === 'album' && source.albumId === value.albumId)
    if (sameSource) selectionChange.current = 'range'
    else {
      previous.current = undefined
      known.current = new Set()
      selectionChange.current = 'refresh'
      exclude(new Set())
      includeText(new Set())
    }
    setChanges('')
    setSelection(undefined); setError(''); setSource(value); setAlbums(false); setManual(false); setSplit(false)
  }
  function goBack() {
    if (review) setReview(undefined)
    else if (manual) setManual(false)
    else if (split) setSplit(false)
    else if (albums) setAlbums(false)
    else if (source && !start) change(null)
    else close()
  }
  useLayoutEffect(() => { back(goBack) })
  useLayoutEffect(() => { top.current?.scrollTo(0, 0) }, [manual, split, albums, review])
  useEffect(() => {
    if (!source || (source.source === 'feed' && (!source.from || !source.to || source.from > source.to))) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void api.select(source, controller.signal).then(result => {
        if (controller.signal.aborted) return
        const ids = photoIds(result.chapters)
        const old = previous.current
        if (old) {
          const { added, removed, exclude: excludedChanges } = selectionDelta(old, ids, known.current)
          setChanges(`Отбор обновлён. Новых фото — ${added.length}, вне отбора — ${removed.length}`)
          if (selectionChange.current === 'refresh') exclude(existing => toggleIds(existing, excludedChanges, true))
        }
        for (const id of ids) known.current.add(id)
        selectionChange.current = 'refresh'
        previous.current = ids
        setError('')
        setSelection(result)
      }, () => { if (!controller.signal.aborted) setError('Не удалось загрузить фото') })
    }, 140)
    return () => { clearTimeout(timer); controller.abort() }
  }, [api, source, retry, current])
  const selected = selection ? photoIds(selection.chapters).filter(id => !excluded.has(id)) : []
  const preferred = current?.content.edits.coverId
  const cover = preferred && selected.includes(preferred) ? preferred :
    selection?.coverId && selected.includes(selection.coverId) ? selection.coverId : selected[0]
  const style = photoBookLayout.styles[current?.content.theme ?? 'minimal']
  const image = (id: string) => `/selections/${selection!.selectionId}/photos/${encodeURIComponent(id)}`
  const textPages = selection?.chapters.filter(c => c.textOnly && text.has(c.id)).map(c => c.id) ?? []
  const proposed = current?.volumes?.map(volume => [
    ...volume.photoIds,
    ...volume.chapterIds.filter(id => textPages.includes(id)),
  ]) ?? []
  const composition = [...selected, ...textPages]
  const savedIds = new Set(completed.flatMap(volume => volume.ids))
  const remaining = composition.filter(id => !savedIds.has(id))
  const resuming = completed.length > 0
  const parts = resuming ? proposed.map(part => part.filter(id => remaining.includes(id))).filter(part => part.length) : proposed
  const unassigned = resuming && remaining.some(id => !parts.some(part => part.includes(id)))
  const large = resuming ? !unassigned && parts.length > 0 :
    parts.length > 1 && parts.flat().length === composition.length && parts.flat().every(id => composition.includes(id))
  function refresh() {
    selectionChange.current = 'refresh'
    setSplit(false)
    setSelection(undefined); setReview(undefined); setError(''); setRetry(n => n + 1)
  }

  async function submit() {
    if (!selection || submitted.current || !selected.length || unassigned || resuming && !split) return
    if (current && !split && !review) {
      const pages = (current.plan ?? previewPlan(current.content, null, new Map()))?.pages ?? []
      const numbers = affectedPages(current.content.edits, selection, composition, pages)
      if (numbers.length) {
        setReview({ pages, numbers, index: 0 })
        return
      }
    }
    const selectionId = selection.selectionId
    const choices: PhotoBookChoice[] = split || textPages.length ? (split ? parts : [composition]).map(selectedIds => ({ mode: 'explicit', selectionId, selectedIds })) :
      [{ mode: 'all', selectionId, excludedIds: photoIds(selection.chapters).filter(id => excluded.has(id)) }]
    submitted.current = true
    setBusy(true); setError('')
    try {
      let first: PhotoBook | undefined = completed[0]?.book
      for (const choice of choices) {
        const input = JSON.stringify({ choice, format })
        const key = submissions.current.get(input) ?? crypto.randomUUID()
        submissions.current.set(input, key)
        const result = current && !split ? await api.update(current.id, {
          choice, expectedRevision: current.revision, edits: retainedEdits(current.content.edits, selection, composition, current.content.chapters),
        }, key) : await api.create(choice, key, current && choice.mode === 'explicit' ? {
          theme: current.content.theme, settings: current.content.settings,
          edits: retainedEdits(current.content.edits, selection, choice.selectedIds, current.content.chapters),
        } : format === 'square' ? undefined : { edits: { format } })
        if (split && choice.mode === 'explicit') {
          const ids = [...choice.selectedIds]
          setCompleted(old => [...old, { ids, book: result }])
        }
        first ??= result
      }
      if (first) done(first)
    } catch (reason) {
      if (reason instanceof ApiRequestError && reason.status === 404) {
        setReview(undefined)
        setSelection(undefined); setError('Нужно обновить отбор')
      } else if (reason instanceof ApiRequestError && reason.status === 409 && reason.code === 'CONFLICT') {
        refresh()
      } else if (reason instanceof ApiRequestError && reason.status === 409 && reason.code === 'VERSION_CONFLICT') setError('Книгу изменили на другом устройстве')
      else setError('Не удалось сохранить')
    } finally { submitted.current = false; setBusy(false) }
  }
  async function reopen() {
    if (!current) return
    setBusy(true)
    try { done(await api.open(current.id)) }
    catch { setError('Книгу изменили на другом устройстве') }
    finally { setBusy(false) }
  }
  const recovery = error === 'Книгу изменили на другом устройстве' ? <Button variant="link" loading={busy} onClick={reopen}>Открыть актуальную книгу</Button> :
    <Button variant="link" onClick={refresh}>Обновить отбор</Button>
  if (review && current) {
    const number = review.numbers[review.index]!
    const page = review.pages[number]
    const file = current.pages[number]
    return <div className="book-panel book-create" ref={top}>
      <header className="book-bar">
        <Button variant="ghost" onClick={goBack}>Назад</Button>
        <Typography as="h1" variant="memoryScreen">Изменится состав книги</Typography>
      </header>
      <Typography as="span" variant="memoryBodyMedium">Некоторые правки не сохранятся, если убрать эти фото или главы.</Typography>
      {page ? <>
        <div className="book-small book-review" style={{ aspectRatio: page.width / page.height }}>{file ?
          <BookImage path={artifact(current.id, file)} alt={`Страница ${number + 1}`} onUnavailable={unavailable} /> :
          <DraftPage book={current} page={page} unavailable={unavailable} />}</div>
        <div className="book-row">
          {review.index > 0 ? <Button variant="ghost" onClick={() => setReview({ ...review, index: review.index - 1 })}>Предыдущая</Button> : null}
          <div role="status"><Typography as="span" variant="memoryBodyMedium">Страница {number + 1}</Typography></div>
          {review.index + 1 < review.numbers.length ? <Button variant="ghost" onClick={() => setReview({ ...review, index: review.index + 1 })}>Следующая</Button> : null}
        </div>
      </> : null}
      {error ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">{error + ' '}</Typography><>{recovery}</></div> : null}
      <Button variant="secondary" disabled={busy} onClick={() => { setReview(undefined); setManual(true) }}>Изменить выбор</Button>
      <Button variant="destructive" disabled={!!error} loading={busy} onClick={submit}>Обновить без этих правок</Button>
    </div>
  }
  return <div className="book-panel book-create" ref={top}>
    <header className="book-bar">
      <Button variant="ghost" onClick={goBack}>Назад</Button>
      <Typography as="h1" variant="memoryScreen">{manual ? 'Выбрать фото' : albums ? 'Из альбома' : current ? 'Проверить книгу' : 'Создать книгу'}</Typography>
    </header>
    {error ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">{error + ' '}</Typography><>{recovery}</></div> : null}
    {albums ? <Albums choose={album => change({ source: 'album', albumId: album.id, entryIds: [] })} /> : !source ?
      <div className="book-list book-sources">
        <Button variant="secondary" onClick={() => change({ source: 'feed', ...fiveMonths(timezone), childIds: [], includeUntagged: false })}>Из ленты</Button>
        <Button variant="secondary" onClick={() => setAlbums(true)}>Из альбома</Button>
      </div> : <>
      {!manual && !split && source.source === 'feed' ? <Period source={source} change={change} /> : null}
      {!manual && source.source === 'album' && source.entryIds.length ? <Button variant="link" onClick={() => change({ ...source, entryIds: [] })}>Весь альбом</Button> : null}
      {selection && changes ? <div role="status"><Typography as="span" variant="memoryBodyMedium">{changes}</Typography></div> : null}
      {!selection && !error && (source.source === 'album' || source.from && source.to && source.from <= source.to) ? <div role="status"><Typography as="span" variant="memoryBodyMedium">Выбираем фото…</Typography></div> : null}
      {selection && !selection.photoCount && resuming ? <Button onClick={() => done(completed[0]!.book)}>Завершить</Button> :
        selection && !selection.photoCount ? source.source === 'feed' ?
        <div role="status"><Typography as="span" variant="memoryBodyMedium">За эти даты нет фотографий </Typography><Button variant="link" onClick={() => top.current?.querySelector<HTMLInputElement>('input[type=date]')?.focus()}>Изменить даты</Button></div> :
        <Button variant="secondary" onClick={() => setAlbums(true)}>Выбрать другой альбом</Button> : null}
      {selection && selection.photoCount > 0 ? manual ? <>
        <Picker selection={selection} excluded={excluded} exclude={exclude} text={text} includeText={includeText} image={image} />
        <footer><Button onClick={() => setManual(false)}>Готово</Button></footer>
      </> : <>
        {cover && !split ? <>
          <button type="button" aria-label={current ? 'Проверить фото на обложке' : 'Выбрать фото'} className="book-proof" onClick={() => setManual(true)}
            style={{ aspectRatio: trim.width / trim.height, backgroundColor: style.paper, color: style.ink, fontFamily: bookFonts[style.font] }}>
            <BookImage path={image(cover)} onUnavailable={() => { setSelection(undefined); setError('Некоторые фото больше недоступны') }} />
            {current?.content.settings.title !== false ? <span><Typography as="span" variant="memoryBodyMedium">
              {current?.content.edits.title ?? (current?.content.datedTitle && !current.content.settings.dates ? 'Наши моменты' : selection.title)}
            </Typography></span> : null}
          </button>
          <button type="button" aria-label="Изменить выбор фотографий" className="book-strip" onClick={() => setManual(true)}>
            {selected.slice(0, 5).map(id => <BookImage key={id} path={image(id)} />)}
          </button>
        </> : null}
        {!current && !resuming ? <BookFormat value={format} change={setFormat} disabled={busy} /> : null}
        {resuming ? <div role="status"><Typography as="span" variant="memoryBodyMedium">Уже создано томов: {completed.length}. {unassigned ? 'Уберите фото вне предложенных томов.' : 'Проверьте оставшийся состав.'}</Typography></div> :
          large ? <div role="status"><Typography as="span" variant="memoryBodyMedium">Все фото не помещаются в одну книгу</Typography></div> : null}
        {split ? parts.map((part, i) => <details key={i}>
          <summary><Typography as="span" variant="memoryBodyMedium">Том {completed.length + i + 1} · {part.filter(id => selected.includes(id)).length} фото</Typography></summary>
          <div className="book-grid">{part.filter(id => selected.includes(id)).map(id => <BookImage lazy key={id} path={image(id)} />)}</div>
        </details>) : null}
        {!selected.length || current ? <Button variant="link" onClick={() => { setSplit(false); setManual(true) }}>Выбрать фото</Button> : null}
        <footer>
          {resuming && !remaining.length ? <Button onClick={() => done(completed[0]!.book)}>Завершить</Button> :
            unassigned ? null : resuming && !split ? <Button onClick={() => setSplit(true)}>Проверить оставшиеся тома</Button> :
            large && !split ? parts.length > 1 ? <Button onClick={() => setSplit(true)}>{parts.length === 2 ? 'Разделить на две' : `Разделить на ${parts.length} книг`}</Button> : null :
            <Button disabled={!selected.length} loading={busy} onClick={submit}>{split ? 'Собрать книги' : current ? 'Обновить состав' : 'Собрать книгу'}</Button>}
        </footer>
      </> : null}
    </>}
  </div>
}
