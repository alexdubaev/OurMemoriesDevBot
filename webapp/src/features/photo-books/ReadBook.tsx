import { Typography } from '@/components/typography'
import { useState, useLayoutEffect, useEffect, useMemo, useRef, useEffectEvent, type RefCallback } from 'react'
import { photoBookLayout, type PhotoBook, type PhotoBookJob } from '@web-app-demo/contracts'
import { Button } from '@/components/ui/button'
import { WebpIcon } from '@/components/WebpIcon'
import { ApiRequestError } from '@/platform/api'
import { artifact } from './api'
import { BookImage } from './BookImage'
import { CreateBook } from './CreateBook'
import { Editor } from './Editor'
import { previewPlan } from './preview'
import { Pages, type Target } from './Pages'
import { symbolTarget } from './warnings'
import { useLibrary } from './scope'
import { useBookAccess } from './useBookAccess'

type Panel = 'menu' | 'show' | 'hide' | 'remove' | 'history' | 'print' | 'check' | 'edit'
type Props = { initial: PhotoBook; fromShelf: boolean; confirmRemoval?: boolean; close: () => void; revoke: () => void; back: RefCallback<() => void> }

function working(job?: PhotoBookJob | null) { return job?.state === 'queued' || job?.state === 'running' }

function downloadName(title: string, kind: PhotoBookJob['kind']) {
  const clean = title.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]+/gu, ' ')
    .replace(/\s+/gu, ' ').replace(/^[. ]+|[. ]+$/gu, '').replace(/\.(pdf|zip)$/iu, '')
  // Leave room for the extension, without splitting a multibyte character.
  const { read } = new TextEncoder().encodeInto(clean, new Uint8Array(240))
  const stem = clean.slice(0, read).replace(/[. ]+$/u, '') || 'Фотокнига'
  const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/iu.test(stem)
  return (reserved ? '_' : '') + stem + (kind === 'pdf' ? '.pdf' : '.zip')
}

export function ReadBook({ initial, fromShelf, confirmRemoval, back, close, revoke }: Props) {
  const { api, familyName, full, timezone, host, recordOpen } = useLibrary()
  const [book, setBook] = useState(initial)
  const [enterStudio, setEnterStudio] = useState(fromShelf && !confirmRemoval)
  const [panel, setPanel] = useState<Panel | undefined>(confirmRemoval && full && initial.role === 'author' ? 'remove' : undefined)
  const [edition, setEdition] = useState<string>()
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState(initial.role === 'author' ? initial.lastPage : 0)
  const [editTarget, setEditTarget] = useState<Target>()
  const [exporting, setExporting] = useState<PhotoBookJob>()
  const [refresh, setRefresh] = useState(0)
  const key = useRef<{ token: string; scope: string } | null>(null)
  const alive = useRef(true)
  const download = useRef<AbortController | null>(null)
  const pending = useRef(0)
  const { id } = book
  const author = book.role === 'author' && full ? book : undefined
  const trim = author?.plan?.pages[0]
  const spine = author?.plan?.print.spine
  const job = exporting ?? author?.job
  const waiting = working(job)
  // A back without a photo can still have an obsolete interior or font.
  // Never update a published edition or save just because the book opened.
  const preview = useMemo(() => {
    const back = author?.plan?.pages.at(-1)
    if (edition || !author?.pages.length || !author.plan || back?.kind !== 'back') return null
    if (!back.frames.length && author.plan.engine === photoBookLayout.engine &&
      author.plan.fonts === photoBookLayout.fontVersion) return null
    return previewPlan(author.content, author.plan, new Map())
  }, [author, edition])
  const last = (preview?.pages.length ?? book.pages.length) - 1
  const index = Math.max(0, Math.min(page, last))
  const prepare = preview && (panel === 'print' || panel === 'show') ? panel : undefined
  const warnings = author?.warnings ?? author?.plan?.warnings ?? []
  const printWarnings = warnings.filter(w => w.code === 'low_ppi' || w.code === 'blocked_ppi')
  const symbolWarnings = !edition && !preview ? warnings.filter(w => w.code === 'unsupported') : []
  const studio = enterStudio && !panel && !!author && !edition && !!book.pages.length && !waiting && !busy &&
    !error && !symbolWarnings.length && job?.state !== 'failed' && job?.state !== 'stale'
  const [retry, setRetry] = useState<(() => void) | null>(null)

  useLayoutEffect(() => { if (!confirmRemoval) recordOpen(id) }, [id, recordOpen, confirmRemoval])
  function unavailable() {
    download.current?.abort()
    revoke()
  }
  useBookAccess(book, edition, unavailable)
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false; download.current?.abort() }
  }, [])
  async function run(operation: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(''); setRetry(null)
    try { await operation() }
    catch (reason) {
      if (reason instanceof ApiRequestError && [401, 403, 404].includes(reason.status)) unavailable()
      else {
        setError(reason instanceof ApiRequestError && reason.status === 409 ? 'Книгу изменили на другом устройстве' : 'Не удалось выполнить действие')
        setRetry(() => () => { void run(operation) })
      }
    } finally { setBusy(false) }
  }
  function show(next?: Panel) {
    if (next !== 'edit') setEditTarget(undefined)
    setPanel(next); setError(''); setRetry(null)
  }
  function fixSymbol(warning: typeof warnings[number]) {
    if (!author || edition) return
    setPage(warning.page)
    setEditTarget(symbolTarget(author, warning))
    show('edit')
  }
  const layout = preview ?? author?.plan
  const blanks = layout?.pages.filter(p => p.template === 'spacer').map(p => p.number) ?? []
  const emojiNotice = layout?.pages.some(p => p.lines.some(l => /[\p{Emoji_Presentation}\u20e3\ufe0f]/u.test(l.text))) ?
    <Typography as="span" variant="memoryBodyMedium">В PDF эмодзи одноцветные. Оттенки кожи и некоторые варианты одного знака выглядят одинаково.</Typography> : null
  const firstSymbol = symbolWarnings[0]
  const symbolNotice = firstSymbol ? <div>
    <Typography as="span" variant="memoryBodyMedium">{firstSymbol.page === 0 ? 'Обложка' : firstSymbol.page === last ? 'Задняя обложка' : 'Страница ' + firstSymbol.page}. Не удаётся напечатать «{firstSymbol.symbol}».
      {symbolWarnings.length > 1 ? ' Всего замечаний к тексту — ' + symbolWarnings.length + '.' : ''}</Typography>
    <Button variant="link" onClick={() => fixSymbol(firstSymbol)}>Заменить знак</Button>
  </div> : null
  async function open(copy?: string) {
    const next = await api.open(id, copy)
    setEdition(copy); setBook(next); show()
    setPage(!copy && next.role === 'author' ? next.lastPage : 0)
  }
  function goBack() {
    if (panel === 'remove' && busy) return
    if (confirmRemoval) return close()
    if (hidden) setHidden(false)
    else if (panel) show()
    else if (edition) void run(() => open())
    else close()
  }
  useLayoutEffect(() => { if (!studio && !prepare && (!author || (panel !== 'edit' && panel !== 'check'))) back(goBack) })
  function turn(value: number) {
    setPage(value)
    if (author && !edition && !preview) {
      void api.update(id, { lastPage: value, expectedRevision: author.revision }).catch(reason => {
        if (reason instanceof ApiRequestError && [404, 409].includes(reason.status)) unavailable()
      })
    }
  }
  async function saveFile(result: PhotoBookJob) {
    if (!result.fileId || !alive.current) return
    const controller = new AbortController()
    download.current = controller
    const file = await api.file(artifact(id, result.fileId), controller.signal)
    if (!alive.current || controller.signal.aborted) return
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = downloadName(book.title, result.kind)
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    key.current = null
    setExporting(undefined)
    const latest = await api.open(id, edition)
    if (alive.current) setBook(latest)
  }
  async function start(kind: PhotoBookJob['kind']) {
    if (!author) return
    if (preview && kind !== 'preview') { show('print'); return }
    show()
    const scope = [kind, author.revision, edition].join(':')
    const token = key.current?.scope === scope ? key.current.token : crypto.randomUUID()
    key.current = { token, scope }
    const result = await api.start(id, author.revision, kind, token, edition)
    key.current = null
    if (!alive.current) return
    if (kind === 'preview') setBook(result.state === 'ready' ? await api.open(id) : { ...author, job: result })
    else if (result.state === 'ready') await saveFile(result)
    else setExporting(result)
  }
  const readyFile = useEffectEvent(saveFile)
  const revoked = useEffectEvent(unavailable)
  useEffect(() => {
    if (confirmRemoval || !job || !waiting || error) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const next = await api.job(id, job.jobId)
        if (cancelled) return
        if (exporting) {
          if (next.state === 'ready') await readyFile(next)
          else setExporting(next)
        } else if (working(next)) setRefresh(n => n + 1)
        else {
          const value = await api.open(id)
          if (!cancelled) setBook(value)
        }
      } catch (reason) {
        if (cancelled) return
        if (reason instanceof ApiRequestError && [401, 403, 404, 409].includes(reason.status)) revoked()
        else { setError('Не удалось получить книгу'); setRetry(() => () => setError('')) }
      }
    }, 1400)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [api, id, job, waiting, error, exporting, refresh, confirmRemoval])
  useEffect(() => {
    if (confirmRemoval || preview || job?.error !== 'pending' || pending.current >= 3 || busy || waiting || error) return
    const timer = setTimeout(() => { pending.current++; void run(() => start(job.kind)) }, 3000)
    return () => clearTimeout(timer)
  })
  async function cancel() {
    if (!job) return
    const result = await api.cancel(id, job.jobId)
    if (exporting) { setExporting(undefined); setBook(await api.open(id, edition)) }
    else if (author) setBook({ ...author, job: result })
  }
  async function share(makePublic: boolean) {
    if (!author) return
    const copy = makePublic ? edition ?? (await api.edition(id, author.revision)).editionId : null
    const result = await api.share(id, copy)
    setBook(result); setEdition(undefined); show()
  }
  if (book.role === 'author' && !author) return <div className="book-panel">
    <Button variant="ghost" onClick={close}>Назад</Button>
    <div role="alert"><Typography as="span" variant="memoryBodyMedium">Некоторые фото больше недоступны</Typography></div>
  </div>
  // Prepare the same revision for printing or creating a new family copy.
  // Sharing still requires the separate confirmation screen.
  if ((studio || panel === 'edit' || prepare) && author && !edition) return <Editor key={prepare ?? 'edit'}
    initial={author} initialPreview={preview} prepare={prepare} back={back}
    startPage={studio && (index < 2 || index === last) && last > 2
      ? layout?.pages[1]?.kind === 'story' && !blanks.includes(1) ? 1 : 2 : index}
    initialTarget={editTarget} unavailable={unavailable}
    done={(value, position, destination) => {
      if (studio && destination === 'reader') { close(); return }
      if (destination === 'proof') setEnterStudio(false)
      setPage(position)
      setBook(value)
      show(destination === 'reader' || destination === 'proof' ? undefined : destination)
    }} />
  if (panel === 'check' && author) return <CreateBook start={author.source} current={author} back={back} close={() => show()} unavailable={unavailable}
    done={value => { setBook(value); setPage(0); setExporting(undefined); show() }} />
  const ready = !!book.pages.length
  const old = !!edition
  const failed = job && (job.state === 'stale' || job.state === 'failed' || !ready && job.state === 'cancelled')
  const stale = job?.state === 'stale' || job?.error === 'unavailable'
  const controls = <header className="book-bar">
    <Button variant="ghost" size="sm" onClick={goBack}>Назад</Button>
    {author && !panel ? <>
      {ready && !old && !waiting && !busy ? <Button variant="ghost" size="sm" onClick={() => show('edit')}>Изменить</Button> : null}
      <Button variant="ghost" size="icon" aria-label="Меню книги" onClick={() => show('menu')}><WebpIcon name="more" size={22} decorative /></Button>
    </> : null}
  </header>
  const message = error ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">{error}</Typography> {retry ? <Button variant="link" onClick={retry}>Повторить</Button> : null}</div> : null
  if (panel && author) return <div className="book-panel">
    <>{controls}</>
    <>{message}</>
    {panel === 'menu' ? <div className="book-list">
      {ready ? <>
        {!author.sharedEditionId ? <Button variant="secondary" onClick={() => show('show')}>Показать семье</Button> : <>
          <Button variant="secondary" onClick={() => show('hide')}>Скрыть от семьи</Button>
          <Button variant="secondary" onClick={() => show('show')}>Заменить книгу для семьи</Button>
        </>}
        <Button variant="secondary" disabled={!!preview && waiting} onClick={() => show('print')}>Подготовить к печати</Button>
      </> : null}
      {host.kind !== 'browser' ? <Button variant="secondary" onClick={() => {
        const url = window.location.origin + '/'
        if (!host.openExternalUrl?.(url)) window.open(url, '_blank', 'noopener,noreferrer')
      }}>Открыть в браузере</Button> : null}
      {!old && author.editions.length ? <Button variant="secondary" onClick={() => show('history')}>Сохранённые копии</Button> : null}
      {!old ? <Button variant="destructive" onClick={() => show('remove')}>Удалить книгу</Button> : null}
    </div> : panel === 'history' ? <>
      <Typography as="h1" variant="memoryScreen">Сохранённые копии</Typography>
      {author.editions.map(copy => <Button variant="secondary" key={copy.editionId} onClick={() => run(() => open(copy.editionId))}>
        {new Date(copy.createdAt).toLocaleString('ru-RU', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' })}
        {copy.editionId === author.sharedEditionId ? ' · Видна семье' : ''}
      </Button>)}
    </> : panel === 'print' ? <>
      <Typography as="h1" variant="memoryScreen">Подготовить к печати</Typography>
      <div><Typography as="span" variant="memoryBodyMedium">Пробный макет. В комплекте два PDF — обложка и страницы с вылетами. Перед печатью согласуйте размеры и переплёт с типографией.</Typography></div>
      <Typography as="h2" variant="memoryBodyMedium">Развёртка обложки</Typography>
      <div className="book-print-cover" style={trim && spine ? {
        backgroundColor: trim.background, gridTemplateColumns: `${trim.width}fr ${spine}fr ${trim.width}fr`,
        aspectRatio: (trim.width * 2 + spine) / trim.height,
      } : undefined}>
        <BookImage path={artifact(id, book.pages.at(-1)!)} alt="Задняя обложка" onUnavailable={unavailable} />
        <BookImage path={artifact(id, book.pages[0]!)} alt="Передняя обложка" onUnavailable={unavailable} />
      </div>
      {blanks.length ? <Typography as="span" variant="memoryBodyMedium">
        {blanks.length === 1 ? 'Для печати оставлена пустая страница ' : 'Для печати оставлены пустые страницы '}{blanks.join(', ')}. Это сохраняет расположение снимков на разворотах.
      </Typography> : null}
      {author.plan?.print.blank ? <div className="book-print-blank">
        <span aria-hidden style={{ backgroundColor: trim?.background, aspectRatio: trim && trim.width / trim.height }} />
        <Typography as="span" variant="memoryBodyMedium">В конце блока перед задней обложкой будет пустая страница для печати.</Typography>
      </div> : null}
      {printWarnings.map((warning, i) => <div key={i}><Typography as="span" variant="memoryBodyMedium">
        {warning.page === 0 ? 'Обложка' : 'Страница ' + warning.page}. При печати фото может получиться размытым.
        </Typography><Button variant="link" onClick={() => { turn(warning.page); show(old ? undefined : 'edit') }}>Проверить</Button>
      </div>)}
      <>{emojiNotice}</>
      <>{symbolNotice}</>
      <Button variant="secondary" disabled={waiting} loading={busy} onClick={() => run(() => start('pdf'))}>Скачать PDF</Button>
      <Button disabled={printWarnings.some(w => w.code === 'blocked_ppi') || waiting} loading={busy} onClick={() => run(() => start('print'))}>Скачать комплект</Button>
    </> : <>
      {book.pages[0] ? <div className="book-small" style={{ aspectRatio: trim && trim.width / trim.height }}><BookImage path={artifact(id, book.pages[0])} onUnavailable={unavailable} /></div> : null}
      {panel === 'remove' ? <>
        <Typography as="h1" variant="memoryScreen">Удалить книгу «{book.title}»?</Typography>
        <div><Typography as="span" variant="memoryBodyMedium">Книга и все её копии исчезнут у вас и семьи. Снимки в ленте и альбомах останутся.</Typography></div>
        <Button variant="destructive" loading={busy} onClick={() => run(async () => { await api.remove(id); close() })}>Удалить книгу</Button>
      </> : <>
        <Typography as="h1" variant="memoryScreen">{panel === 'show' ? 'Показать книгу' : 'Скрыть книгу'} · {familyName}?</Typography>
        <div><Typography as="span" variant="memoryBodyMedium">{panel === 'show' ? 'Семья увидит эту копию. Дальнейшие правки видны только вам.' : 'Семья больше не сможет открыть книгу. Она останется у вас.'} Ранее скачанные файлы останутся у получателей.</Typography></div>
        <Button loading={busy} onClick={() => run(() => share(panel === 'show'))}>{panel === 'show' ? 'Показать семье' : 'Скрыть от семьи'}</Button>
      </>}
      <Button variant="ghost" disabled={busy} onClick={goBack}>Отмена</Button>
    </>}
  </div>
  return <div className="book-reader" data-hidden={hidden}>
    <>{!hidden ? controls : null}</>
    <>{message}</>
    {ready ? <Pages book={book} preview={preview} index={index} turn={turn} hidden={hidden} toggle={() => setHidden(value => !value)} unavailable={unavailable} /> : null}
    {!hidden && author ? <footer>
      <>{emojiNotice}</>
      <>{symbolNotice}</>
      {waiting ? <div role="status"><Typography as="span" variant="memoryBodyMedium">{job?.kind === 'pdf' ? 'Готовим PDF…' : job?.kind === 'print' ? 'Готовим комплект…' : 'Собираем книгу…'}</Typography>
        {job?.actions.includes('cancel') ? <Button variant="ghost" onClick={() => run(cancel)}>Отменить</Button> : null}</div> : null}
      {failed ? <div role="alert">
        <Typography as="span" variant="memoryBodyMedium">{stale ? 'Некоторые фото больше недоступны' : job.error === 'pending' ? 'Фото ещё загружается' : job.error === 'too_large' ?
          'Все фото не помещаются в одну книгу' : job.error === 'quality' ? 'При печати фото может получиться размытым' :
          job.error === 'unsupported' ? 'Нужно проверить текст и фото' : job.state === 'cancelled' ? 'Сборка отменена' : 'Не удалось собрать книгу'}</Typography>
        {stale || job.error === 'too_large' || job.error === 'pending' || job.error === 'unsupported' ?
          <Button variant="link" onClick={() => show('check')}>{job.error === 'pending' ? 'Убрать из книги' : 'Проверить книгу'}</Button> :
          <Button variant="link" onClick={() => run(() => start(job.kind))}>Повторить</Button>}
      </div> : null}
      {ready && !waiting ? <Button loading={busy} onClick={() => run(() => start('pdf'))}>Скачать PDF</Button> : null}
    </footer> : null}
  </div>
}
