import { z } from 'zod'

const attachment = z.object({ mediaId: z.uuid(), kind: z.enum(['photo', 'voice']) }).strict()
const turn = z.uuid()
const date = z.iso.date().refine(value => value >= '1900-01-01')
const text = z.string().trim().max(3000)
export const introActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open') }).strict(),
  z.object({ action: z.literal('reminderShown'), turn, dueAt: z.iso.datetime() }).strict(),
  z.object({ action: z.literal('cardSeen'), familyId: z.uuid(), memoryId: z.uuid() }).strict(),
  z.object({ action: z.enum(['save', 'reset', 'again', 'cancel', 'edit', 'skip', 'shown', 'defer', 'noQuestions']), turn }).strict(),
  z.object({ action: z.literal('begin'), turn, familyId: z.uuid().optional(), childId: z.uuid().optional() }).strict(),
  z.object({ action: z.literal('name'), turn, name: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u) }).strict(),
  z.object({ action: z.literal('birth'), turn, birth: date.nullable() }).strict(),
  z.object({ action: z.literal('confirm'), turn, familyId: z.uuid() }).strict(),
  z.object({ action: z.literal('draft'), turn, text, date, attachment: attachment.optional() }).strict(),
  z.object({ action: z.literal('reminders'), turn, enabled: z.boolean(), timezone: z.string().max(80).refine(zone => {
    try { new Intl.DateTimeFormat('ru', { timeZone: zone }); return true } catch { return false }
  }) }).strict(),
  z.object({ action: z.literal('product'), message: z.string().trim().max(2550) }).strict(),
  z.object({ action: z.enum(['demo', 'decline', 'error']) }).strict(),
  z.object({ action: z.enum(['feed', 'accepted', 'invited']), familyId: z.uuid() }).strict(),
])
export type IntroAction = z.infer<typeof introActionSchema>
export const introDraftSchema = z.object({
  phase: z.enum(['welcome', 'name', 'birth', 'confirm', 'memory', 'review', 'card', 'regular']),
  familyId: z.uuid().optional(), childId: z.uuid().optional(), epoch: z.number().optional(),
  name: z.string().optional(), birth: date.nullable().optional(), text: text.optional(), date: date.optional(),
  attachment: attachment.optional(), memoryId: z.uuid().optional(), deferred: z.boolean().optional(), noQuestions: z.boolean().optional(),
}).strict()
export type IntroDraft = z.infer<typeof introDraftSchema>
export const introViewSchema = introDraftSchema.extend({
  turn, reminders: z.boolean(), reminderDue: z.boolean(), reminderAt: z.iso.datetime().optional(), remindersAvailable: z.boolean(), first: z.boolean(),
  hint: z.enum(['voice', 'album']).optional(),
  product: z.object({ url: z.string(), shop: z.string() }).optional(),
  families: z.array(z.object({ id: z.uuid(), name: z.string(), timezone: z.string(), owner: z.boolean(), full: z.boolean(),
    children: z.array(z.object({ id: z.uuid(), name: z.string(), birth: z.string().nullable() })) })),
})
export type IntroView = z.infer<typeof introViewSchema>
export const wishlistMetricSchema = z.object({
  event: z.enum(['view', 'reserve', 'pledge', 'create', 'publish', 'archive', 'skip', 'decline', 'error']),
  source: z.enum(['guest', 'free', 'family']),
}).strict()
export type WishlistMetric = z.infer<typeof wishlistMetricSchema>
