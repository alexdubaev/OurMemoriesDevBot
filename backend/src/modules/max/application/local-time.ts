const day = 86400_000

function local(now: Date, timeZone: string) {
  const values = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(now)
  return values.replace(' ', 'T')
}

export const today = (now: Date, zone: string) => local(now, zone).slice(0, 10)
export const awake = (now: Date, zone: string) => {
  const hour = Number(local(now, zone).slice(11, 13))
  return hour >= 9 && hour < 20
}

export function localHour(date: string, zone: string, hour: number) {
  const target = Date.parse(date) + hour * 3600000
  let instant = target
  // Resolve the offset at the target, including an intervening transition to daylight saving.
  for (let i = 0; i < 3; i++) instant += target - Date.parse(local(new Date(instant), zone) + 'Z')
  return new Date(instant)
}

export function nextQuestion(now: Date, zone: string, days: number) {
  const date = new Date(Date.parse(today(now, zone)) + days * day).toISOString().slice(0, 10)
  return localHour(date, zone, 10)
}
