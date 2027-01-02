import { Typography } from '@/components/typography'
import { useState } from 'react'
import type { PhotoBookAuthor, PhotoBookEdits, PhotoBookSettings, PhotoBookCrop } from '@web-app-demo/contracts'
import { Button } from '@/components/ui/button'
import { DraftImage } from './DraftImage'
import { BookFormat } from './BookFormat'
import { formatLabel } from './preview'
import { original } from './api'
import { toggleIds, photoIds, eventDate, update, positions, reanchor } from './selection'
import type { Target } from './Pages'
import { emphasize } from './photoGesture'
import type { Draft } from './draft'

function Move({ items, id, change }: { items: string[]; id: string; change: (ids: string[]) => void }) {
  const index = items.indexOf(id)
  if (items.length < 2) return null
  const swap = (delta: number) => {
    const next = [...items]
    next.splice(index, 1)
    next.splice(index + delta, 0, id)
    change(next)
  }
  return <div className="book-row">
    <Button size="sm" variant="secondary" disabled={index <= 0} onClick={() => swap(-1)}>Выше</Button>
    <Button size="sm" variant="secondary" disabled={index >= items.length - 1} onClick={() => swap(1)}>Ниже</Button>
  </div>
}

function Crop({ value, change }: { value?: PhotoBookCrop | null; change: (crop: PhotoBookCrop | null) => void }) {
  const crop = value ?? { x: 0, y: 0, width: 1, height: 1 }
  return <details>
    <summary><Typography as="span" variant="memoryBodyMedium">Кадрирование</Typography></summary>
    <label><Typography as="span" variant="memoryBodyMedium">Размер рамки</Typography><input type="range" min={10} max={100} value={Math.round(100 * crop.width)} onChange={e => {
      const width = Number(e.target.value) / 100
      change({ width, height: width, x: (1 - width) / 2, y: (1 - width) / 2 })
    }} /></label>
    {(['x', 'y'] as const).map(axis => {
      const limit = 1 - (axis === 'x' ? crop.width : crop.height)
      return <label key={axis}><Typography as="span" variant="memoryBodyMedium">{axis === 'x' ? 'По горизонтали' : 'По вертикали'}</Typography>
        <input type="range" min={0} max={100} disabled={limit <= 0} value={limit ? Math.round(crop[axis] / limit * 100) : 0}
          onChange={e => change({ ...crop, [axis]: Number(e.target.value) / 100 * limit })} />
      </label>
    })}
    <Button variant="link" onClick={() => change(null)}>Показать целиком</Button>
  </details>
}

export type Section = 'photos' | 'theme' | 'captions'
const labels: Record<keyof PhotoBookSettings, string> = {
  text: 'Текст', dates: 'Даты', captions: 'Подписи альбома и фото', publications: 'Текст публикаций',
  age: 'Возраст ребёнка', author: 'Автор', comments: 'Комментарии', title: 'Показывать название', titlePage: 'Отдельный титульный лист', dedication: 'Показывать посвящение',
}
const styles = { classic: 'Семейная классика', minimal: 'Минимализм' } as const
type Controls = {
  panorama?: string; compact: (id: string) => void
  frames: string[]
  book: PhotoBookAuthor; draft: Draft; apply: (next: Partial<Draft>) => void
  section: Section; target?: Target; select: (target?: Target) => void; refresh: () => void; unavailable: () => void
}
export function EditControls({ panorama, compact, book, draft, apply, section, target, select, refresh, unavailable, frames }: Controls) {
  const { settings, edits } = draft
  const [replace, setReplace] = useState(false)
  const { chapters } = book.content
  const chapterIds = positions(chapters, edits.chapterOrder)
  const stories = chapters.flatMap(c => c.stories)
  const all = photoIds(chapters)
  const removed = new Set(edits.removedIds)
  const active = all.filter(id => !removed.has(id))
  const edit = (value: PhotoBookEdits) => apply({ edits: { ...edits, ...value } })
  const thumbnail = (id: string) => <DraftImage lazy path={original(book.id, book.revision, id)} onUnavailable={unavailable} />
  const check = (key: keyof PhotoBookSettings) => <label key={key}><input type="checkbox" checked={!!settings[key]}
    onChange={e => apply({ settings: { ...settings, [key]: e.target.checked } })} /><Typography as="span" variant="memoryBodyMedium">{labels[key]}</Typography></label>

  if (section === 'captions') return <>
    <div className="book-row"><>{check('text')}</><>{check('dates')}</></div>
    <details open={target?.type === 'comments' || undefined}><summary><Typography as="span" variant="memoryBodyMedium">Дополнительно</Typography></summary>
      <>{check('publications')}</><>{check('captions')}</><>{check('author')}</>
      <>{stories.some(s => s.age) ? check('age') : null}</>
      <>{stories.some(s => s.comments?.length) ? check('comments') : null}</>
      {settings.comments ? stories.map(story => {
        if (!story.comments?.length) return null
        const options = edits.stories?.find(e => e.id === story.id)
        const chosen = new Set(options?.commentIds)
        return <div key={story.id}>
          {story.comments.map(comment => <label key={comment.id}><input type="checkbox" checked={chosen.has(comment.id)} onChange={e =>
            edit({ stories: update(edits.stories, { id: story.id, commentIds: [...toggleIds(chosen, [comment.id], e.target.checked)] }) })} /><Typography as="span" variant="memoryBodyMedium">{comment.text}</Typography></label>)}
          {chosen.size ? <label><input type="checkbox" checked={options?.creditComments ?? false}
            onChange={e => edit({ stories: update(edits.stories, { id: story.id, creditComments: e.target.checked }) })} /><Typography as="span" variant="memoryBodyMedium">Указать авторов реплик</Typography></label> : null}
        </div>
      }) : null}
    </details>
  </>
  if (section === 'theme') return <>
    <BookFormat value={edits.format} change={format => edit({ format })} />
    <div className="book-row">{(['classic', 'minimal'] as const).map(theme => <Button key={theme} size="sm"
      variant={draft.theme === theme ? 'primary' : 'secondary'} aria-pressed={draft.theme === theme} onClick={() => apply({ theme })}>{styles[theme]}</Button>)}</div>
    <label><Typography as="span" variant="memoryBodyMedium">Название книги</Typography><input maxLength={240} value={edits.title ?? book.content.title} onChange={e => edit({ title: e.target.value })} /></label>
    {check('title')}
    <label><Typography as="span" variant="memoryBodyMedium">Подзаголовок</Typography><input maxLength={240} value={edits.subtitle ?? ''} onChange={e => edit({ subtitle: e.target.value })} /></label>
    <details open={target?.type === 'cover' || undefined}><summary><Typography as="span" variant="memoryBodyMedium">Фото на обложке</Typography></summary>
      <div className="book-grid">{active.map((id, i) => <button key={id} type="button" aria-label={`Обложка ${i + 1}`}
        aria-pressed={id === (edits.coverId ?? book.content.coverId ?? active[0])} onClick={() => edit({ coverId: id })}><>{thumbnail(id)}</></button>)}</div>
    </details>
    <label><Typography as="span" variant="memoryBodyMedium">Посвящение</Typography><textarea maxLength={8000} value={edits.dedication ?? ''} onChange={e => edit({ dedication: e.target.value })} /></label>
    {check('dedication')}
    <label><Typography as="span" variant="memoryBodyMedium">Последние слова</Typography><textarea maxLength={8000} value={edits.closing ?? ''} onChange={e => edit({ closing: e.target.value })} /></label>
    <Button variant="link" onClick={() => edit({ title: null, coverId: null })}>Вернуть исходную обложку</Button>
  </>

  const chapter = chapters.find(c => c.id === target?.id)
  const story = stories.find(s => s.id === target?.id || s.photos.some(p => p.id === target?.id))
  const photo = story?.photos.find(p => p.id === target?.id)
  if (photo && story) {
    const id = photo.id
    const options = edits.photos?.find(p => p.id === id)
    const photoEdit = (next: Omit<NonNullable<PhotoBookEdits['photos']>[number], 'id'>) => edit({ photos: update(edits.photos, { id, ...next }) })
    const ids = positions(story.photos, edits.stories?.find(s => s.id === story.id)?.photoOrder)
    const kept = ids.filter(value => !removed.has(value))
    const reorder = (photoOrder: string[]) => edit({
      photos: reanchor(edits.photos, kept, photoOrder.filter(value => !removed.has(value))),
      stories: update(edits.stories, { id: story.id, photoOrder }) })
    const others = ids.filter(item => item !== id && !removed.has(item))
    const scale = Math.round((options?.scale ?? 1) * 100)
    const feature = () => edit({ photos: emphasize(edits, frames, id, !options?.featured) })
    const featureLabel = options?.featured ? 'Вернуть авторазмер' : 'Сделать главным'
    if (target?.type === 'swap') return <>
      <div role="status"><Typography as="span" variant="memoryBodyMedium">Выберите второе фото</Typography></div>
      <Button variant="link" onClick={() => select({ type: 'photo', id })}>Отмена</Button>
      <div className="book-grid">{others.map(other =>
        <button key={other} type="button" aria-label={`Поменять с фото ${ids.indexOf(other) + 1}`}
          onClick={() => select({ type: 'photo', id: other })}><>{thumbnail(other)}</></button>)}</div>
    </>
    return <>
      <div className="book-row">
        <Button size="sm" variant="link" onClick={() => select()}>Все фото</Button>
        {others.length && !removed.has(id) ? <Button size="sm" variant="secondary" onClick={() => select({ type: 'swap', id })}>Поменять местами</Button> : null}
      </div>
      {panorama === id ? <Button variant="secondary" onClick={() => compact(id)}>На одну страницу</Button> :
      <label className="book-scale"><Typography as="span" variant="memoryBodyMedium">{scale}%</Typography>
        <input aria-label="Размер фото" type="range" min={10} max={100} value={scale} aria-valuetext={scale + '%'}
          onChange={event => photoEdit({ scale: Number(event.target.value) / 100 })} /></label>}
      {!panorama && frames.length > 1 && frames.includes(id) ? <Button variant="secondary" onClick={feature}>{featureLabel}</Button> : null}
      <label><Typography as="span" variant="memoryBodyMedium">{options?.caption || photo.caption ? 'Подпись к фото' : 'Добавить подпись'}</Typography><textarea aria-label="Подпись к фото" maxLength={8000}
        value={options?.caption ?? photo.caption ?? ''} onChange={e => photoEdit({ caption: e.target.value, hidden: false })} /></label>
      <div className="book-row">
        <Button size="sm" variant="ghost" onClick={() => photoEdit({ hidden: !options?.hidden })}>{options?.hidden ? 'Показать подпись' : 'Скрыть подпись'}</Button>
        <Button size="sm" variant="ghost" onClick={() => photoEdit({ caption: null, hidden: false })}>Вернуть исходную</Button>
      </div>
      <Move id={id} items={ids} change={reorder} />
      <label><input type="checkbox" checked={options?.breakBefore ?? false} onChange={e => photoEdit({ breakBefore: e.target.checked })} /><Typography as="span" variant="memoryBodyMedium">Начать новую страницу</Typography></label>
      <Crop value={options?.crop} change={crop => photoEdit({ crop })} />
      <Button variant="secondary" onClick={() => setReplace(!replace)}>Заменить</Button>
      {replace ? <div className="book-grid">{ids.filter(item => item !== id).map((other, index) =>
        <button key={other} type="button" aria-label={`Поменять с фото ${index + 1}`} onClick={() => {
          const order = ids.map(item => item === id ? other : item === other ? id : item)
          const next = new Set(removed)
          if (next.delete(other)) next.add(id)
          edit({ photos: reanchor(edits.photos, kept, order.filter(value => !next.has(value)), true),
            stories: update(edits.stories, { id: story.id, photoOrder: order }), removedIds: [...next], coverId: edits.coverId === id ? other : edits.coverId })
          setReplace(false); select({ type: 'photo', id: other })
        }}><>{thumbnail(other)}</></button>)}
        <Button variant="link" onClick={refresh}>Из отбора</Button>
      </div> : null}
      <Button variant="destructive" disabled={active.length === 1 && !removed.has(id)} onClick={() => {
        const next = toggleIds(removed, [id], !removed.has(id))
        edit({ photos: reanchor(edits.photos, kept, ids.filter(value => !next.has(value))), removedIds: [...next], coverId: edits.coverId === id ? null : edits.coverId })
        select()
      }}>{removed.has(id) ? 'Вернуть фото' : 'Убрать из книги'}</Button>
    </>
  }
  if (story) {
    const id = story.id
    const parent = chapters.find(c => c.stories.includes(story))!
    const options = edits.stories?.find(s => s.id === id)
    const storyEdit = (next: Omit<NonNullable<PhotoBookEdits['stories']>[number], 'id'>) => edit({ stories: update(edits.stories, { id, ...next }) })
    return <>
      <Button variant="link" onClick={() => select()}>Все фото</Button>
      <label><Typography as="span" variant="memoryBodyMedium">Рассказ</Typography><textarea maxLength={8000} value={options?.text ?? story.text ?? ''} onChange={e => storyEdit({ text: e.target.value, hidden: false })} /></label>
      <Button variant="ghost" onClick={() => storyEdit({ text: null, hidden: false })}>Вернуть исходный текст</Button>
      <label><input type="checkbox" checked={!!options?.hidden} onChange={e => storyEdit({ hidden: e.target.checked })} /><Typography as="span" variant="memoryBodyMedium">Скрыть рассказ</Typography></label>
      <label><input type="checkbox" checked={!!options?.hideDate} onChange={e => storyEdit({ hideDate: e.target.checked })} /><Typography as="span" variant="memoryBodyMedium">Скрыть дату</Typography></label>
      <label><Typography as="span" variant="memoryBodyMedium">Расположение фото</Typography><select value={options?.layout ?? 'auto'} onChange={e => edit({
        stories: update(edits.stories, { id: story.id, layout: e.target.value as NonNullable<typeof options>['layout'] }),
        photos: edits.photos?.map(p => story.photos.some(item => item.id === p.id) ? { ...p, spread: undefined } : p),
      })}>
        <option value="auto">Автоматически</option><option value="single">По одному</option><option value="pair">Пара</option>
        <option value="grid">Сетка</option><option value="spread">Разворот</option>
      </select></label>
      <Move id={id} items={positions(parent.stories, edits.chapters?.find(c => c.id === parent.id)?.storyOrder)}
        change={storyOrder => edit({ chapters: update(edits.chapters, { id: parent.id, storyOrder }) })} />
    </>
  }
  if (chapter) {
    const id = chapter.id
    const options = edits.chapters?.find(c => c.id === id)
    return <>
      <Button variant="link" onClick={() => select()}>Все фото</Button>
      <Move id={id} items={chapterIds} change={chapterOrder => edit({ chapterOrder })} />
      {(['title', 'caption', 'quote'] as const).map(field => <label key={field}><Typography as="span" variant="memoryBodyMedium">{({ title: 'Название главы', caption: 'Подпись', quote: 'Фраза ребёнка' })[field]}</Typography>
        <textarea maxLength={field === 'title' ? 240 : 8000} value={options?.[field] ?? chapter[field] ?? ''}
          onChange={e => edit({ chapters: update(edits.chapters, { id, [field]: e.target.value }) })} /></label>)}
      <label><input type="checkbox" checked={!!options?.hidden} onChange={e => edit({ chapters: update(edits.chapters, { id, hidden: e.target.checked }) })} /><Typography as="span" variant="memoryBodyMedium">Скрыть подпись</Typography></label>
      <Button variant="ghost" onClick={() => edit({ chapters: update(edits.chapters, { id, title: null, caption: null, quote: null, hidden: false }) })}>Вернуть исходный текст</Button>
    </>
  }
  let counter = 0
  return <>
    {chapterIds.map(id => {
      const chapter = chapters.find(c => c.id === id)!
      const options = edits.chapters?.find(c => c.id === id)
      return <section key={id} className="book-list">
        {chapter.title || chapters.length > 1 ? <Button variant="secondary" onClick={() => select({ type: 'chapter', id })}>{options?.title ?? chapter.title ?? 'Глава'}</Button> : null}
        {positions(chapter.stories, options?.storyOrder).map(storyId => {
          const story = chapter.stories.find(s => s.id === storyId)!
          const choice = edits.stories?.find(s => s.id === storyId)
          return <div key={storyId}>
            <Button size="sm" variant="link" onClick={() => select({ type: 'story', id: storyId })}>
              {eventDate(story.date) || (choice?.text ?? story.text)?.slice(0, 40) || 'Рассказ'}
            </Button>
            <div className="book-grid">{positions(story.photos, choice?.photoOrder).map(id => <button key={id} type="button" aria-label={`Фото ${++counter}`}
              aria-pressed={!removed.has(id)} onClick={() => select({ type: 'photo', id })}><>{thumbnail(id)}</></button>)}</div>
          </div>
        })}
      </section>
    })}
    <Button variant="link" onClick={refresh}>Обновить состав</Button>
  </>
}

export function Compare({ content, draft }: { content: PhotoBookAuthor['content']; draft: Draft }) {
  const { edits } = draft
  return <div className="book-list">
    <div><Typography as="span" variant="memoryBodyMedium">{edits.title ?? content.title}</Typography></div>
    <div><Typography as="span" variant="memoryBodyMedium">{styles[draft.theme]}</Typography></div>
    <div><Typography as="span" variant="memoryBodyMedium">{formatLabel(edits.format)}</Typography></div>
    <div><Typography as="span" variant="memoryBodyMedium">{(Object.keys(labels) as (keyof PhotoBookSettings)[]).filter(key => draft.settings[key]).map(key => labels[key]).join(' · ')}</Typography></div>
    {[edits.subtitle, edits.dedication, edits.closing, ...edits.stories?.map(s => s.text) ?? [],
      ...edits.photos?.map(p => p.caption) ?? [], ...edits.chapters?.flatMap(c => [c.title, c.caption, c.quote]) ?? []].filter(Boolean).map((text, i) => <div key={i}><Typography as="span" variant="memoryBodyMedium">{text}</Typography></div>)}
  </div>
}
