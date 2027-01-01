import { Typography } from '@/components/typography'
import { useState, useEffect, useLayoutEffect, useRef, useMemo, type RefCallback } from 'react'
import type { PhotoBookAuthor } from '@web-app-demo/contracts'
import { HugeiconsIcon } from '@hugeicons/react'
import { UndoIcon, RedoIcon } from '@hugeicons/core-free-icons'
import { Button } from '@/components/ui/button'
import { Pages, type Target } from './Pages'
import { EditControls, Compare, type Section } from './EditControls'
import { WebpIcon } from '@/components/WebpIcon'
import { emphasize, type PhotoAction, type Placement, type Fold } from './photoGesture'
import { positions, swapPhotos, update } from './selection'
import { SavingDraft, useDraft } from './draft'
import { previewPlan, type Size } from './preview'

// Remember the requested page within a story even when a temporary edit shortens it.
function locate(pages: NonNullable<PhotoBookAuthor['plan']>['pages'] | undefined, number: number) {
  const page = pages?.[number]
  const storyId = page?.storyId
  const offset = storyId && pages ? number - pages.findIndex(p => p.storyId === storyId) : 0
  return { number, storyId, offset, back: page?.kind === 'back' }
}

const sections = { photos: 'Фото', theme: 'Оформление', captions: 'Подписи' } as const
export function Editor({ initial, back, done, unavailable, startPage, initialTarget }: {
  initialTarget?: Target
  initial: PhotoBookAuthor; back: RefCallback<() => void>; unavailable: () => void; startPage: number
  done: (value: PhotoBookAuthor, page: number, destination: 'reader' | 'check' | 'print' | 'proof' | 'menu') => void
}) {
  const [section, setSection] = useState<Section>(initialTarget?.type === 'cover' ? 'theme' : initialTarget?.type === 'comments' ? 'captions' : 'photos')
  const [target, setTarget] = useState<Target | undefined>(initialTarget)
  const [position, setPosition] = useState(() => locate(initial.plan?.pages, startPage))
  const { book, draft, changed, discard, recalculate, apply, undo, redo, save, failed, dirty, saving, conflict, resolve, pollFailed, retryPoll } = useDraft(initial, currentPage, unavailable)
  const [overview, setOverview] = useState(false)
  const [tools, setTools] = useState(!!initialTarget)
  const [exit, setExit] = useState<'reader' | 'check' | 'print' | 'proof' | 'menu'>()
  const [pendingLayout, setPendingLayout] = useState<'print' | 'proof' | 'menu'>()
  const [confirm, setConfirm] = useState(false)
  const [compare, setCompare] = useState(false)
  const actions = useRef<HTMLDivElement>(null)
  const [restored, setRestored] = useState(() => new Map<string, Size>())
  // Old saved plans repeated the last photo on the outside back. Use the
  // current editor layout immediately, without writing on open or on Back.
  const backCover = book.plan?.pages.at(-1)
  const legacy = backCover?.kind === 'back' && backCover.frames.length > 0
  const preview = useMemo(() => {
    if (!dirty && !legacy && book.plan && book.pages.length) {
      // Rebuild a stale sheet from the selected originals before creating drag targets.
      // Covers can legitimately reuse a story photo.
      const seen = new Set<string>()
      const plan = book.plan
      const outdated = plan.pages.some(p => p.kind === 'story' && (
        (p.frames.length === 4 && p.template === 'focus-center') ||
        p.frames.some(({ photoId }, i) => {
          const left = plan.pages[p.number - 1]
          if (seen.has(photoId)) return !(i === 0 && p.number % 2 && p.template === 'panorama-right'
            && left?.template === 'panorama-left' && left.storyId === p.storyId && left.frames[0]?.photoId === photoId)
          seen.add(photoId)
          return false
        })))
      if (!outdated) return null
    }
    return previewPlan({ ...book.content, ...draft }, book.plan ?? initial.plan, restored)
  }, [book, initial.plan, dirty, legacy, draft, restored])
  const pages = (preview ?? book.plan)?.pages
  const count = pages?.length ?? book.pages.length
  const storyPages = position.storyId ? pages?.filter(p => p.storyId === position.storyId) : undefined
  const page = position.back ? count - 1 : storyPages?.[position.offset]?.number ?? storyPages?.at(-1)?.number ?? position.number
  const index = Math.max(0, Math.min(page, count - 1))
  function currentPage() { return index }
  function turn(next: number) { setPosition(locate(pages, next)) }
  function measure(id: string, size: Size) {
    if (restored.has(id) || (book.plan ?? initial.plan)?.pages.some(p => p.frames.some(f => f.photoId === id))) return
    setRestored(old => new Map(old).set(id, size))
  }
  const sheet = pages?.[index]
  function turnSheet(next: number) {
    turn(next)
    setOverview(false)
    if (target) { setTarget(undefined); setTools(false) }
  }
  function collapse() { setOverview(false); setTools(false); setTarget(undefined) }
  const warnings = preview?.warnings ?? book.warnings ?? book.plan?.warnings ?? []
  function finish(destination: 'reader' | 'check' | 'print' | 'proof' | 'menu' = 'reader') {
    if (conflict) { setCompare(true); return }
    if (legacy && !dirty && !saving && (destination === 'print' || destination === 'proof' || destination === 'menu')) {
      setPendingLayout(destination)
      return
    }
    if (failed) void save()
    setExit(destination)
  }
  // An edit may have landed during an earlier autosave. Recheck the latest
  // committed state after each response before handing the book to the reader.
  useEffect(() => {
    if (!exit || saving) return
    const timer = setTimeout(() => {
      if (failed || conflict) setExit(undefined)
      else if (dirty) void save()
      else if ((exit === 'print' || exit === 'proof' || exit === 'menu') && !book.pages.length) {
        if (pollFailed || !book.job || !['queued', 'running'].includes(book.job.state)) setExit(undefined)
      } else done(book, index, exit)
    }, 0)
    return () => clearTimeout(timer)
  }, [exit, saving, failed, conflict, dirty, save, done, book, index, pollFailed])
  useLayoutEffect(() => {
    back(() => {
      if (pendingLayout) setPendingLayout(undefined)
      else if (confirm) setConfirm(false)
      else if (compare) setCompare(false)
      else if (!exit) finish()
    })
  })
  useLayoutEffect(() => { actions.current?.scrollTo(0, 0) }, [target, section, tools])
  const facing = !tools || sheet?.template.startsWith('panorama-')
  const left = facing && index > 1 && index < count - 1 ? index - index % 2 : index
  const visible = pages?.slice(left, left + (facing && left >= 2 && left + 1 < count - 1 ? 2 : 1)) ?? []
  function source(id: string) {
    return visible.find(p => p.kind === 'story' && p.frames.some(f => f.photoId === id))
  }
  function placePhoto({ id, placement, scale }: Placement) {
    const ids = source(id)?.frames.map(frame => frame.photoId) ?? []
    return { ...draft.edits, photos: emphasize(draft.edits, ids, id, true, placement, scale ?? draft.edits.photos?.find(p => p.id === id)?.scale) }
  }
  function previewPlacement(choice: Placement) {
    const content = { ...book.content, ...draft, edits: placePhoto(choice) }
    const sheet = source(choice.id)
    const page = previewPlan(content, book.plan ?? initial.plan, restored)?.pages[sheet?.number ?? index]
    return page?.storyId === sheet?.storyId && page?.frames.every((f, i) => f.photoId === sheet?.frames[i]?.photoId)
      && page.frames.length === sheet?.frames.length ? page : undefined
  }
  function composeFold(action: Fold) {
    const { id } = action
    const sheet = source(id)
    const story = book.content.chapters.flatMap(c => c.stories).find(s => s.id === sheet?.storyId)
    if (!story || !sheet) return
    const order = positions(story.photos, draft.edits.stories?.find(s => s.id === story.id)?.photoOrder)
      .filter(value => !draft.edits.removedIds?.includes(value))
    const ids = new Set(visible.filter(p => p.storyId === sheet.storyId).flatMap(p => p.frames.map(f => f.photoId)))
    const group = order.filter(value => ids.size <= 4 ? ids.has(value) : sheet.frames.some(f => f.photoId === value))
    if (!group.length || !group.includes(id)) return
    const spread = { mode: action.mode, side: action.side, count: group.length, focus: group.indexOf(id) }
    let photos = draft.edits.photos?.map(p => group.includes(p.id) ? { ...p, spread: undefined } : p)
    photos = update(photos, { id: group[0]!, spread })
    photos = update(photos, { id, scale: 1 })
    const edits = { ...draft.edits, photos }
    const plan = previewPlan({ ...book.content, ...draft, edits }, book.plan ?? initial.plan, restored)
    const dest = plan?.pages.find(p => p.storyId === story.id && p.frames.some(f => f.photoId === id))
    if (!dest || !plan) return
    const start = dest.number - dest.number % 2
    return { position: locate(plan.pages, dest.number), edits, pair: plan.pages.slice(start, start + 2) }
  }
  function changePhoto(action: PhotoAction) {
    const { id } = action
    const sheet = source(id)
    if (!sheet) return
    const story = book.content.chapters.flatMap(c => c.stories).find(s => s.id === sheet.storyId)
    if (!story) return
    const frames = visible.filter(p => p.storyId === sheet.storyId).flatMap(p => p.frames.map(f => f.photoId))
    if ('mode' in action) {
      const result = composeFold(action)
      if (!result) return
      setPosition(result.position)
      collapse()
      apply({ edits: result.edits })
      return
    }
    if (!tools && !('to' in action)) turn(sheet.number)
    if ('placement' in action) {
      apply({ edits: placePhoto(action) })
    } else if ('to' in action) {
      if (!story.photos.some(p => p.id === action.to) || !frames.includes(action.to)) return
      if (!tools) turn(source(action.to)?.number ?? sheet.number)
      apply({ edits: swapPhotos(draft.edits, story, id, action.to) })
    } else {
      const photos = update(draft.edits.photos, { id, scale: action.scale })
      apply({ edits: { ...draft.edits, photos } })
    }
    if (tools) { setTarget({ type: 'photo', id }); setSection('photos') }
  }
  function select(choice?: Target) {
    setTools(true)
    if (target?.type === 'swap' && target.id && choice?.type === 'photo' && choice.id && target.id !== choice.id) {
      const story = book.content.chapters.flatMap(c => c.stories).find(s => s.photos.some(p => p.id === target.id))
      if (!story?.photos.some(p => p.id === choice?.id)) return
      apply({ edits: swapPhotos(draft.edits, story, target.id, choice.id) })
      setTarget({ type: 'photo', id: target.id })
      const destination = pages?.find(p => p.kind === 'story' && p.frames.some(f => f.photoId === choice?.id))
      if (destination) turn(destination.number)
      return
    }
    setSection(choice?.type === 'cover' ? 'theme' : choice?.type === 'comments' ? 'captions' : 'photos')
    setTarget(choice)
    if (choice?.id) {
      const current = pages?.[index]
      if (current?.kind === 'story' && (current.lines.some(line => line.targetId === choice.id) ||
        current.frames.some(frame => frame.photoId === choice.id))) return
      const match = pages?.find(p => p.kind === 'story' && (
        p.frames.some(f => f.photoId === choice.id) || p.storyId === choice.id || p.chapterId === choice.id
      ))
      if (match) turn(match.number)
    }
  }
  if (conflict && compare) return <div className="book-panel">
    <Typography as="h1" variant="memoryScreen">На другом устройстве</Typography>
    <Compare content={conflict.content} draft={conflict.content} />
    <Typography as="h1" variant="memoryScreen">Мои правки</Typography>
    <Compare content={book.content} draft={draft} />
    <Button onClick={() => { resolve(true); setCompare(false) }}>Применить мои правки</Button>
    <Button variant="secondary" onClick={() => { resolve(false); setCompare(false) }}>Оставить с другого устройства</Button>
  </div>
  if (pendingLayout && !conflict) return <div className="book-panel book-discard">
    <Typography as="h1" variant="memoryScreen">Сохранить новую раскладку?</Typography>
    <Typography as="span" variant="memoryBodyMedium">В PDF и в книге будут те же развороты, что и в редакторе.</Typography>
    <Button onClick={() => { recalculate(); setExit(pendingLayout); setPendingLayout(undefined) }}>Сохранить и продолжить</Button>
    <Button variant="secondary" onClick={() => setPendingLayout(undefined)}>Вернуться в редактор</Button>
  </div>
  if (confirm && !conflict) return <div className="book-panel book-discard">
    <Typography as="h1" variant="memoryScreen">Отменить все правки с момента открытия?</Typography>
    <Button variant="secondary" onClick={() => setConfirm(false)}>Продолжить правки</Button>
    <Button variant="destructive" onClick={() => { discard(); setConfirm(false); setExit('reader') }}>Отменить все правки</Button>
  </div>
  return <SavingDraft value={saving || !!conflict}><div className="book-reader book-editor" data-studio-open={!tools} aria-busy={!!exit}>
    <header className="book-bar">
      <Button variant="ghost" size="icon" aria-label="Назад" loading={!!exit} onClick={() => finish()}><WebpIcon name="chevron" size={22} decorative /></Button>
      {undo ? <Button variant="ghost" size="icon" disabled={!!exit} onClick={undo} aria-label="Отменить правку"><HugeiconsIcon icon={UndoIcon} size={22} strokeWidth={2} aria-hidden /></Button> : null}
      {redo ? <Button variant="ghost" size="icon" disabled={!!exit} onClick={redo} aria-label="Повторить правку"><HugeiconsIcon icon={RedoIcon} size={22} strokeWidth={2} aria-hidden /></Button> : null}
      {!tools ? <Button variant="ghost" size="sm" disabled={!!exit} className="book-size"
        aria-label="Формат и страницы" aria-expanded={overview} onClick={() => setOverview(!overview)}>
        {({ portrait: '20×25', square: '20×20', landscape: '25×20' })[draft.edits.format ?? 'square']}
      </Button> : null}
      {!tools && !conflict ? <Button variant="ghost" size="sm" disabled={!!exit} aria-label="PDF для печати"
        className="book-pdf" onClick={() => finish('print')}>PDF</Button> : null}
      {tools && changed && !conflict ? <Button variant="ghost" size="sm" disabled={!!exit} aria-label="Отменить все правки" onClick={() => setConfirm(true)}>Сбросить</Button> : null}
      <Button variant="ghost" size="icon" aria-label="Настройки книги" aria-expanded={tools} disabled={!!exit}
        onClick={() => tools ? collapse() : setTools(true)}><WebpIcon name={tools ? 'close' : 'more'} size={22} decorative /></Button>
    </header>
    {failed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось сохранить </Typography><Button size="sm" variant="link" onClick={save}>Повторить</Button></div> : null}
    {conflict ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Книгу изменили на другом устройстве </Typography><Button size="sm" variant="link" onClick={() => setCompare(true)}>Сравнить</Button></div> : null}
    {pollFailed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось открыть книгу </Typography><Button size="sm" variant="link" onClick={retryPoll}>Повторить</Button></div> : null}
    <div className="book-workspace" inert={!!exit}>
      {!tools && overview ? <div className="book-trim">
        {(['portrait', 'square', 'landscape'] as const).map((format, i) => <Button key={format} size="sm" variant="ghost"
          aria-pressed={(draft.edits.format ?? 'square') === format}
          onClick={() => { apply({ edits: { ...draft.edits, format } }); setOverview(false) }}>
          <span aria-hidden data-format={format} />{['20 × 25', '20 × 20', '25 × 20'][i]}
        </Button>)}
      </div> : null}
      {count ? <Pages book={book} overview={overview} previewFold={choice => composeFold(choice)?.pair} edits={draft.edits} changePhoto={changePhoto} previewPlacement={previewPlacement}
        preview={preview} measure={measure} index={index} turn={turnSheet} hidden={false} toolsOpen={tools} toggle={collapse}
        selected={target?.type === 'photo' || target?.type === 'swap' ? target.id : undefined} select={select} unavailable={unavailable} /> :
        <div className="book-wait" role="status"><Typography as="span" variant="memoryBodyMedium">{book.job?.state === 'failed' ? 'Проверьте правки' : 'Собираем книгу…'}</Typography></div>}
      {tools ? <div className="book-modes">
        {(Object.keys(sections) as Section[]).map(mode => <Button key={mode} size="sm" variant={section === mode ? 'secondary' : 'ghost'}
          aria-pressed={section === mode} onClick={() => { setSection(mode); setTarget(undefined) }}>{sections[mode]}</Button>)}
      </div> : null}
      {tools ? <div className="book-list book-options" ref={actions}>
        {warnings.filter(w => w.page === index && (!target || w.code === 'unsupported')).map((w, i) => <div key={i}>
          <Typography as="span" variant="memoryBodyMedium">{w.code === 'unsupported' ? `Не удаётся напечатать «${w.symbol}»` : w.code === 'layout_changed' ?
            'На этой странице лучше поместится другая композиция' : 'При печати фото может получиться размытым'}</Typography>
          {w.photoId && !target ? <Button variant="link" onClick={() => select({ type: 'photo', id: w.photoId })}>Изменить фото</Button> : null}
        </div>)}
        <div className="book-row">
          <Button size="sm" variant="ghost" onClick={() => finish('proof')}>Просмотр</Button>
          <Button size="sm" variant="ghost" onClick={() => finish('menu')}>Меню книги</Button>
        </div>
        {!dirty && !saving && !conflict && legacy ?
          <Button size="sm" variant="secondary" onClick={() => { recalculate(); collapse() }}>Сохранить раскладку</Button> : null}
        <EditControls panorama={sheet?.template.startsWith('panorama-') ? sheet.frames[0]?.photoId : undefined}
          compact={id => changePhoto({ id, mode: 'page', side: index % 2 ? 'right' : 'left' })} book={book} draft={draft} frames={sheet?.frames.map(f => f.photoId) ?? []} apply={next => {
          if (section === 'theme') {
            if (next.edits?.closing !== undefined && next.edits.closing !== draft.edits.closing) turn(count - 1)
            else if ((next.edits && next.edits.dedication !== draft.edits.dedication) ||
              (next.settings && next.settings.dedication !== draft.settings.dedication)) turn(1)
            else if ((next.edits && next.edits.format === draft.edits.format) || next.settings) turn(0)
          }
          apply(next)
        }} section={section} target={target} select={select}
          refresh={() => finish('check')} unavailable={unavailable} />
      </div> : null}
    </div>
  </div></SavingDraft>
}
