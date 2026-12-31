import { Typography } from '@/components/typography'
import { useState, useLayoutEffect, useRef, useMemo, type RefCallback } from 'react'
import type { PhotoBookAuthor } from '@web-app-demo/contracts'
import { HugeiconsIcon } from '@hugeicons/react'
import { UndoIcon, RedoIcon } from '@hugeicons/core-free-icons'
import { Button } from '@/components/ui/button'
import { Pages, type Target } from './Pages'
import { EditControls, Compare, type Section } from './EditControls'
import { swapPhotos } from './selection'
import { useDraft } from './draft'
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
  const { book, draft, apply, undo, redo, save, failed, dirty, saving, conflict, resolve, pollFailed, retryPoll } = useDraft(initial, currentPage, unavailable)
  const [leaving, setLeaving] = useState(false)
  const [compare, setCompare] = useState(false)
  const actions = useRef<HTMLDivElement>(null)
  const [restored, setRestored] = useState(() => new Map<string, Size>())
  const preview = useMemo(() => {
    if (!dirty && book.plan && book.pages.length) return null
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
  const warnings = preview?.warnings ?? book.warnings ?? book.plan?.warnings ?? []
  async function finish(check = false) {
    if (saving || conflict) { setLeaving(true); return }
    const result = await save()
    if (result) done(result, index, check)
    else setLeaving(true)
  }
  useLayoutEffect(() => {
    back(() => {
      if (leaving || compare) { setLeaving(false); setCompare(false) }
      else if (target) setTarget(undefined)
      else if (dirty || saving) setLeaving(true)
      else done(book, index, false)
    })
  })
  useLayoutEffect(() => { actions.current?.scrollTo(0, 0) }, [target, section])
  function select(choice?: Target) {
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
    <Button onClick={() => { resolve(true); setCompare(false); setLeaving(false) }}>Применить мои правки</Button>
    <Button variant="secondary" onClick={() => { resolve(false); setCompare(false); setLeaving(false) }}>Оставить с другого устройства</Button>
  </div>
  if (leaving && !conflict) return <div className="book-panel">
    <Typography as="h1" variant="memoryScreen">{failed ? 'Не удалось сохранить' : saving ? 'Сохраняем…' : dirty ? 'Есть несохранённые правки' : 'Закончить правки?'}</Typography>
    <Button loading={saving} onClick={() => finish()}>{failed ? 'Повторить' : 'Готово'}</Button>
    <Button variant="secondary" onClick={() => setLeaving(false)}>Продолжить правки</Button>
    {dirty && !saving ? <Button variant="destructive" onClick={() => done(book, index, false)}>Выйти без сохранения</Button> : null}
  </div>
  return <div className="book-reader book-editor">
    <header className="book-bar">
      <Button variant="ghost" size="icon" disabled={!undo} onClick={undo} aria-label="Отменить правку"><HugeiconsIcon icon={UndoIcon} size={22} strokeWidth={2} aria-hidden /></Button>
      <Button variant="ghost" size="icon" disabled={!redo} onClick={redo} aria-label="Повторить правку"><HugeiconsIcon icon={RedoIcon} size={22} strokeWidth={2} aria-hidden /></Button>
      <Button variant="primary" size="sm" loading={saving} onClick={() => finish()}>Готово</Button>
    </header>
    {failed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось сохранить </Typography><Button size="sm" variant="link" onClick={save}>Повторить</Button></div> : null}
    {conflict ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Книгу изменили на другом устройстве </Typography><Button size="sm" variant="link" onClick={() => setCompare(true)}>Сравнить</Button></div> : null}
    {pollFailed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось открыть книгу </Typography><Button size="sm" variant="link" onClick={retryPoll}>Повторить</Button></div> : null}
    {count ? <Pages book={book} preview={preview} measure={measure} index={index} turn={turn} hidden={false} toggle={() => setTarget(undefined)}
      selected={target?.type === 'photo' || target?.type === 'swap' ? target.id : undefined} select={select} unavailable={unavailable} /> :
      <div className="book-wait" role="status"><Typography as="span" variant="memoryBodyMedium">{book.job?.state === 'failed' ? 'Проверьте правки' : 'Собираем книгу…'}</Typography></div>}
    <div className="book-modes">
      {(Object.keys(sections) as Section[]).map(mode => <Button key={mode} size="sm" variant={section === mode ? 'secondary' : 'ghost'}
        aria-pressed={section === mode} onClick={() => { setSection(mode); setTarget(undefined) }}>{sections[mode]}</Button>)}
    </div>
    <div className="book-list book-options" ref={actions}>
      {warnings.filter(w => w.page === index && (!target || w.code === 'unsupported')).map((w, i) => <div key={i}>
        <Typography as="span" variant="memoryBodyMedium">{w.code === 'unsupported' ? `Не удаётся напечатать «${w.symbol}»` : w.code === 'layout_changed' ?
          'На этой странице лучше поместится другая композиция' : 'При печати фото может получиться размытым'}</Typography>
        {w.photoId && !target ? <Button variant="link" onClick={() => select({ type: 'photo', id: w.photoId })}>Изменить фото</Button> : null}
      </div>)}
      <EditControls book={book} draft={draft} frames={pages?.[index]?.frames.map(f => f.photoId) ?? []} apply={next => {
        if (section === 'theme') {
          if (next.edits?.closing !== undefined && next.edits.closing !== draft.edits.closing) turn(count - 1)
          else if ((next.edits && next.edits.dedication !== draft.edits.dedication) ||
            (next.settings && next.settings.dedication !== draft.settings.dedication)) turn(1)
          else if ((next.edits && next.edits.format === draft.edits.format) || next.settings) turn(0)
        }
        apply(next)
      }} section={section} target={target} select={select}
        refresh={() => finish(true)} unavailable={unavailable} />
    </div>
  </div>
}
