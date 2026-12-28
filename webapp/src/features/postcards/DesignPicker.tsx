import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { getTemplate, seriesNames, templates, type PostcardData } from './catalog'
import { Postcard } from './Postcard'
import { PostcardScreen } from './PostcardScreen'

export function DesignPicker({ data, series, cancel, choose }: {
  data: PostcardData; series?: readonly string[]; cancel: () => void; choose: (next: PostcardData) => void
}) {
  const [current, setCurrent] = useState(getTemplate(data.templateId))
  const [withPhoto, setWithPhoto] = useState(true)
  const choices = Object.keys(seriesNames).filter(key => !series || series.includes(key))
  const items = templates.filter(t => t.series === current.series)
  const index = items.findIndex(t => t.id === current.id)
  const strip = useRef<HTMLDivElement>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const draft = useMemo(() => ({ ...data, templateId: current.id }), [data, current])
  const move = (offset: number) => setCurrent(items[(index + offset + items.length) % items.length])
  useLayoutEffect(() => {
    const active = strip.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
    active?.scrollIntoView({ block: 'nearest', inline: 'center' })
    if (strip.current?.contains(document.activeElement)) active?.focus({ preventScroll: true })
  }, [current])
  return <PostcardScreen title="Дизайн открытки" className="pc-design" back={cancel} actions={
    <button className="pc-primary" type="button" onClick={() => choose(draft)}><Text variant="memoryButton">Применить дизайн</Text></button>
  }>
    {choices.length > 1 && <select aria-label="Серия" value={current.series}
      onChange={e => setCurrent(templates.find(t => t.series === e.target.value)!)}>
      {choices.map(key => <option key={key} value={key}>{seriesNames[key]}</option>)}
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
        <Text variant="memoryCaption">{index + 1} из {items.length}</Text>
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
        <Postcard thumbnail data={{ ...data, templateId: t.id, photo: withPhoto ? data.photo : undefined }}/>
      </button>)}
    </div>
    {data.photo && <label className="pc-toggle"><input type="checkbox" checked={withPhoto}
      onChange={e => setWithPhoto(e.target.checked)}/><Text variant="memoryCaption">Показывать фото в миниатюрах</Text></label>}
  </PostcardScreen>
}
