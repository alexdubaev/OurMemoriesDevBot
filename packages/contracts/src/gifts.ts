import { z } from 'zod'
import { ifMatchVersionHeadersSchema } from './memories'

export const giftPrioritySchema = z.enum(['low', 'normal', 'high'])
export type GiftPriority = z.infer<typeof giftPrioritySchema>

const giftUuidSchema = z.uuid().toLowerCase()
const isoSchema = z.string().datetime({ offset: true })
const versionSchema = z.number().int().positive()

export function isAllowedGiftUrl(value: string): boolean {
  if (/[\p{Cc}\s]/u.test(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
  } catch {
    return false
  }
}

export const giftTitleSchema = z.string().trim().min(1).max(120)
export const giftUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(isAllowedGiftUrl, 'Нужна ссылка на товар, которая начинается с http:// или https://')
export const giftPriceSchema = z.string().trim().min(1).max(30)

export const giftMetadataRequestSchema = z.object({ url: giftUrlSchema }).strict()
export const giftMetadataResponseSchema = z.object({
  status: z.enum(['ready', 'partial', 'unavailable', 'unsupported']),
  title: giftTitleSchema.nullable(),
  price: giftPriceSchema.nullable(),
  photo: z.object({ contentType: z.literal('image/webp'), dataBase64: z.string().max(700_000) }).strict().nullable(),
}).strict().superRefine((response, context) => {
  if (response.status === 'ready' && (!response.title || !response.photo)) {
    context.addIssue({ code: 'custom', message: 'Ready metadata must include a title and photo' })
  }
  if (response.status === 'partial' && !response.title && !response.photo) {
    context.addIssue({ code: 'custom', message: 'Partial metadata must include a title or photo' })
  }
  if ((response.status === 'unavailable' || response.status === 'unsupported')
    && (response.title || response.price || response.photo)) {
    context.addIssue({ code: 'custom', message: 'Unavailable metadata must be empty' })
  }
})

export const giftsParamsSchema = z.object({ familyId: giftUuidSchema }).strict()
export const giftParamsSchema = z.object({ familyId: giftUuidSchema, giftId: giftUuidSchema }).strict()

export const giftReservationDtoSchema = z
  .object({
    userId: z.uuid(),
    name: z.string(),
    reservedAt: isoSchema,
    boughtAt: isoSchema.nullable(),
  })
  .strict()

export const giftDtoSchema = z
  .object({
    id: z.uuid(),
    childId: z.uuid(),
    title: giftTitleSchema,
    url: giftUrlSchema,
    price: giftPriceSchema.nullable(),
    photoMediaId: z.uuid(),
    createdBy: z.object({ userId: z.uuid(), name: z.string() }).strict(),
    reservation: giftReservationDtoSchema.nullable(),
    version: versionSchema,
    createdAt: isoSchema,
    updatedAt: isoSchema,
  })
  .strict()

/** Unbought gifts by createdAt desc, then bought gifts by boughtAt desc. */
export const giftListResponseSchema = z.object({ gifts: z.array(giftDtoSchema) }).strict()

export const createGiftRequestSchema = z
  .object({
    priority: giftPrioritySchema.optional(),
    transfer: z.object({ id: giftUuidSchema, version: versionSchema, confirmed: z.literal(true) }).strict().optional(),
    childId: giftUuidSchema.optional(),
    title: giftTitleSchema,
    url: giftUrlSchema,
    price: giftPriceSchema.optional(),
    photoMediaId: giftUuidSchema,
  })
  .strict()

export const updateGiftRequestSchema = z
  .object({
    priority: giftPrioritySchema.optional(),
    expectedVersion: versionSchema,
    title: giftTitleSchema.optional(),
    url: giftUrlSchema.optional(),
    price: giftPriceSchema.nullable().optional(),
    photoMediaId: giftUuidSchema.optional(),
  })
  .strict()

/** Body for reserve, cancel reservation, mark bought and unmark bought. */
export const giftVersionRequestSchema = z.object({ expectedVersion: versionSchema }).strict()
export const deleteGiftHeadersSchema = ifMatchVersionHeadersSchema
export const giftMutationResponseSchema = z.object({ gift: giftDtoSchema }).strict()

export type GiftReservationDto = z.infer<typeof giftReservationDtoSchema>
export type GiftDto = z.infer<typeof giftDtoSchema>
export type GiftListResponse = z.infer<typeof giftListResponseSchema>
export type CreateGiftRequest = z.infer<typeof createGiftRequestSchema>
export type UpdateGiftRequest = z.infer<typeof updateGiftRequestSchema>
export type GiftVersionRequest = z.infer<typeof giftVersionRequestSchema>
export type GiftMutationResponse = z.infer<typeof giftMutationResponseSchema>
export type GiftMetadataRequest = z.infer<typeof giftMetadataRequestSchema>
export type GiftMetadataResponse = z.infer<typeof giftMetadataResponseSchema>

const shareToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const giftShareCreatedSchema = z.object({ token: shareToken }).strict()
export const giftSharesResponseSchema = z.object({
  shares: z.array(z.object({
    id: giftUuidSchema, name: z.string().nullable(), group: z.boolean().optional(), createdAt: isoSchema, expiresAt: isoSchema,
  }).strict()),
}).strict()
export const guestReservationRequestSchema = giftShareCreatedSchema.extend({
  giftId: giftUuidSchema, expectedVersion: versionSchema,
})
export const guestGiftsResponseSchema = z.object({
  gifts: z.array(z.object({
    id: giftUuidSchema, title: giftTitleSchema, url: giftUrlSchema, price: giftPriceSchema.nullable(),
    version: versionSchema, status: z.enum(['free', 'mine', 'taken']),
  }).strict()),
}).strict()

const wishPhoto = z.string().max(180_000).regex(/^[A-Za-z0-9+/]+=*$/).nullable()
const wishItem = z.object({
  priority: giftPrioritySchema.optional(),
  title: giftTitleSchema, url: giftUrlSchema, price: giftPriceSchema.nullable(), photo: wishPhoto,
}).strict()
export const freeWishlistActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), link: shareToken.optional(), cursor: giftUuidSchema.optional(), limit: z.number().int().min(1).max(100).optional() }).strict(),
  z.object({ action: z.literal('create'), title: z.string().trim().min(1).max(64) }).strict(),
  z.object({ action: z.literal('add'), version: versionSchema, item: wishItem }).strict(),
  z.object({ action: z.literal('remove'), version: versionSchema, id: giftUuidSchema }).strict(),
  z.object({ action: z.literal('close'), version: versionSchema }).strict(),
  z.object({ action: z.enum(['reserve', 'cancel']), version: versionSchema, id: giftUuidSchema, link: shareToken }).strict(),
])
export const freeWishlistSchema = z.object({
  nextCursor: giftUuidSchema.nullable().optional(),
  title: z.string(), version: versionSchema, expiresAt: isoSchema, link: shareToken.optional(),
  items: z.array(wishItem.extend({ id: giftUuidSchema, status: z.enum(['mine', 'taken', 'free']) })),
}).strict().nullable()
export type FreeWishlistAction = z.infer<typeof freeWishlistActionSchema>
export type FreeList = NonNullable<z.infer<typeof freeWishlistSchema>>

export const questionDeliveryAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preferences') }).strict(),
  z.object({ action: z.literal('subscribe'), turn: z.uuid(),
    days: z.union([z.literal(0), z.literal(1), z.literal(3), z.literal(7)]),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) }).strict(),
])
export const questionDeliverySchema = z.object({
  turn: z.uuid(), days: z.union([z.literal(0), z.literal(1), z.literal(3), z.literal(7)]),
  time: z.string(), timezone: z.string(), connected: z.boolean(),
}).strict()
export type QuestionDeliveryAction = z.infer<typeof questionDeliveryAction>

export const littleQuestionActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open') }).strict(),
  z.object({ action: z.literal('schedule'), days: z.union([z.literal(0), z.literal(1), z.literal(3), z.literal(7)]) }).strict(),
  z.object({ action: z.enum(['ask', 'skip']), turn: z.uuid() }).strict(),
  z.object({ action: z.literal('answer'), turn: z.uuid(), text: z.string().trim().max(3000),
    attachment: z.object({ kind: z.enum(['photo', 'voice']), mediaId: z.uuid() }).strict().optional() }).strict(),
])
export const littleQuestionSchema = z.object({
  turn: z.uuid(), days: z.number(), dueAt: isoSchema.nullable(), question: z.string().nullable(),
  hint: z.string().optional(), exhausted: z.boolean().optional(), needsBirthDate: z.boolean().optional(),
}).strict()
export type LittleQuestionAction = z.infer<typeof littleQuestionActionSchema>
