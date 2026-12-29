import {
  giftEventPageSchema, giftInvitationPageSchema, type GiftInvitationAction, type GiftEventAction,
  type GiftEventCard, type GiftEventPage, type GiftInvitationPage,
} from '@web-app-demo/contracts'
import type { AuthenticatedTransport } from '@/platform/api'
import { eventPrefix } from '@/platform/app-routes'
import type { PostcardData } from '@/features/postcards'

export type GiftItem = GiftEventPage['gifts'][number]
export type GuestItem = GiftInvitationPage['gifts'][number]
export type SelectedEvent = NonNullable<GiftEventPage['event']>
export type FamilySource = {
  familyId: string; accountId: string; childId: string; transport: AuthenticatedTransport; scopeKey: string
}
export const unavailable = 'Приглашение больше не действует. Попросите организатора прислать новое'
export const conflict = 'Список изменился. Проверьте данные и подтвердите ещё раз.'
export const disconnected = 'Проверьте соединение и повторите попытку.'

export function statusOf(error: unknown) {
  return typeof error === 'object' && error && 'status' in error ? Number(error.status) : 0
}

export function failure(error: unknown) {
  const status = statusOf(error)
  if (status === 409) return conflict
  if (status === 422) return 'Проверьте поля и размер фотографии.'
  if (status === 429) return 'Слишком много запросов. Попробуйте через минуту.'
  return disconnected
}

async function post(path: string, input: GiftInvitationAction | GiftEventAction, signal?: AbortSignal) {
  const response = await fetch('/api/v1/free-wishlist/' + path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  })
  if (!response.ok) throw response
  return response.json()
}

export async function visit(input: GiftInvitationAction, signal?: AbortSignal) {
  return giftInvitationPageSchema.parse(await post('invitation', input, signal))
}

export async function manage(source: FamilySource | undefined, input: GiftEventAction, signal?: AbortSignal) {
  if (!source) return giftEventPageSchema.parse(await post('events', input, signal))
  return source.transport.request('/api/v1/gift-events/' + encodeURIComponent(source.familyId), giftEventPageSchema, {
    method: 'POST', body: { ...input, childId: source.childId }, signal, timeoutMs: 20000,
  })
}

// Keep the same request ID only for a verbatim retry. In-memory, local to the current editor.
export function idempotentRequest() {
  let signature = ''
  let requestId = ''
  return (input: unknown) => {
    const next = JSON.stringify(input)
    if (signature !== next) {
      signature = next
      requestId = crypto.randomUUID()
    }
    return requestId
  }
}

export function parseRubles(value: string) {
  const match = /^(\d{1,10})(?:[,.](\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) || null
}

export const rubles = (value: number) => String(value / 100).replace('.', ',')
export const money = (value: number) => (value / 100).toLocaleString('ru-RU', {
  minimumFractionDigits: value % 100 ? 2 : 0, maximumFractionDigits: 2,
}) + ' ₽'

export const occasions = { birthday: 'День рождения', newYear: 'Новый год', birth: 'Рождение ребёнка', christening: 'Крестины', other: 'Свой повод' }
export function postcard(card: GiftEventCard, token?: string | null): PostcardData {
  return {
    templateId: card.templateId, title: card.title, date: card.date, age: card.age?.toString(),
    occasion: card.occasionLabel ?? occasions[card.occasion], message: card.message, photo: card.photo ?? undefined,
    url: token ? eventPrefix + token : undefined,
  }
}

export function appendPage<T extends { id: string }>(current: T[], next: T[]) {
  return [...new Map([...current, ...next].map(gift => [gift.id, gift])).values()]
}

export type Birthday = { date: string; age: number }
export function nextBirthday(birthDate?: string | null, timeZone?: string): Birthday | undefined {
  if (!birthDate) return
  const today = new Date().toLocaleDateString('sv-SE', { timeZone })
  const born = new Date(birthDate)
  const anniversary = (year: number) => {
    const month = born.getUTCMonth()
    const day = Math.min(born.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate())
    return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10)
  }
  let year = Math.max(Number(today.slice(0, 4)), born.getUTCFullYear() + 1)
  if (anniversary(year) < today) year++
  return { date: anniversary(year), age: year - born.getUTCFullYear() }
}
