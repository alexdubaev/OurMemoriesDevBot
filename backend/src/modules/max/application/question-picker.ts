import { prompts, type Prompt, type Season } from './question-catalog'

const byId = new Map(prompts.map(p => [p.id, p]))
export function promptById(id: string | null) {
  return id === null ? undefined : byId.get(id)
}

export function questionContext(now: Date, timezone: string, birth: Date | null) {
  const local = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(now)
  const part = (name: string) => Number(local.find(p => p.type === name)!.value)
  const year = part('year'), month = part('month'), day = part('day')
  const seasons: Season[] = ['winter', 'spring', 'summer', 'autumn']
  const season = seasons[Math.floor(month / 3) % 4]!
  // Prisma @db.Date is a calendar date, not an instant in the family's timezone.
  let months: number | null = null
  if (birth) {
    const anniversary = Math.min(birth.getUTCDate(), new Date(Date.UTC(year, month, 0)).getUTCDate())
    const age = (year - birth.getUTCFullYear()) * 12 + month - 1 - birth.getUTCMonth() - Number(day < anniversary)
    if (age >= 0) months = age
  }
  return { months, season }
}

type Context = ReturnType<typeof questionContext>
export function eligible(p: Prompt, { months, season }: Context) {
  return (!p.season || p.season === season) &&
    (p.until === null || (months !== null && months >= p.min && months < p.until))
}

export function pickPrompt(seenIds: readonly string[], context: Context): Prompt | undefined {
  const seen = new Set(seenIds)
  const available = prompts.filter(p => !seen.has(p.id) && eligible(p, context))
  const previous = promptById(seenIds.at(-1) ?? null)
  const freshTopic = available.filter(p => p.topic !== previous?.topic)
  const pool = freshTopic.length ? freshTopic : available
  const seasonal = pool.filter(p => p.season !== null)
  const age = pool.filter(p => !p.season && p.until !== null)
  const shared = pool.filter(p => !p.season && p.until === null)
  // Start close to the child's age. Mix in seasonal and family stories without losing short age windows.
  if (seen.size % 5 === 1 && seasonal.length) return seasonal[0]
  if (seen.size % 3 === 2 && shared.length) return shared[0]
  return age[0] ?? shared[0] ?? seasonal[0]
}
