import { Typography } from '@/components/typography'
import { useState, useLayoutEffect, useRef, type RefCallback } from 'react'
import type { PhotoBookAuthor } from '@web-app-demo/contracts'
import { HugeiconsIcon } from '@hugeicons/react'
import { UndoIcon, RedoIcon } from '@hugeicons/core-free-icons'
import { Button } from '@/components/ui/button'
import { Pages, type Target } from './Pages'
import { EditControls, Compare, type Section } from './EditControls'
import { useDraft } from './draft'

const sections = { photos: 'Фото', theme: 'Оформление', captions: 'Подписи' } as const
export function Editor({ initial, back, done, unavailable, startPage }: {
  initial: PhotoBookAuthor; back: RefCallback<() => void>; unavailable: () => void; startPage: number
  done: (value: PhotoBookAuthor, page: number, check: boolean) => void
}) {
  const [section, setSection] = useState<Section>('photos')
  const [target, setTarget] = useState<Target>()
  const [page, turn] = useState(startPage)
  const { book, draft, apply, undo, redo, save, failed, dirty, saving, conflict, resolve, pollFailed, retryPoll } = useDraft(initial, page, unavailable)
  const [leaving, setLeaving] = useState(false)
  const [compare, setCompare] = useState(false)
  const actions = useRef<HTMLDivElement>(null)
  const index = Math.max(0, Math.min(page, book.pages.length - 1))
  const warnings = book.warnings ?? book.plan?.warnings ?? []
  async function finish(check = false) {
    if (saving || conflict) { setLeaving(true); return }
    const result = await save()
    if (result) done(result, page, check)
    else setLeaving(true)
  }
  useLayoutEffect(() => {
    back(() => {
      if (leaving || compare) { setLeaving(false); setCompare(false) }
      else if (target) setTarget(undefined)
      else if (dirty || saving) setLeaving(true)
      else done(book, page, false)
    })
  })
  useLayoutEffect(() => { actions.current?.scrollTo(0, 0) }, [target, section])
  function select(choice?: Target) {
    setSection(choice?.type === 'cover' ? 'theme' : 'photos')
    setTarget(choice)
    if (choice?.id) {
      const match = book.plan?.pages.find(p => p.kind === 'story' && (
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
    {dirty && !saving ? <Button variant="destructive" onClick={() => done(book, page, false)}>Выйти без сохранения</Button> : null}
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
    {book.pages.length ? <Pages book={book} index={index} turn={turn} hidden={false} toggle={() => setTarget(undefined)} select={select} unavailable={unavailable} /> :
      <div className="book-wait" role="status"><Typography as="span" variant="memoryBodyMedium">{book.job?.state === 'failed' ? 'Проверьте правки' : 'Собираем книгу…'}</Typography></div>}
    <div className="book-modes">
      {(Object.keys(sections) as Section[]).map(mode => <Button key={mode} size="sm" variant={section === mode ? 'secondary' : 'ghost'}
        aria-pressed={section === mode} onClick={() => { setSection(mode); setTarget(undefined) }}>{sections[mode]}</Button>)}
    </div>
    <div className="book-list book-options" ref={actions}>
      {warnings.filter(w => w.page === index).map((w, i) => <div key={i}>
        <Typography as="span" variant="memoryBodyMedium">{w.code === 'unsupported' ? `Не удаётся напечатать «${w.symbol}»` : w.code === 'layout_changed' ?
          'На этой странице лучше поместится другая композиция' : 'При печати фото может получиться размытым'}</Typography>
        {w.photoId && !target ? <Button variant="link" onClick={() => select({ type: 'photo', id: w.photoId })}>Изменить фото</Button> : null}
      </div>)}
      <EditControls book={book} draft={draft} apply={apply} section={section} target={target} select={select}
        refresh={() => finish(true)} unavailable={unavailable} />
    </div>
  </div>
}
