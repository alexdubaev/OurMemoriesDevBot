import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { caption } from './caption'
import { getTemplate, seriesNames, templates, type PostcardData } from './catalog'
import { Postcard } from './Postcard'
import { PostcardScreen } from './PostcardScreen'

export function DesignPicker({ data, series, cancel, choose }: {
  data: PostcardData; series?: readonly string[]; cancel: () => void; choose: (next: PostcardData) => void
}) {
  const initial = getTemplate(data.templateId)
  const invitation = initial.layout === 'invitation'
  const choices = [...new Set(series ?? Object.keys(seriesNames))].map(key => ({
    key, designs: templates.filter(t => t.series === key && (t.layout === 'invitation') === invitation),
  })).filter(choice => choice.designs.length)
  const all = invitation && choices.length > 1
  const [current, setCurrent] = useState(initial)
  const [filter, setFilter] = useState(all ? 'all' : initial.series)
  const [withPhoto, setWithPhoto] = useState(true)
  const designs = choices.flatMap(choice => choice.designs)
  const items = filter === 'all' ? designs : designs.filter(t => t.series === filter)
  const index = items.findIndex(t => t.id === current.id)
  const strip = useRef<HTMLDivElement>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  // The chosen illustration can belong to a different series than the event.
  const source = useMemo(() => invitation ? { ...data, occasion: caption(data).occasion } : data, [data, invitation])
  const draft = useMemo(() => ({ ...source, templateId: current.id }), [source, current])
  const samples = useMemo(() => Object.fromEntries(templates.map(t => [t.id, {
    ...source, templateId: t.id, photo: withPhoto ? source.photo : undefined,
  }])), [source, withPhoto])
  const move = (offset: number) => setCurrent(items[(index + offset + items.length) % items.length])
  useLayoutEffect(() => {
    const active = strip.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
    active?.scrollIntoView({ block: 'nearest', inline: 'center' })
    if (strip.current?.contains(document.activeElement)) active?.focus({ preventScroll: true })
  }, [current, filter])
  return <PostcardScreen title="Дизайн открытки" className="pc-design" back={cancel} actions={
    <button className="pc-primary" type="button" onClick={() => choose(draft)}><Text variant="memoryButton">Применить дизайн</Text></button>
  }>
    {choices.length > 1 && <select aria-label="Серия" value={filter}
      onChange={e => {
        const key = e.target.value
        setFilter(key)
        if (key !== 'all' && key !== current.series) setCurrent(designs.find(t => t.series === key)!)
      }}>
      {all && <option value="all">Все дизайны · {designs.length}</option>}
      {choices.map(({ key, designs }) => <option key={key} value={key}>{seriesNames[key]} · {designs.length}</option>)}
    </select>}
    <div className="pc-proof" onTouchStart={e => {
      const touch = e.touches[0]
      start.current = e.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null
    }} onTouchEnd={e => {
      if (!start.current) return
      const dx = e.changedTouches[0].clientX - start.current.x
      const dy = e.changedTouches[0].clientY - start.current.y
      start.current = null
      if (Math.abs(dx) > Math.max(40, Math.abs(dy) * 1.5)) move(dx > 0 ? -1 : 1)
    }}>
      <Postcard data={draft}/>
    </div>
    <div className="pc-design-nav">
      <button type="button" aria-label="Предыдущий дизайн" className="pc-back" onClick={() => move(-1)}>
        <WebpIcon name="chevron" decorative size={18}/>
      </button>
      <div aria-live="polite">
        <Text variant="memoryBodyMedium">{current.name}</Text>
        <Text variant="memoryCaption">{seriesNames[current.series]} · {index + 1} из {items.length}</Text>
      </div>
      <button type="button" aria-label="Следующий дизайн" onClick={() => move(1)}>
        <WebpIcon name="chevron" decorative size={18}/>
      </button>
    </div>
    <div className="pc-samples" role="group" aria-label="Оформление" ref={strip}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        move(e.key === 'ArrowLeft' ? -1 : 1)
      }}>
      {items.map(t => <button key={t.id} type="button" aria-label={t.name} aria-pressed={t.id === current.id}
        tabIndex={t.id === current.id ? 0 : -1} onClick={() => setCurrent(t)}>
        <Postcard thumbnail data={samples[t.id]}/>
      </button>)}
    </div>
    {data.photo && <label className="pc-toggle"><input type="checkbox" checked={withPhoto}
      onChange={e => setWithPhoto(e.target.checked)}/><Text variant="memoryCaption">Показывать фото в миниатюрах</Text></label>}
  </PostcardScreen>
}
