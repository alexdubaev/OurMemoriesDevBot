import { z } from 'zod'
import { giftDtoSchema, giftPrioritySchema, giftPriceSchema, giftTitleSchema, giftUrlSchema } from './gifts'

const id = z.uuid().toLowerCase()
const version = z.number().int().positive()
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const name = z.string().trim().min(1).max(80)
const amount = z.number().int().min(1).max(999_999_999_999)
const page = { cursor: id.optional(), limit: z.number().int().min(1).max(100).optional() }
const scope = { childId: id.optional(), eventId: id.optional() }
const write = { ...scope, requestId: id, expectedVersion: version }
const photo = z.string().max(614_423).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/).nullable()
const card = z.object({
  title: z.string().trim().min(1).max(100), date: z.iso.date(), age: z.number().int().min(0).max(150).nullable(),
  message: z.string().trim().max(480), templateId: z.string().trim().min(1).max(64),
  occasionLabel: z.string().trim().max(48).optional(),
  occasion: z.enum(['birthday', 'newYear', 'birth', 'christening', 'other']), photo,
}).strict()
const selection = z.object({ giftId: id, priority: giftPrioritySchema.nullable() }).strict()
const plan = z.object({
  target: amount, organizer: name, contact: z.string().trim().min(1).max(180).nullable(),
}).strict()
export const giftEventActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), ...scope, ...page }).strict(),
  z.object({ action: z.literal('save'), ...scope, requestId: id, expectedVersion: version.optional(),
    card, items: z.array(selection), timezone: z.string().min(1).max(80).optional(),
    photoConsent: z.boolean(), publish: z.boolean(),
  }).strict(),
  z.object({ action: z.enum(['revoke', 'reissue', 'close', 'archive']), ...write, eventId: id }).strict(),
  z.object({ action: z.literal('configure'), ...write, giftId: id, priority: giftPrioritySchema,
    plan: plan.nullable(), contactConsent: z.boolean(),
  }).strict(),
  z.object({ action: z.literal('release'), ...write, giftId: id, pledgeId: id, confirmed: z.literal(true) }).strict(),
  z.object({ action: z.enum(['purchase', 'gift']), ...write, giftId: id }).strict(),
])
const booking = { token, giftId: id, requestId: id, expectedVersion: version }
export const giftInvitationActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), token, ...page }).strict(),
  z.object({ action: z.literal('reserve'), ...booking, name }).strict(),
  z.object({ action: z.literal('pledge'), ...booking, name, amount }).strict(),
  z.object({ action: z.literal('cancel'), ...booking }).strict(),
])
const pledge = z.object({ id, name, amount: amount.nullable() }).strict()
const item = z.object({
  id, title: giftTitleSchema, url: giftUrlSchema, price: giftPriceSchema.nullable(),
  priority: giftPrioritySchema, version, status: z.enum(['free', 'sharing', 'taken', 'purchased', 'gifted']),
  plan: plan.extend({ pledged: z.number().int().nonnegative(), remaining: z.number().int().nonnegative(),
    participants: z.number().int().nonnegative() }).nullable(),
  mine: pledge.nullable(),
}).strict()
const summary = z.object({ id, title: z.string(), date: z.iso.date(), version,
  state: z.enum(['draft', 'published', 'closed', 'archived']), active: z.boolean(), count: z.number().int().nonnegative(),
}).strict()
export const giftEventPageSchema = z.object({
  events: z.array(summary),
  event: summary.extend({ card, items: z.array(selection), timezone: z.string(), token: token.nullable(), photoConsent: z.boolean() }).nullable(),
  gifts: z.array(item.extend({
    pledges: z.array(pledge), basePriority: giftPrioritySchema, familyGift: giftDtoSchema.nullable(),
    freePhoto: z.string().nullable(),
  })), nextCursor: id.nullable(),
}).strict()
export const giftInvitationPageSchema = z.object({
  card, gifts: z.array(item), nextCursor: id.nullable(),
}).strict()
export type GiftEventAction = z.infer<typeof giftEventActionSchema>
export type GiftEventPage = z.infer<typeof giftEventPageSchema>
export type GiftInvitationAction = z.infer<typeof giftInvitationActionSchema>
export type GiftInvitationPage = z.infer<typeof giftInvitationPageSchema>
export type GiftEventCard = z.infer<typeof card>
export type GiftEventPlan = z.infer<typeof plan>
