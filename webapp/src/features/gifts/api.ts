import {
  giftMetadataResponseSchema,
  giftSharesResponseSchema,
  giftShareCreatedSchema,
  guestGiftsResponseSchema,
  giftListResponseSchema,
  giftMutationResponseSchema,
  type CreateGiftRequest,
  type UpdateGiftRequest,
} from '@web-app-demo/contracts'

import type { AuthenticatedTransport } from '@/platform/api'

const giftsPath = (familyId: string) => `/api/v1/families/${encodeURIComponent(familyId)}/gifts`
const giftPath = (familyId: string, giftId: string) => `${giftsPath(familyId)}/${encodeURIComponent(giftId)}`

/** Gift photos are shown from the smaller `preview` variant of the private media. */
export const giftPhotoPath = (familyId: string, mediaId: string) =>
  `/api/v1/families/${encodeURIComponent(familyId)}/media/${encodeURIComponent(mediaId)}/content?variant=preview`

export function loadGifts(transport: AuthenticatedTransport, familyId: string, signal?: AbortSignal) {
  return transport.request(giftsPath(familyId), giftListResponseSchema, { signal, timeoutMs: 15_000 })
}

export function loadGiftMetadata(transport: AuthenticatedTransport, familyId: string, url: string, signal?: AbortSignal) {
  return transport.request(`${giftsPath(familyId)}/metadata`, giftMetadataResponseSchema, {
    method: 'POST', body: { url }, signal, timeoutMs: 9_000,
  })
}

export function createGift(
  transport: AuthenticatedTransport,
  familyId: string,
  input: CreateGiftRequest,
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  return transport.request(giftsPath(familyId), giftMutationResponseSchema, {
    method: 'POST', body: input, headers: { 'Idempotency-Key': idempotencyKey }, signal, timeoutMs: 15_000,
  })
}

export function updateGift(
  transport: AuthenticatedTransport,
  familyId: string,
  giftId: string,
  input: UpdateGiftRequest,
  signal?: AbortSignal,
) {
  return transport.request(giftPath(familyId, giftId), giftMutationResponseSchema, {
    method: 'PATCH', body: input, signal, timeoutMs: 15_000,
  })
}

/** The server answers 204 without a body, so the response is not parsed. */
export async function deleteGift(
  transport: AuthenticatedTransport,
  familyId: string,
  giftId: string,
  version: number,
  signal?: AbortSignal,
) {
  await transport.raw(giftPath(familyId, giftId), {
    method: 'DELETE', headers: { 'If-Match': String(version) }, signal, timeoutMs: 15_000,
  })
}

const versionAction = (
  method: 'POST' | 'DELETE',
  suffix: 'reservation' | 'purchase',
) => (
  transport: AuthenticatedTransport,
  familyId: string,
  giftId: string,
  expectedVersion: number,
  signal?: AbortSignal,
) => transport.request(`${giftPath(familyId, giftId)}/${suffix}`, giftMutationResponseSchema, {
  method, body: { expectedVersion }, signal, timeoutMs: 15_000,
})

export const reserveGift = versionAction('POST', 'reservation')
export const cancelGiftReservation = versionAction('DELETE', 'reservation')
export const markGiftBought = versionAction('POST', 'purchase')
export const unmarkGiftBought = versionAction('DELETE', 'purchase')

export function loadGiftShares(transport: AuthenticatedTransport, familyId: string, signal?: AbortSignal, childId?: string) {
  return transport.request(`${giftsPath(familyId)}/shares${childId ? `?childId=${encodeURIComponent(childId)}` : ''}`, giftSharesResponseSchema, { signal, timeoutMs: 15_000 })
}

export function createGiftShare(transport: AuthenticatedTransport, familyId: string, childId?: string, group = false) {
  return transport.request(`${giftsPath(familyId)}/shares`, giftShareCreatedSchema, { method: 'POST', body: { ...(childId ? { childId } : {}), ...(group ? { group } : {}) }, timeoutMs: 15_000 })
}

export async function revokeGiftShare(transport: AuthenticatedTransport, familyId: string, shareId: string) {
  await transport.raw(`${giftsPath(familyId)}/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE', timeoutMs: 15_000 })
}

export function guestGifts(
  transport: AuthenticatedTransport,
  token: string,
  change?: { action: 'reserve' | 'cancel'; giftId: string; expectedVersion: number },
) {
  return transport.request(`/api/v1/gift-guest/${change?.action ?? 'open'}`, guestGiftsResponseSchema, {
    method: 'POST',
    body: change ? { token, giftId: change.giftId, expectedVersion: change.expectedVersion } : { token },
    timeoutMs: 15_000,
  })
}
