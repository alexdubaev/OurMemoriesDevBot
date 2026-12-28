import { useEffect, useState } from 'react'
import type { ChildDto } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import { firstYearReminder } from './first-year'
import './questions.css'

type Props = {
  profiles: readonly ChildDto[]
  timezone: string
  scope: string
  onPhoto?: (childId: string) => void
}

export function FirstYearReminders({ profiles, timezone, scope, onPhoto }: Props) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const tick = () => setNow(new Date())
    const timer = window.setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return <>{profiles.map(child => {
    const item = firstYearReminder(child.birthDate, timezone, now)
    if (!item) return null
    const storageKey = 'memoly:first-year:' + scope + ':' + child.id
    return <Reminder key={storageKey + ':' + item.month} item={item} name={child.name} storageKey={storageKey}
      add={onPhoto ? () => onPhoto(child.id) : undefined} />
  })}</>
}

function Reminder({ item, storageKey, name, add }: {
  item: NonNullable<ReturnType<typeof firstYearReminder>>
  storageKey: string
  name: string
  add?: () => void
}) {
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(storageKey) === String(item.month) } catch { return false }
  })
  if (hidden) return null
  function dismiss() {
    setHidden(true)
    try { localStorage.setItem(storageKey, String(item.month)) } catch { /* Keep it dismissed for this visit. */ }
  }
  return <aside className="little-chat first-year-note" aria-label="Первый год">
    <Typography as="p" variant="memoryMeta">{name} · {item.label}</Typography>
    <Typography as="p" variant="memoryBodyMedium">{item.title}</Typography>
    <Typography as="p" variant="memoryBody">{item.idea}</Typography>
    <div>
      {add && <button className="little-submit" type="button" onClick={add}>
        <Typography as="span" variant="memoryButton">Добавить фото</Typography>
      </button>}
      <button type="button" onClick={dismiss}><Typography as="span" variant="memoryButton">Скрыть</Typography></button>
    </div>
  </aside>
}
