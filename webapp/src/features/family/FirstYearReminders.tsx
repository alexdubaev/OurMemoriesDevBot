import copy from '@/content/ru'
import { useEffect, useState } from 'react'
import type { ChildDto } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import { subscribePrivateCacheInvalidation } from '@/platform/persistence/private-cache'
import { firstYearReminder } from './first-year'
import './questions.css'

// Shared between feed and family only for this visit. Never persist child or account identifiers.
const dismissed = new Map<string, number>()
subscribePrivateCacheInvalidation(() => dismissed.clear())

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
  for (const child of profiles) {
    const item = firstYearReminder(child.birthDate, timezone, now)
    if (!item) continue
    const reminderKey = 'memoly:first-year:' + scope + ':' + child.id
    if (dismissed.get(reminderKey) === item.month) continue
    return <Reminder key={reminderKey + ':' + item.month} item={item} name={child.name} reminderKey={reminderKey}
      add={onPhoto ? () => onPhoto(child.id) : undefined} />
  }
  return null
}

function Reminder({ item, reminderKey, name, add }: {
  item: NonNullable<ReturnType<typeof firstYearReminder>>
  reminderKey: string
  name: string
  add?: () => void
}) {
  const [hidden, setHidden] = useState(() => dismissed.get(reminderKey) === item.month)
  if (hidden) return null
  function dismiss() {
    setHidden(true)
    dismissed.set(reminderKey, item.month)
  }
  return <aside className="little-chat first-year-note" aria-label="Первый год">
    <Typography as="p" variant="memoryMeta">{name} · {item.label}</Typography>
    <Typography as="p" variant="memoryBodyMedium">{item.title}</Typography>
    <Typography as="p" variant="memoryBody">{item.idea}</Typography>
    <div>
      {add && <button className="little-submit" type="button" onClick={() => { dismiss(); add() }}>
        <Typography as="span" variant="memoryButton">{copy.addPhoto}</Typography>
      </button>}
      <button type="button" onClick={dismiss}><Typography as="span" variant="memoryButton">{copy.hide}</Typography></button>
    </div>
  </aside>
}
