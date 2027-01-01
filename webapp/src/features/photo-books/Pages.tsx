import { Typography } from '@/components/typography'
import { useState, useEffect, useRef } from 'react'
import { photoBookLayout, type PhotoBook, type PhotoBookPage, type PhotoBookEdits, type PhotoBookPlan } from '@web-app-demo/contracts'
import { Button } from '@/components/ui/button'
import { WebpIcon } from '@/components/WebpIcon'
import { artifact } from './api'
import { BookImage } from './BookImage'
import { usePhotoGesture, type PhotoAction, type Placement, type Fold } from './photoGesture'
import { DraftImage } from './DraftImage'
import { createImageQueue, ImageQueue } from './imageQueue'
import { DraftPage } from './DraftPage'
import { stopTurn, turnPaper } from './paper'
import { useCorners } from './corner'
import { Filmstrip } from './Filmstrip'
import { useSheetTurn, useOpening, leaves, previous } from './useSheetTurn'
import { coordinates, type Size } from './preview'

export type Target = { type: 'photo' | 'swap' | 'story' | 'chapter' | 'cover' | 'comments'; id?: string }
const labels = {
  chapter: 'Изменить главу', photo: 'Изменить подпись к фото', story: 'Изменить рассказ',
  comments: 'Изменить выбор комментариев', cover: 'Изменить обложку и название',
}
function lineTarget(page: PhotoBookPage, line: PhotoBookPage['lines'][number]): Target & { type: keyof typeof labels } {
  const id = line.targetId
  if (!id) return { type: 'cover' }
  if (id === page.chapterId) return { type: 'chapter', id }
  if (id === page.storyId) return { type: 'story', id }
  return { type: line.role === 'caption' ? 'photo' : 'comments', id }
}
function PageTargets({ page, select, selected, tools }: { tools: boolean; page: PhotoBookPage; select: (value: Target) => void; selected?: string }) {
  const { horizontal, vertical } = coordinates(page)
  if (page.kind !== 'story') return <button type="button" className="book-target" aria-label="Изменить обложку и название" onClick={event => { if (tools || !event.detail) select({ type: 'cover' }) }} />
  return <>
    {page.frames.map((frame, i) => <button key={frame.photoId} data-photo={frame.photoId} data-wide={i === 0 && page.template.startsWith('panorama-') ? '' : undefined} className="book-target" aria-label={`Изменить фото ${i + 1}`}
      style={{ left: horizontal(frame.x), top: vertical(frame.y), width: horizontal(frame.width), height: vertical(frame.height) }}
      aria-pressed={selected === frame.photoId} onClick={event => { if (tools || !event.detail) select({ type: 'photo', id: frame.photoId }) }} type="button" />)}
    {page.lines.map((line, i) => {
      const height = photoBookLayout.millimetres(line.sizePt) * 1.33
      const target = lineTarget(page, line)
      return <button key={i} className="book-target" aria-label={labels[target.type] + ' · ' + line.text} type="button" style={{
        top: vertical(line.baseline - height * .76), height: vertical(height),
        left: horizontal(line.x), width: horizontal(line.width),
      }} onClick={event => { if (tools || !event.detail) select(target) }} />
    })}
  </>
}

export function Pages({ book, index, turn, hidden, toggle, select, selected, unavailable, preview, measure, edits, changePhoto, previewPlacement, previewFold, toolsOpen, overview }: {
  previewFold?: (choice: Fold) => PhotoBookPage[] | undefined
  previewPlacement?: (choice: Placement) => PhotoBookPage | undefined
  toolsOpen?: boolean; overview?: boolean
  edits?: PhotoBookEdits; changePhoto?: (action: PhotoAction) => void
  selected?: string
  book: PhotoBook; index: number; turn: (value: number) => void; hidden: boolean
  toggle: () => void; select?: (value: Target) => void; unavailable: () => void
  preview?: PhotoBookPlan | null; measure?: (id: string, size: Size) => void
}) {
  const [queue] = useState(createImageQueue)
  const Image = select ? DraftImage : BookImage
  const [zoom, setZoom] = useState(false)
  const [readerRatio, setReaderRatio] = useState(1)
  const trim = book.role === 'author' ? (preview ?? book.plan)?.pages[0] : undefined
  const ratio = trim ? trim.width / trim.height : readerRatio
  const [landscape, setLandscape] = useState(() => window.innerWidth > window.innerHeight)
  const [number, setNumber] = useState(false)
  const gesture = useRef<{ x: number; y: number } | null>(null)
  const plan = book.role === 'author' ? preview ?? book.plan : undefined
  const last = (plan?.pages.length ?? book.pages.length) - 1
  const carousel = !!select && !toolsOpen
  const spread = (carousel || (landscape && !zoom && !select)) && index > 1 && index < last
  const left = spread ? index - index % 2 : index
  const sheets = spread && left + 1 < last ? [left, left + 1] : [left]
  const visible = carousel ? sheets.filter(n => plan?.pages[n]?.template !== 'spacer') : sheets
  const pair = visible.length === 2
  const single = carousel && !pair
  const panorama = visible.some(n => plan?.pages[n]?.template.startsWith('panorama-'))
  const { spread: spreadRef, positions, cursor, change, cancel, failed } = useSheetTurn(carousel, left, last, turn,
    (root, from, to) => { if (plan) turnPaper(root, plan.pages, from, to) }, stopTurn)
  const opening = useOpening(spreadRef, carousel && book.role === 'author' && !!book.plan && last <= 8)
  const paired = carousel || (landscape && !zoom && !select)
  function adjacent(direction: -1 | 1) {
    let n = left
    do {
      n = direction < 0 ? paired ? previous(n, last) : Math.max(0, n - 1)
        : Math.min(last, n + (paired ? leaves(n, last).length : 1))
    } while (select && n > 0 && n < last && (paired ? leaves(n, last) : [n]).every(i => plan?.pages[i]?.template === 'spacer'))
    return n
  }
  const before = cursor > left ? left : adjacent(-1)
  const after = cursor < left ? left : adjacent(1)
  const corners = useCorners(spreadRef, carousel ? plan?.pages : undefined, left, before, after, change, changePhoto, previewFold)
  const { touch, trial, picked, dragging } = usePhotoGesture(index, edits, corners.apply, previewPlacement, previewFold)
  const chosen = visible.map(n => plan?.pages[n]).find(page => page?.kind === 'story' && page.frames.some(f => f.photoId === picked))
  const wide = chosen?.template.startsWith('panorama-') && chosen.frames[0]?.photoId === picked
  const counter = useRef<number | undefined>(undefined)
  function changePage(next: number) {
    if (next === cursor) return
    change(next)
    if (select) return
    setNumber(true)
    setZoom(false)
    clearTimeout(counter.current)
    counter.current = window.setTimeout(() => setNumber(false), 1200)
  }
  useEffect(() => {
    const resize = () => setLandscape(window.innerWidth > window.innerHeight)
    window.addEventListener('resize', resize)
    return () => { window.removeEventListener('resize', resize); clearTimeout(counter.current) }
  }, [])
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (opening.waiting || (event.target as HTMLElement)?.matches('input,textarea,select') || event.altKey || event.ctrlKey) return
      if (event.key === 'ArrowLeft') changePage(before)
      if (event.key === 'ArrowRight') changePage(after)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  })
  return <>
    <div className="book-stage" inert={opening.waiting} {...touch} data-zoom={zoom} data-spread={pair} {...corners.handlers}
      onPointerDownCapture={event => { cancel(); corners.handlers.onPointerDownCapture(event) }}
      onContextMenu={event => event.preventDefault()}
      onClick={event => { if (select && !(event.target as HTMLElement).closest('button')) toggle() }}
      onTouchStart={event => {
        const finger = event.touches[0]!
        gesture.current = !corners.held() && !zoom && event.touches.length === 1 ? { x: finger.clientX, y: finger.clientY } : null
      }}
      onTouchMove={event => { if (event.touches.length > 1 || dragging() || corners.held()) gesture.current = null }}
      onTouchCancel={() => { gesture.current = null }}
      onTouchEnd={event => {
        const start = gesture.current
        gesture.current = null
        const finger = event.changedTouches[0]!
        if (!start) return
        const dx = finger.clientX - start.x
        if (Math.abs(dx) > Math.max(45, Math.abs(finger.clientY - start.y))) changePage(dx > 0 ? before : after)
      }}>
      {!select ? <button className="book-toggle" type="button" aria-label={hidden ? 'Показать управление' : 'Скрыть управление'} onClick={toggle} /> : null}
      <div ref={spreadRef} data-preparing={opening.waiting || undefined} data-studio={carousel} data-pair={pair} data-single={single || undefined} className="book-spread"
        style={{ aspectRatio: carousel ? ratio * 2 : undefined, width: zoom ? `max(150cqw, ${150 * ratio}cqh)` : carousel ? `min(var(--studio-width), calc(var(--studio-height) * ${ratio * 2}))` : `min(100cqw, ${100 * ratio * visible.length}cqh)` }}>
        <ImageQueue value={select ? queue : null}>
          {(carousel ? positions : visible).map(position => {
            const active = visible.includes(position)
            const page = book.role === 'author' ? (preview ?? book.plan)?.pages[position] : undefined
            const interactive = carousel && page?.kind === 'story' && page.frames.length > 0
            const label = position === 0 ? book.title : `Страница ${position}`
            const text = book.role === 'reader' ? book.pageText[position] : page?.lines.map(line => line.text).join('\n')
            // A printed cover title can wrap across several lines.
            const sameTitle = label.replace(/\s+/gu, ' ').trim() === text?.replace(/\s+/gu, ' ').trim()
            return <div key={opening.attempt + ':' + position} data-sheet={position} data-story={page?.storyId} data-side={position === left ? 'left' : 'right'}
              data-panorama={page?.template.startsWith('panorama-') ? '' : undefined} hidden={!active} className={active ? 'book-page' : undefined} style={{ aspectRatio: ratio }}>
              {(preview || interactive) && page && book.role === 'author' ?
                <DraftPage active={active} book={book} page={active && trial?.number === position ? trial : page} unavailable={unavailable} measure={measure} /> :
                <Image path={artifact(book.id, book.pages[position]!)} alt={text && !sameTitle ? label + '. ' + text : label} onUnavailable={unavailable}
                  onSize={trim ? undefined : size => setReaderRatio(size.width / size.height)} />}
              {active && select && page ? <PageTargets tools={!!toolsOpen} page={page} select={select} selected={toolsOpen ? selected : picked} /> : null}
            </div>
          })}
        </ImageQueue>
      </div>
    </div>
    {opening.waiting ? <div className="book-preparing">
      <Typography as="span" variant="memoryBodyMedium" role="status">{opening.incomplete ? 'Не все страницы загрузились' : 'Открываем книгу'} · {opening.ready} / {positions.length}</Typography>
      {opening.incomplete ? <Button variant="link" onClick={opening.retry}>Повторить</Button> : null}
    </div> : null}
    {carousel && !opening.waiting && !overview && visible.some(n => plan?.pages[n]?.frames.length && plan.pages[n]?.kind === 'story') ?
      <div className="book-fold-tools" data-picked={!!chosen}>
        {chosen && picked ? wide ? (['left', 'right'] as const).map(side =>
          <Button key={side} variant="ghost" size="sm" data-leaf={side} aria-label={side === 'left' ? 'На левую' : 'На правую'} onClick={() => changePhoto?.({ id: picked, mode: 'page', side })}>
            <span className="book-leaf-icon" aria-hidden /><Typography as="span" variant="memoryBodyMedium">{side === 'left' ? 'На левую' : 'На правую'}</Typography>
          </Button>) : <Button variant="ghost" size="sm" data-leaf="both" aria-label="На разворот" onClick={() => corners.apply?.({
            id: picked, mode: 'wide', side: chosen.number === left ? 'left' : 'right',
          })}><span className="book-leaf-icon" aria-hidden /><Typography as="span" variant="memoryBodyMedium">На разворот</Typography></Button> :
          <Typography as="span" variant="memoryBodyMedium">{panorama ? 'Проверьте, чтобы сгиб не проходил по лицам' : 'Удерживайте фото у сгиба для панорамы'}</Typography>}
      </div> : carousel && !overview ? <div aria-hidden="true" className="book-fold-space" /> : null}
    {!hidden && !opening.waiting ? <div className="book-turn">
      <Button variant="ghost" size="icon" aria-label="Предыдущая страница" disabled={cursor === 0} onClick={() => changePage(before)}><WebpIcon name="chevron" size={20} decorative /></Button>
      {failed !== undefined ? <Button variant="link" onClick={() => change(failed)}>Повторить</Button> :
      select ? <Typography as="span" aria-busy={cursor !== left} variant="memoryBodyMedium">{carousel ? left === 0 ? 'Обложка' : left === last ? 'Задняя обложка' :
          (pair ? left + ' — ' + (left + 1) : visible[0]) + ' / ' + (last - 1) : (left + 1) + ' / ' + (last + 1)}</Typography> :
      <Button variant="ghost" size="icon" aria-label={zoom ? 'Уменьшить страницу' : 'Увеличить страницу'} onClick={() => setZoom(value => !value)}>
        {number ? <span role="status"><Typography as="span" variant="memoryBodyMedium">{left + 1}</Typography></span> : <WebpIcon name="fullscreen" size={20} decorative />}
      </Button>}
      <Button variant="ghost" size="icon" aria-label="Следующая страница" disabled={cursor === last} onClick={() => changePage(after)}><WebpIcon name="chevron" size={20} decorative /></Button>
    </div> : null}
    {carousel && !opening.waiting && overview && plan ? <Filmstrip root={spreadRef} pages={plan.pages} positions={positions} index={left} change={changePage} /> : null}
  </>
}
