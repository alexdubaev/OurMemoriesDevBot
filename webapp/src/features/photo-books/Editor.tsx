import { Typography } from '@/components/typography'
import { useState, useEffect, useLayoutEffect, useRef, useMemo, type RefCallback } from 'react'
import type { PhotoBookAuthor } from '@web-app-demo/contracts'
import { HugeiconsIcon } from '@hugeicons/react'
import { UndoIcon, RedoIcon } from '@hugeicons/core-free-icons'
import { Button } from '@/components/ui/button'
import { Pages, type Target } from './Pages'
import { EditControls, Compare, type Section } from './EditControls'
import { WebpIcon } from '@/components/WebpIcon'
import { emphasize, type PhotoAction, type Placement } from './photoGesture'
import { swapPhotos, update } from './selection'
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
  done: (value: PhotoBookAuthor, page: number, check: boolean) => void
}) {
  const [section, setSection] = useState<Section>(initialTarget?.type === 'cover' ? 'theme' : initialTarget?.type === 'comments' ? 'captions' : 'photos')
  const [target, setTarget] = useState<Target | undefined>(initialTarget)
  const [position, setPosition] = useState(() => locate(initial.plan?.pages, startPage))
  const { book, draft, changed, discard, apply, undo, redo, save, failed, dirty, saving, conflict, resolve, pollFailed, retryPoll } = useDraft(initial, currentPage, unavailable)
  const [tools, setTools] = useState(!!initialTarget)
  const [exit, setExit] = useState<'reader' | 'check'>()
  const [confirm, setConfirm] = useState(false)
  const [compare, setCompare] = useState(false)
  const actions = useRef<HTMLDivElement>(null)
  const [restored, setRestored] = useState(() => new Map<string, Size>())
  const preview = useMemo(() => {
    if (!dirty && book.plan && book.pages.length) {
      // Rebuild a stale sheet from the selected originals before creating drag targets.
      // Covers can legitimately reuse a story photo.
      const seen = new Set<string>()
      const outdated = book.plan.pages.some(p => p.kind === 'story' && (
        (p.frames.length === 4 && p.template === 'focus-center') ||
        p.frames.some(({ photoId }) => {
          if (seen.has(photoId)) return true
          seen.add(photoId)
          return false
        })))
      if (!outdated) return null
    }
    return previewPlan({ ...book.content, ...draft }, book.plan ?? initial.plan, restored)
  }, [book, initial.plan, dirty, draft, restored])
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
    if (target) { setTarget(undefined); setTools(false) }
  }
  function collapse() { setTools(false); setTarget(undefined) }
  const warnings = preview?.warnings ?? book.warnings ?? book.plan?.warnings ?? []
  function finish(check = false) {
    if (conflict) { setCompare(true); return }
    if (failed) void save()
    setExit(check ? 'check' : 'reader')
  }
  // An edit may have landed during an earlier autosave. Recheck the latest
  // committed state after each response before handing the book to the reader.
  useEffect(() => {
    if (!exit || saving) return
    const timer = setTimeout(() => {
      if (failed || conflict) setExit(undefined)
      else if (dirty) void save()
      else done(book, index, exit === 'check')
    }, 0)
    return () => clearTimeout(timer)
  }, [exit, saving, failed, conflict, dirty, save, done, book, index])
  useLayoutEffect(() => {
    back(() => {
      if (confirm) setConfirm(false)
      else if (compare) setCompare(false)
      else if (!exit) finish()
    })
  })
  useLayoutEffect(() => { actions.current?.scrollTo(0, 0) }, [target, section, tools])
  function placePhoto({ id, placement, scale }: Placement) {
    const ids = sheet?.frames.map(frame => frame.photoId) ?? []
    return { ...draft.edits, photos: emphasize(draft.edits, ids, id, true, placement, scale ?? draft.edits.photos?.find(p => p.id === id)?.scale) }
  }
  function previewPlacement(choice: Placement) {
    const content = { ...book.content, ...draft, edits: placePhoto(choice) }
    const page = previewPlan(content, book.plan ?? initial.plan, restored)?.pages[index]
    return page?.storyId === sheet?.storyId && page?.frames.every((f, i) => f.photoId === sheet?.frames[i]?.photoId)
      && page.frames.length === sheet?.frames.length ? page : undefined
  }
  function changePhoto(action: PhotoAction) {
    const { id } = action
    const frames = pages?.[index]?.frames.map(frame => frame.photoId) ?? []
    if (!frames.includes(id)) return
    if ('placement' in action) {
      apply({ edits: placePhoto(action) })
    } else if ('to' in action) {
      const story = book.content.chapters.flatMap(c => c.stories).find(s => s.photos.some(p => p.id === id))
      if (!story?.photos.some(p => p.id === action.to) || !frames.includes(action.to)) return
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
  if (confirm && !conflict) return <div className="book-panel book-discard">
    <Typography as="h1" variant="memoryScreen">Отменить все правки с момента открытия?</Typography>
    <Button variant="secondary" onClick={() => setConfirm(false)}>Продолжить правки</Button>
    <Button variant="destructive" onClick={() => { discard(); setConfirm(false); setExit('reader') }}>Отменить все правки</Button>
  </div>
  return <SavingDraft value={saving || !!conflict}><div className="book-reader book-editor" aria-busy={!!exit}>
    <header className="book-bar">
      <Button variant="ghost" size="icon" aria-label="Назад" loading={!!exit} onClick={() => finish()}><WebpIcon name="chevron" size={22} decorative /></Button>
      {undo ? <Button variant="ghost" size="icon" disabled={!!exit} onClick={undo} aria-label="Отменить правку"><HugeiconsIcon icon={UndoIcon} size={22} strokeWidth={2} aria-hidden /></Button> : null}
      {redo ? <Button variant="ghost" size="icon" disabled={!!exit} onClick={redo} aria-label="Повторить правку"><HugeiconsIcon icon={RedoIcon} size={22} strokeWidth={2} aria-hidden /></Button> : null}
      {tools && changed && !conflict ? <Button variant="ghost" size="sm" disabled={!!exit} aria-label="Отменить все правки" onClick={() => setConfirm(true)}>Сбросить</Button> : null}
      <Button variant="ghost" size="icon" aria-label="Настройки книги" aria-expanded={tools} disabled={!!exit}
        onClick={() => tools ? collapse() : setTools(true)}><WebpIcon name={tools ? 'close' : 'more'} size={22} decorative /></Button>
    </header>
    {failed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось сохранить </Typography><Button size="sm" variant="link" onClick={save}>Повторить</Button></div> : null}
    {conflict ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Книгу изменили на другом устройстве </Typography><Button size="sm" variant="link" onClick={() => setCompare(true)}>Сравнить</Button></div> : null}
    {pollFailed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось открыть книгу </Typography><Button size="sm" variant="link" onClick={retryPoll}>Повторить</Button></div> : null}
    <div className="book-workspace" inert={!!exit}>
      {count ? <Pages book={book} edits={draft.edits} changePhoto={changePhoto} previewPlacement={previewPlacement}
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
        <EditControls book={book} draft={draft} frames={sheet?.frames.map(f => f.photoId) ?? []} apply={next => {
          if (section === 'theme') {
            if (next.edits?.closing !== undefined && next.edits.closing !== draft.edits.closing) turn(count - 1)
            else if ((next.edits && next.edits.dedication !== draft.edits.dedication) ||
              (next.settings && next.settings.dedication !== draft.settings.dedication)) turn(1)
            else if ((next.edits && next.edits.format === draft.edits.format) || next.settings) turn(0)
          }
          apply(next)
        }} section={section} target={target} select={select}
          refresh={() => finish(true)} unavailable={unavailable} />
      </div> : null}
    </div>
  </div></SavingDraft>
}
