import type { CreateGiftRequest, GiftDto, GiftMetadataResponse, UpdateGiftRequest,
  GiftEventPage, GiftEventAction, GiftInvitationPage, GiftInvitationAction } from '@web-app-demo/contracts'
import type { FamilyAccess, FamilyScope } from '../../families'
import type { GiftActor, GiftReservationState, ReservationDecision } from '../domain/gift-rules'

export type GiftIdempotency = { key: string; payloadHash: string; now: Date }

export interface GiftEvents {
  manage(actor: { scope: FamilyScope; access: FamilyAccess; secret: string } | { session: string }, input: GiftEventAction): Promise<GiftEventPage>
  visit(session: string, input: GiftInvitationAction): Promise<GiftInvitationPage>
}

export interface GiftRepository {
  /** Gifts of the family's first child: unbought by createdAt desc, then bought by boughtAt desc. */
  list(scope: FamilyScope): Promise<GiftDto[]>
  create(
    scope: FamilyScope,
    input: CreateGiftRequest,
    idempotency: GiftIdempotency,
    ownerHash?: string,
  ): Promise<{ gift: GiftDto; replayed: boolean }>
  update(scope: FamilyScope, giftId: string, input: UpdateGiftRequest, now: Date): Promise<GiftDto>
  remove(scope: FamilyScope, giftId: string, expectedVersion: number, now: Date): Promise<void>
  /** Locks the scope and the gift, asks `decide` for the change and applies it in one transaction. */
  changeReservation(
    scope: FamilyScope,
    giftId: string,
    decide: (gift: GiftReservationState, actor: GiftActor) => ReservationDecision,
  ): Promise<GiftDto>
}
export type GiftMetadataProvider = { resolve(url: string): Promise<GiftMetadataResponse> }

export type GuestChange = { action: 'reserve' | 'cancel'; giftId: string; expectedVersion: number }
export interface GiftSharing {
  create(scope: FamilyScope, childId?: string, group?: boolean): Promise<{ token: string }>
  list(scope: FamilyScope, childId?: string): Promise<{ shares: Array<{
    id: string; name: string | null; group?: boolean; createdAt: string; expiresAt: string
  }> }>
  revoke(scope: FamilyScope, id: string): Promise<void>
  preview(identityId: string, token: string, giftId: string): Promise<ReadableStream<Uint8Array>>
  visit(identityId: string, token: string, change?: GuestChange): Promise<{ gifts: Array<{
    id: string; title: string; url: string; price: string | null; version: number; status: 'mine' | 'taken' | 'free'
  }> }>
}
