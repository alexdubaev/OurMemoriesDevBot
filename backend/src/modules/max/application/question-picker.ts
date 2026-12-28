import { prompts, type Prompt, type Season } from './question-catalog'

const byId = new Map(prompts.map(p => [p.id, p]))
export function promptById(id: string | null) {
  return id === null ? undefined : byId.get(id)
}

// Approximate hemisphere from the representative location of the family's IANA zone (zone.tab).
// Include legacy ICU names. UTC, offsets and unknown locations use the northern calendar.
const south = new Set([
  ...'Blantyre Brazzaville Bujumbura Dar_es_Salaam Gaborone Harare Johannesburg Kigali Kinshasa Luanda Lubumbashi Lusaka Maputo Maseru Mbabane Nairobi Windhoek'.split(' ').map(city => 'Africa/' + city),
  ...'Araguaina Asuncion Bahia Belem Buenos_Aires Campo_Grande Catamarca Cordoba Coyhaique Cuiaba Eirunepe Fortaleza Guayaquil Jujuy La_Paz Lima Maceio Manaus Mendoza Montevideo Noronha Porto_Velho Punta_Arenas Recife Rio_Branco Santarem Santiago Sao_Paulo'.split(' ').map(city => 'America/' + city),
  ...'Apia Auckland Bougainville Chatham Easter Efate Enderbury Fakaofo Fiji Funafuti Galapagos Gambier Guadalcanal Kanton Marquesas Nauru Niue Norfolk Noumea Pago_Pago Pitcairn Port_Moresby Rarotonga Tahiti Tongatapu Wallis'.split(' ').map(city => 'Pacific/' + city),
  'Asia/Dili', 'Asia/Jakarta', 'Asia/Jayapura', 'Asia/Makassar', 'Asia/Pontianak',
  'Atlantic/South_Georgia', 'Atlantic/St_Helena', 'Atlantic/Stanley',
])
function southern(zone: string) {
  return /^(Australia|Antarctica|America\/Argentina)\//.test(zone) ||
    (zone.startsWith('Indian/') && zone !== 'Indian/Maldives') || south.has(zone)
}

export function questionContext(now: Date, timezone: string, birth: Date | null) {
  const calendar = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric' })
  const local = calendar.formatToParts(now)
  const part = (name: string) => Number(local.find(p => p.type === name)!.value)
  const year = part('year'), month = part('month'), day = part('day')
  const seasons: Season[] = ['winter', 'spring', 'summer', 'autumn']
  const shift = southern(calendar.resolvedOptions().timeZone) ? 2 : 0
  const season = seasons[(Math.floor(month / 3) + shift) % 4]!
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
  const seasonal = pool.find(p => p.season !== null)
  const age = pool.find(p => !p.season && p.until !== null)
  const shared = pool.find(p => !p.season && p.until === null)
  // Start with a familiar question. Offer the current season after the first two turns.
  if (seen.size >= 2 && seasonal) return seasonal
  if (seen.size % 2 && shared) return shared
  return age ?? shared ?? seasonal
}
