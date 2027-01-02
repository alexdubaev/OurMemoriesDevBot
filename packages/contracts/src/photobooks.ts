import { z } from 'zod'
import { albumDateSchema } from './albums'
import { MAX_FAMILY_CHILDREN } from './children'

export * as photoBookLayout from './photobook-layout'

const uuid = z.uuid().toLowerCase()
// Occurrences are scoped to a selection/book. The same image may occur in multiple chapters.
const id = z.string().regex(/^[A-Za-z0-9_:-]{1,160}$/)
const positive = z.number().int().positive()
const count = z.number().int().nonnegative()
const unique = (items: string[]) => new Set(items).size === items.length
const ids = z.array(id).max(10_000).refine(unique)
const text = (max = 8_000) => z.string().max(2 * max).refine(v => [...v].length <= max && !v.includes('\0'))
const timestamp = z.string().datetime({ offset: true })

export const photoBookSourceSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('feed'), from: z.iso.date(), to: z.iso.date(),
    childIds: z.array(uuid).max(MAX_FAMILY_CHILDREN).refine(unique).default([]),
    includeUntagged: z.boolean().default(false),
  }).strict(),
  z.object({
    source: z.literal('album'), albumId: uuid, entryIds: z.array(uuid).max(10_000).refine(unique).default([]),
  }).strict(),
]).refine(s => s.source === 'album' || s.from <= s.to)
export const photoBookSelectionQuerySchema = z.object({
  cursor: z.string().min(1).max(2048).optional(), limit: z.coerce.number().int().min(1).max(100).default(48),
}).strict()

export const photoBookThemeSchema = z.enum(['classic', 'minimal'])
export const photoBookSettingsSchema = z.object({
  text: z.boolean().default(true), dates: z.boolean().default(true),
  publications: z.boolean().default(true), captions: z.boolean().default(true),
  age: z.boolean().default(false), author: z.boolean().default(false), comments: z.boolean().default(false),
  titlePage: z.boolean().optional(), title: z.boolean().default(true), dedication: z.boolean().default(true),
}).strict()

const all = z.object({ selectionId: uuid, mode: z.literal('all'), excludedIds: ids.default([]) }).strict()
const explicit = z.object({
  selectionId: uuid, mode: z.literal('explicit'), selectedIds: ids.refine(items => items.length > 0),
}).strict()
export const photoBookChoiceSchema = z.discriminatedUnion('mode', [all, explicit])
const settings = {
  theme: photoBookThemeSchema.default('minimal'),
  settings: photoBookSettingsSchema.default(photoBookSettingsSchema.parse({})),
}

const unit = z.number().min(0).max(1)
export const photoBookCropSchema = z.object({
  x: unit, y: unit, width: unit.positive(), height: unit.positive(),
}).strict().refine(c => c.x + c.width <= 1 && c.y + c.height <= 1)
const distinct = (items: { id: string }[]) => unique(items.map(item => item.id))
const placement = z.union([
  z.enum(['left', 'right', 'top', 'bottom']),
  z.object({ single: z.enum(['left', 'right']), index: z.number().int().min(0).max(2) }).strict(),
])
export type PhotoBookPlacement = z.infer<typeof placement>
// Anchored to the first slot in story order. No references outside this story.
const spreadEdit = z.object({
  mode: z.enum(['wide', 'page']), side: z.enum(['left', 'right']),
  count: z.number().int().min(1).max(4), focus: z.number().int().min(0).max(3),
}).strict().refine(value => value.focus < value.count)
export type PhotoBookSpread = z.infer<typeof spreadEdit>
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const captionStyle = z.object({
  font: z.enum(['serif', 'sans']).optional(), size: z.number().int().min(9).max(28).optional(),
  color: color.optional(), align: z.enum(['left', 'center', 'right']).optional(),
  position: z.enum(['above', 'below']).optional(),
}).strict()
export type PhotoBookCaptionStyle = z.infer<typeof captionStyle>
const photoEdit = z.object({
  captionStyle: captionStyle.optional(),
  spread: spreadEdit.optional(),
  id, caption: text().nullable().optional(), hidden: z.boolean().optional(), crop: photoBookCropSchema.nullable().optional(),
  breakBefore: z.boolean().optional(), scale: unit.min(.1).optional(), featured: z.boolean().optional(), placement: placement.optional(),
}).strict()
const storyEdit = z.object({
  captionStyle: captionStyle.optional(),
  id, text: text().nullable().optional(), hidden: z.boolean().optional(), hideDate: z.boolean().optional(),
  photoOrder: ids.optional(), breakBefore: z.boolean().optional(),
  layout: z.enum(['auto', 'single', 'pair', 'grid', 'spread']).optional(),
  commentIds: ids.optional(), creditComments: z.boolean().optional(),
}).strict()
const chapterEdit = z.object({
  captionStyle: captionStyle.optional(),
  id, title: text(240).nullable().optional(), caption: text().nullable().optional(), quote: text().nullable().optional(),
  hidden: z.boolean().optional(), storyOrder: ids.optional(), photoOrder: ids.optional(),
}).strict()
// Edits replace the previous edit set. Missing or null overrides restore the original.
export const photoBookEditsSchema = z.object({
  format: z.enum(['square', 'portrait', 'landscape']).optional(),
  title: text(240).nullable().optional(), subtitle: text(240).optional(),
  coverId: id.nullable().optional(), dedication: text().optional(), closing: text().optional(),
  chapterOrder: ids.optional(), removedIds: ids.optional(),
  chapters: z.array(chapterEdit).max(1000).refine(distinct).optional(),
  stories: z.array(storyEdit).max(1000).refine(distinct).optional(),
  photos: z.array(photoEdit).max(1000).refine(distinct).optional(),
}).strict()
// Recovery reader rollout: understand the next revision format, but do
// not let this release write it while the old recovery images are active.
function previousBookInput(input: { settings?: z.infer<typeof photoBookSettingsSchema>; edits?: z.infer<typeof photoBookEditsSchema> }) {
  const { settings, edits } = input
  return settings?.titlePage === undefined && !edits?.chapters?.some(c => c.photoOrder || c.captionStyle)
    && !edits?.photos?.some(p => p.captionStyle) && !edits?.stories?.some(s => s.captionStyle)
}
const initialSettings = { ...settings, edits: photoBookEditsSchema.optional() }
export const createPhotoBookRequestSchema = z.discriminatedUnion('mode', [all.extend(initialSettings), explicit.extend(initialSettings)]).refine(previousBookInput)
export const updatePhotoBookRequestSchema = z.object({
  expectedRevision: positive, choice: photoBookChoiceSchema.optional(),
  theme: photoBookThemeSchema.optional(), settings: photoBookSettingsSchema.optional(),
  edits: photoBookEditsSchema.optional(), lastPage: count.optional(),
}).strict().refine(patch => Object.keys(patch).length > 1).refine(previousBookInput)

const photo = z.object({ id, caption: text().nullable().optional(), repeat: z.boolean().optional() }).strict()
const comment = z.object({ id, text: text(), author: text(240).nullable().optional() }).strict()
export const photoBookStorySchema = z.object({
  id, photos: z.array(photo), text: text().nullable().optional(), date: albumDateSchema.optional(),
  age: text(120).nullable().optional(), author: text(240).nullable().optional(), comments: z.array(comment).optional(),
}).strict()
export const photoBookChapterSchema = z.object({
  id, title: text(240).nullable().optional(), caption: text().nullable().optional(), quote: text().nullable().optional(),
  date: albumDateSchema.optional(), coverId: id.nullable().optional(), stories: z.array(photoBookStorySchema),
  textOnly: z.boolean().optional(),
}).strict()
export const photoBookContentSchema = z.object({
  title: text(240), datedTitle: z.boolean().optional(), coverId: id.nullable().optional(),
  chapters: z.array(photoBookChapterSchema), ...settings, edits: photoBookEditsSchema.default({}),
}).strict()
export const photoBookSelectionSchema = z.object({
  selectionId: uuid, source: photoBookSourceSchema, timezone: z.string().min(1).max(128), expiresAt: timestamp,
  title: text(240), coverId: id.nullable(), photoCount: count, storyCount: count,
  chapters: z.array(photoBookChapterSchema), nextCursor: z.string().max(2048).nullable(),
}).strict()
export const photoBookJobKindSchema = z.enum(['preview', 'pdf', 'print'])
export const photoBookProfileSchema = z.literal('DEMO-200')
export const createPhotoBookJobRequestSchema = z.object({
  revision: positive, kind: photoBookJobKindSchema, profile: photoBookProfileSchema.default('DEMO-200'),
  editionId: uuid.optional(),
}).strict()
export const createPhotoBookEditionRequestSchema = z.object({ revision: positive }).strict()
export const photoBookSharingRequestSchema = z.object({ editionId: uuid.nullable() }).strict()
export const photoBookJobSchema = z.object({
  jobId: uuid, kind: photoBookJobKindSchema, revision: positive,
  state: z.enum(['queued', 'running', 'ready', 'failed', 'cancelled', 'stale']),
  processed: count, total: count, fileId: uuid.nullable(), actions: z.array(z.enum(['retry', 'cancel', 'download', 'check'])),
  error: z.enum(['unavailable', 'quality', 'unsupported', 'too_large', 'pending', 'temporary']).nullable(),
}).strict()

const frame = z.object({
  photoId: id, x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(),
  crop: photoBookCropSchema, ppi: z.number().positive(),
}).strict()
const line = z.object({
  role: z.enum(['title', 'subtitle', 'chapter', 'date', 'story', 'quote', 'comment', 'caption', 'dedication', 'closing', 'author']),
  targetId: id.optional(), text: text(16000), x: z.number(), baseline: z.number(), width: z.number().nonnegative(),
  font: z.enum(['serif', 'sans']), sizePt: z.number().positive(), color,
}).strict()
// All coordinates in mm from top left of trim. Index 0 is front, 1 starts the right-hand interior.
export const photoBookPageSchema = z.object({
  number: count, kind: z.enum(['front', 'title', 'story', 'back']), width: z.literal([200, 250]), height: z.literal([200, 250]),
  template: id, background: color, chapterId: id.optional(), storyId: id.optional(),
  frames: z.array(frame), lines: z.array(line),
}).strict().refine(page => Math.min(page.width, page.height) === 200)
export const photoBookWarningSchema = z.object({
  page: count, code: z.enum(['low_ppi', 'blocked_ppi', 'unsupported', 'layout_changed']),
  photoId: id.optional(), symbol: z.string().optional(),
}).strict()
export const photoBookPlanSchema = z.object({
  profile: photoBookProfileSchema, engine: id, fonts: id, theme: photoBookThemeSchema,
  pages: z.array(photoBookPageSchema).min(3), warnings: z.array(photoBookWarningSchema),
  print: z.object({ blank: z.boolean(), spine: z.literal(8), bleed: z.literal(3) }).strict(),
}).strict().refine(({ pages }) => pages.every(p => p.width === pages[0].width && p.height === pages[0].height))
export const photoBookEditionSchema = z.object({ editionId: uuid, revision: positive, createdAt: timestamp }).strict()
export const photoBookShelfItemSchema = z.object({
  id: uuid, title: text(240), role: z.enum(['author', 'reader']), coverFileId: uuid.nullable(),
  state: z.enum(['ready', 'building', 'check', 'failed']),
}).strict()
export const photoBookShelfSchema = z.object({ items: z.array(photoBookShelfItemSchema) }).strict()
// Only opaque page references and the text actually printed on each page.
export const photoBookReaderSchema = z.object({
  id: uuid, title: text(240), role: z.literal('reader'), editionId: uuid, pages: z.array(uuid).min(1),
  pageText: z.array(text(64_000)),
}).strict().refine(value => value.pages.length === value.pageText.length)
export const photoBookVolumeSchema = z.object({
  photoIds: ids.refine(items => items.length > 0), chapterIds: ids, storyIds: ids, pageCount: positive,
}).strict()
export const photoBookAuthorSchema = z.object({
  volumes: z.array(photoBookVolumeSchema).optional(),
  id: uuid, title: text(240), role: z.literal('author'), revision: positive, source: photoBookSourceSchema,
  content: photoBookContentSchema, plan: photoBookPlanSchema.nullable(), pages: z.array(uuid), lastPage: count,
  warnings: z.array(photoBookWarningSchema).optional(),
  editions: z.array(photoBookEditionSchema), sharedEditionId: uuid.nullable(), job: photoBookJobSchema.nullable(),
}).strict()
export const photoBookSchema = z.discriminatedUnion('role', [photoBookAuthorSchema, photoBookReaderSchema])
export const photoBookDeletedSchema = z.object({ deletedId: uuid }).strict()

export type PhotoBookSource = z.infer<typeof photoBookSourceSchema>
export type PhotoBookSelectionQuery = z.infer<typeof photoBookSelectionQuerySchema>
export type PhotoBookTheme = z.infer<typeof photoBookThemeSchema>
export type PhotoBookSettings = z.infer<typeof photoBookSettingsSchema>
export type PhotoBookChoice = z.infer<typeof photoBookChoiceSchema>
export type CreatePhotoBookRequest = z.infer<typeof createPhotoBookRequestSchema>
export type PhotoBookCrop = z.infer<typeof photoBookCropSchema>
export type PhotoBookEdits = z.infer<typeof photoBookEditsSchema>
export type UpdatePhotoBookRequest = z.infer<typeof updatePhotoBookRequestSchema>
export type PhotoBookStory = z.infer<typeof photoBookStorySchema>
export type PhotoBookChapter = z.infer<typeof photoBookChapterSchema>
export type PhotoBookContent = z.infer<typeof photoBookContentSchema>
export type PhotoBookSelection = z.infer<typeof photoBookSelectionSchema>
export type PhotoBookJobKind = z.infer<typeof photoBookJobKindSchema>
export type PhotoBookProfile = z.infer<typeof photoBookProfileSchema>
export type CreatePhotoBookJobRequest = z.infer<typeof createPhotoBookJobRequestSchema>
export type CreatePhotoBookEditionRequest = z.infer<typeof createPhotoBookEditionRequestSchema>
export type PhotoBookSharingRequest = z.infer<typeof photoBookSharingRequestSchema>
export type PhotoBookJob = z.infer<typeof photoBookJobSchema>
export type PhotoBookPage = z.infer<typeof photoBookPageSchema>
export type PhotoBookWarning = z.infer<typeof photoBookWarningSchema>
export type PhotoBookPlan = z.infer<typeof photoBookPlanSchema>
export type PhotoBookEdition = z.infer<typeof photoBookEditionSchema>
export type PhotoBookShelfItem = z.infer<typeof photoBookShelfItemSchema>
export type PhotoBookShelf = z.infer<typeof photoBookShelfSchema>
export type PhotoBookReader = z.infer<typeof photoBookReaderSchema>
export type PhotoBookVolume = z.infer<typeof photoBookVolumeSchema>
export type PhotoBookAuthor = z.infer<typeof photoBookAuthorSchema>
export type PhotoBook = z.infer<typeof photoBookSchema>
export type PhotoBookDeleted = z.infer<typeof photoBookDeletedSchema>
