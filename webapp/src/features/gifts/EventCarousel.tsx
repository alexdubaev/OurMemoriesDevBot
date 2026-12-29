import type { GiftEventPage } from '@web-app-demo/contracts'
import { useRef, type PointerEvent } from 'react'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { postcardArtworkUrl } from '@/features/postcards'

// Summaries contain no postcard, photo or age. These are decorative catalogue
// illustrations. Only opening the event retrieves the actual invitation.
const covers = ['birthday-8', 'birthday-1', 'birthday-5', 'birthday-3', 'birthday-7']
const dateFormat = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' })

export function EventCarousel({ events, selected, select, open, busy }: {
  events: GiftEventPage['events']
  selected?: string
  select: (id: string) => void
  open: (id: string) => void
  busy: boolean
}) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null)
  const dragged = useRef(false)
  const index = Math.max(0, events.findIndex(event => event.id === selected))
  const item = events[index]
  if (!item) return null
  const first = Math.max(0, Math.min(index - 2, events.length - 5))
  const position = (i: number) => `${i + 1} из ${events.length}`
  const date = dateFormat.format(new Date(item.date))
  const move = (offset: number) => {
    const next = events[index + offset]
    if (next) select(next.id)
  }
  function drag(e: PointerEvent<HTMLButtonElement>) {
    if (start.current?.id !== e.pointerId) return
    const dx = e.clientX - start.current.x
    const dy = e.clientY - start.current.y
    if (Math.hypot(dx, dy) > 8) dragged.current = true
    if (e.type === 'pointerup') {
      start.current = null
      if (Math.abs(dx) > Math.max(32, Math.abs(dy))) move(dx < 0 ? 1 : -1)
    }
  }
  return <section className="wish-carousel" aria-label="Праздники">
    <button className="wish-cover" type="button" disabled={busy}
      aria-label={`Открыть праздник «${item.title}», ${date}, ${position(index)}`}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return
        dragged.current = false
        start.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={drag} onPointerUp={drag}
      onPointerCancel={() => { start.current = null; dragged.current = true }}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        move(e.key === 'ArrowLeft' ? -1 : 1)
      }}
      onClick={e => { if (!dragged.current || e.detail === 0) open(item.id) }}>
      <img alt="" draggable={false} src={postcardArtworkUrl(covers[index % covers.length], true)}/>
      <span aria-live="polite" aria-atomic="true">
        <Text as="span" variant="memoryBodyMedium">{item.title}</Text>
        <Text as="span" variant="memoryBody">{date}</Text>
      </span>
      <WebpIcon name="chevron" size={18} decorative/>
    </button>
    {events.length > 1 && <div role="group" aria-label="Выбор праздника" className="wish-dots">
      {events.slice(first, first + 5).map((event, offset) =>
        <button type="button" key={event.id} aria-label={`${event.title}, ${position(first + offset)}`}
          aria-pressed={event.id === item.id} disabled={busy} onClick={() => select(event.id)}/>)}
    </div>}
  </section>
}
