import { createHash } from 'node:crypto'
import type { WishlistMetric } from '@web-app-demo/contracts'
import type { PrismaTransactionClient } from '../../../idempotency'
import type { DbClient } from '../../../db'

type IntroEvent = 'start' | 'dialogue' | 'demo' | 'family' | 'profile' | 'first' | 'card' | 'repeat' |
  'invited' | 'accepted' | 'feed' | 'return1' | 'return7' | 'return30' | 'skip' | 'decline' | 'error' | 'existing'
type Row = { actor: string; event: string; source: string; at: Date }
const digest = (id: string) => createHash('sha256').update('max-intro:' + id).digest('hex')

export async function metric(db: Pick<PrismaTransactionClient, 'maxMetric'>, user: string,
  input: IntroEvent | WishlistMetric, family?: string, unique?: string) {
  const actor = digest(user)
  const cohort = family ? digest(family) : null
  const event = typeof input === 'string' ? input : input.event
  const source = typeof input !== 'string' ? input.source : input === 'demo' ? 'demo'
    : ['invited', 'accepted', 'feed'].includes(input) ? 'invite' : 'ordinary'
  const once = unique ? digest([actor, cohort, source, event, unique].join(':')) : null
  await db.maxMetric.createMany({ data: [{ source, event, actor, cohort, once }], skipDuplicates: true })
}

export async function recordVisit(db: DbClient, user: string, existing: boolean, now: Date) {
  const first = await db.maxMetric.findFirst({ where: { actor: digest(user), event: { in: ['start', 'existing'] } }, orderBy: { at: 'asc' } })
  if (!first) await metric(db, user, existing ? 'existing' : 'start', undefined, 'once')
  else {
    const day = Math.floor((now.getTime() - first.at.getTime()) / 86400000)
    if (day === 1 || day === 7 || day === 30) await metric(db, user, `return${day}`, undefined, 'once')
  }
}

export function summarizeIntroduction(events: readonly Row[]) {
  const users = new Map<string, Map<string, number>>()
  const counts: Record<string, number> = {}
  for (const { actor, source, event, at } of events) {
    const key = source + '.' + event
    counts[key] = (counts[key] ?? 0) + 1
    if (source !== 'ordinary') continue
    const times = users.get(actor) ?? new Map<string, number>()
    times.set(event, Math.min(times.get(event) ?? Infinity, at.getTime()))
    users.set(actor, times)
  }
  const parents = [...users.values()].filter(row => row.has('start'))
  const reached = (event: string) => parents.filter(row => row.has(event)).length
  const times = parents.filter(row => row.has('card') && row.has('first'))
    .map(row => (row.get('card')! - row.get('start')!) / 1000).sort((a, b) => a - b)
  const middle = Math.floor(times.length / 2)
  const steps = ['start', 'dialogue', 'profile', 'first', 'card']
  return { counts, parents: parents.length, conversion: parents.length ? reached('first') / parents.length : null,
    medianSeconds: times.length ? (times[middle]! + times[Math.floor((times.length - 1) / 2)]!) / 2 : null,
    p90Seconds: times[Math.ceil(times.length * 0.9) - 1] ?? null,
    losses: Object.fromEntries(steps.slice(1).map((step, index) => [step, parents.filter(p => p.has(steps[index]!) && !p.has(step)).length])) }
}

export async function firstPublication(db: Pick<PrismaTransactionClient, 'maxMetric' | 'memory'>, userId: string) {
  const start = await db.maxMetric.findFirst({
    where: { actor: digest(userId), event: { in: ['start', 'existing'] } }, orderBy: { at: 'asc' }, select: { at: true },
  })
  if (!start) return null
  return db.memory.findFirst({
    where: { authorId: userId, firstPublishedAt: { gte: start.at } },
    orderBy: [{ firstPublishedAt: 'asc' }, { createdSequence: 'asc' }],
    select: { id: true, familyId: true, deletedAt: true, status: true },
  })
}

// Aggregate from the publication ledger so ordinary captures and explicit question replies count too.
export async function introductionReport(db: DbClient) {
  const rows = await db.maxMetric.findMany({ select: { actor: true, source: true, event: true, at: true, cohort: true } })
  const publications = await db.$queryRaw<Row[]>`
    WITH visits AS (
      SELECT actor, min(at) AS started FROM max_metrics
      WHERE source = 'ordinary' AND event IN ('start', 'existing') GROUP BY actor
    )
    SELECT v.actor, 'ordinary' AS source, m.first_published_at AS at,
      CASE WHEN row_number() OVER (PARTITION BY v.actor ORDER BY m.first_published_at, m.created_sequence) = 1
        THEN 'first' ELSE 'repeat' END AS event
    FROM memories m JOIN visits v
      ON v.actor = encode(sha256(convert_to('max-intro:' || m.author_id::text, 'UTF8')), 'hex')
    WHERE m.first_published_at >= v.started`
  // Archived TEST runs can still have anonymous metrics after their source archive was purged.
  const accounted = new Set(publications.map(p => p.actor))
  const events = rows.filter(r => !accounted.has(r.actor) || (r.event !== 'first' && r.event !== 'repeat'))
  const candidates = await db.$queryRaw<{ id: string; created_at: Date }[]>`
    SELECT f.id, f.created_at FROM families f JOIN memories m ON m.family_id = f.id
    WHERE m.first_published_at >= f.created_at AT TIME ZONE 'UTC'
      AND m.first_published_at < (f.created_at AT TIME ZONE 'UTC') + INTERVAL '7 days'
    GROUP BY f.id HAVING count(*) >= 3 AND count(DISTINCT (m.first_published_at AT TIME ZONE f.timezone)::date) >= 2`
  const viewed = new Map(rows.filter(r => r.event === 'feed').map(r => [r.cohort, r.at]))
  return { ...summarizeIntroduction([...events, ...publications]), activatedFamilies: candidates.filter(f => {
    const at = viewed.get(digest(f.id))
    return at && at >= f.created_at && at.getTime() - f.created_at.getTime() < 7 * 86400000
  }).length }
}
