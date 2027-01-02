import {
  createPhotoBookRequestSchema, createPhotoBookJobRequestSchema, photoBookContentSchema, photoBookSourceSchema,
  photoBookSharingRequestSchema, updatePhotoBookRequestSchema, type PhotoBookAuthor,
} from '@web-app-demo/contracts'
import { ApiRequestError } from '@/platform/api'
import type { HttpRequestOptions } from '../../src/platform/api/http-client'
import { memolyV4ReferenceImages } from './memoly-v4-reference-images'
import { previewPlan } from '../../src/features/photo-books/preview'

// Optional local visual walkthrough uses the renderer's JPEGs. CI does not need generated files.
export function bookFixture(params: URLSearchParams) {
  const visual = params.has('forest')
  const viewer = params.has('viewer')
  const editionId = crypto.randomUUID()
  let revoked = false
  if (viewer) Object.assign(window, { __revokeBook: () => { revoked = true } })
  const prefix = '/e2e/.artifacts/'
  const ids = ['forest-1', 'forest-2', 'forest-3']
  const content = photoBookContentSchema.parse({
    title: 'Осенняя прогулка', settings: { age: true }, coverId: ids[0],
    chapters: [{ id: 'one', stories: [{ id: 'walk', date: { precision: 'day', value: '2026-09-15' },
      age: '2 года 8 месяцев', text: 'Вот это мы сегодня были в лесу', photos: ids.map(id => ({ id })) }] }],
  })
  if (params.has('fourFrames')) {
    const story = content.chapters[0]!.stories[0]!
    story.photos.push({ id: 'forest-4' })
    story.text = null
    content.settings.text = false
    content.edits = { format: 'portrait', photos: [{ id: 'forest-4', featured: true }] }
  }
  const books = new Map<string, PhotoBookAuthor>()
  if (params.has('turnSheets')) {
    const chapter = content.chapters[0]!
    const story = chapter.stories[0]!
    chapter.stories = Array.from({ length: params.has('shortBook') ? 6 : 8 }, (_, index) => {
      const id = 'walk-' + index
      return { ...story, id, text: null, photos: [1, 2].map(n => ({ id: id + '-' + n })) }
    })
    content.coverId = 'walk-0-1'
    if (params.has('shortBook')) content.edits = { format: 'portrait' }
  }
  if (params.has('editTargets')) {
    content.chapters[0]!.title = 'Первый месяц'
    content.chapters[0]!.stories[0]!.photos[0]!.caption = 'В шапочке'
  }
  const pages = Array.from({ length: 5 }, () => crypto.randomUUID() as string)
  const source = photoBookSourceSchema.parse({ source: 'feed', from: '2026-08-01', to: '2026-12-17' })
  const base: PhotoBookAuthor = {
    id: crypto.randomUUID(), role: 'author', title: content.title, source, revision: 1, content, sharedEditionId: null,
    pages, plan: null, editions: [], lastPage: 0, job: null,
  }
  if (params.has('beforePanorama')) {
    const story = content.chapters[0]!.stories[0]!
    ids.push(...Array.from({ length: 15 }, (_, i) => 'forest-' + (i + 4)))
    story.photos = ids.map(id => ({ id }))
    story.text = 'Вместе 🤣💅🥰🥹🍁'
    content.edits = { format: 'portrait', photos: [
      { id: ids[10]!, featured: true },
      { id: ids[11]!, spread: { mode: 'wide', side: 'right', count: 4, focus: 1 } },
    ] }
    const plan = previewPlan(content, null, new Map())!
    plan.engine = 'memoly-1'
    plan.fonts = 'dejavu-2_37_3'
    plan.pages[4]!.frames.push(...plan.pages[5]!.frames.splice(0))
    plan.pages[5]!.template = 'spacer'
    plan.pages.at(-1)!.lines = []
    plan.warnings = [{ code: 'unsupported', page: 9, symbol: '🤣' }]
    base.plan = plan
    base.lastPage = 4
    while (pages.length < plan.pages.length) pages.push(crypto.randomUUID())
  }
  if (params.has('noTitle')) {
    content.settings.title = false
    content.chapters[0]!.stories = ids.map(id => ({ id, photos: [{ id }] }))
    content.edits = { photos: [{ id: ids[2]!, spread: { mode: 'wide', side: 'left', count: 1, focus: 0 } }] }
    base.plan = previewPlan(content, null, new Map())!
    while (pages.length < base.plan.pages.length) pages.push(crypto.randomUUID())
  }
  if (params.has('legacyBook')) {
    const story = content.chapters[0]!.stories[0]!
    story.text = null
    ids.push(...Array.from({ length: 17 }, (_, i) => 'forest-' + (i + 4)))
    story.photos = ids.map(id => ({ id }))
    content.coverId = ids[1]!
    content.edits = { format: 'portrait', removedIds: [ids[0]!], closing: 'До новых встреч' }
    base.plan = previewPlan({ ...content, edits: { ...content.edits, stories: [{ id: 'walk', layout: 'grid' }] } }, null, new Map())!
    base.plan.engine = 'memoly-1'
    base.plan.fonts = 'dejavu-2_37_3'
    if (!params.has('plainBack')) base.plan.pages.at(-1)!.frames.push(base.plan.pages[6]!.frames.at(-1)!)
    while (pages.length < 9) pages.push(crypto.randomUUID())
    base.lastPage = 6
    if (params.has('failedPrint')) base.job = {
      jobId: crypto.randomUUID(), kind: 'print', state: 'failed', revision: 1,
      processed: 0, total: 19, actions: ['retry'], error: 'temporary', fileId: null,
    }
    base.pages = pages.slice(0, base.plan.pages.length)
  }
  if (params.has('turnSheets') || params.has('duplicateFrame')) {
    base.plan = previewPlan(content, null, new Map())!
    // Give the turning sheet a distinct paper colour. The placeholder photos
    // have the same palette even when their dimensions and labels differ.
    if (params.has('turnSheets')) base.plan.pages[4]!.background = '#c1d7ec'
    if (params.has('duplicateFrame')) {
      const frames = base.plan.pages[2]!.frames
      frames[0]!.photoId = frames[3]!.photoId
    }
    while (pages.length < base.plan.pages.length) pages.push(crypto.randomUUID())
    base.pages = pages.slice(0, base.plan.pages.length)
  }
  if (params.has('symbol')) {
    content.chapters[0]!.stories[0]!.text += ' 字'.repeat(12)
    const plan = previewPlan(content, null, new Map())!
    const page = plan.pages.find(p => p.lines.some(line => line.role === 'story'))!.number
    plan.warnings = Array.from({ length: 12 }, () => ({ page, code: 'unsupported', symbol: '字' }))
    base.plan = plan
    base.pages = pages.slice(0, plan.pages.length)
    base.warnings = plan.warnings
  }
  if (params.has('volumes')) {
    const id = crypto.randomUUID()
    books.set(id, { ...base, id, pages: [], content: { ...content, edits: {
      title: 'Вместе', coverId: ids[2], photos: [{ id: ids[0]!, caption: 'Прогулка' }, { id: ids[2]!, scale: .65 }],
    } }, job: {
      jobId: crypto.randomUUID(), kind: 'preview', revision: 1, state: 'failed',
      error: 'too_large', actions: ['check'], fileId: null, processed: 3, total: 3,
    }, volumes: [
      { photoIds: ids.slice(0, 2), storyIds: ['walk'], chapterIds: ['one'], pageCount: 2 },
      { photoIds: ids.slice(2), storyIds: ['walk'], chapterIds: ['one'], pageCount: 2 },
    ] })
  }
  for (let i = 0; i < Number(params.get('books')); i++) {
    const id = crypto.randomUUID()
    books.set(id, { ...base, id, title: params.has('distinct') ? `Книга ${i + 1}` : base.title })
  }
  // Server invalidates the previous revision before PATCH reaches the client.
  let saved: () => void
  const revisionChanged = new Promise<void>(resolve => { saved = resolve })
  let fail = params.has('failSave')
  let conflict = params.has('conflict')
  let sourceConflict = params.has('sourceConflict')
  let volumeAttempts = 0
  let refreshed = false
  let firstAlbum: string | undefined
  const pdf = crypto.randomUUID()
  const print = crypto.randomUUID()
  let pendingPhotos = 0
  let transient = params.has('transientPhoto')
  const events: unknown[] = []
  Object.assign(window, { __bookEvents: events })
  return {
    async request(path: string, options?: HttpRequestOptions) {
      const method = options?.method ?? 'GET'
      if (method !== 'GET' && !new Headers(options?.headers).get('Idempotency-Key')) throw new Error('Missing idempotency key')
      const body = options?.body
      events.push({ method, body, path })
      const route = path.split('/photo-books')[1]!.split('?')[0]!
      if (route === '/selections') {
        const source = photoBookSourceSchema.parse(body)
        const filter = source.source === 'feed' && source.from === '2026-09-16'
        if (source.source === 'album') firstAlbum ??= source.albumId
        const selected = refreshed ? ['forest-2', 'forest-3', 'forest-4'] :
          source.source === 'album' && firstAlbum !== source.albumId ? ['other-1', 'other-2'] :
          filter ? ['forest-3'] : ids
        const chapters = [{ ...content.chapters[0]!, stories: [{ ...content.chapters[0]!.stories[0]!, photos: selected.map(id => ({ id })) }] }]
        return {
          selectionId: crypto.randomUUID(), source, timezone: 'Europe/Moscow',
          expiresAt: '2027-01-01T00:00:00Z', title: content.title, coverId: selected[0], chapters,
          photoCount: selected.length, storyCount: 1, nextCursor: null,
        }
      }
      if (!route && method === 'POST') {
        const choice = createPhotoBookRequestSchema.parse(body)
        if (params.has('volumeConflict') && choice.mode === 'explicit' && ++volumeAttempts === 2) {
          refreshed = true
          throw new ApiRequestError(409, 'CONFLICT', 'Некоторые фото больше недоступны. Проверьте книгу')
        }
        if (sourceConflict) {
          sourceConflict = false; refreshed = true
          throw new ApiRequestError(409, 'CONFLICT', 'Некоторые фото больше недоступны. Проверьте книгу')
        }
        const id = crypto.randomUUID()
        books.set(id, { ...base, id, content: { ...content, edits: choice.edits ?? {} } })
        return books.get(id)
      }
      if (!route) return { items: revoked ? [] : [...books.values()].map(({ id, title }) => ({
        id, title, state: 'ready', role: viewer ? 'reader' : 'author', coverFileId: pages[0],
      })) }
      const [, id, action] = route.split('/')
      const book = books.get(id!)!
      if (revoked) throw new ApiRequestError(404, 'NOT_FOUND', 'Нет книги')
      if (viewer) return { id, title: book.title, pages, role: 'reader', editionId,
        pageText: [book.title, book.title, '', 'Вот это мы сегодня были в лесу', ''] }
      if (method === 'DELETE') { books.delete(book.id); return { deletedId: book.id } }
      if (method === 'PATCH') {
        const { expectedRevision, edits, theme, settings, lastPage } = updatePhotoBookRequestSchema.parse(body)
        if (lastPage !== undefined) book.lastPage = lastPage
        if (edits || settings || theme) {
          if (fail) { fail = false; throw new Error('Synthetic offline') }
          if (conflict) { conflict = false; book.revision++; book.content = { ...content, edits: { title: 'Прогулка с бабушкой' } } }
          if (expectedRevision !== book.revision) throw new ApiRequestError(409, 'CONFLICT', 'Изменено')
          book.content = { ...book.content, edits: edits ?? {}, theme: theme ?? content.theme, settings: settings ?? content.settings }
          book.revision++
          if (params.has('duplicateFrame') || params.has('studio')) {
            if (params.has('failedPrint')) book.job = null
            book.plan = previewPlan(book.content, null, new Map())
            book.pages = pages.slice(0, book.plan?.pages.length)
          } else if (params.has('slowRevision')) {
            saved()
            await new Promise(resolve => setTimeout(resolve, 750))
            book.plan = previewPlan(book.content, null, new Map())
          } else if (params.has('editTargets')) {
            book.pages = []
            book.plan = null
            book.job = { jobId: crypto.randomUUID(), kind: 'preview', revision: book.revision, state: 'queued',
              error: null, actions: ['cancel'], fileId: null, processed: 0, total: 3 }
          }
        }
      }
      if (action === 'editions') {
        const edition = { revision: book.revision, editionId: crypto.randomUUID(), createdAt: new Date().toISOString() }
        book.editions = [...book.editions, edition]
        return edition
      }
      if (action === 'sharing') book.sharedEditionId = photoBookSharingRequestSchema.parse(body).editionId
      if (action === 'jobs') {
        const { kind, revision } = createPhotoBookJobRequestSchema.parse(body)
        return { jobId: crypto.randomUUID(), kind, revision, state: 'ready', fileId: kind === 'pdf' ? pdf : print,
          total: 3, processed: 3, error: null, actions: ['download'] }
      }
      if (visual && !book.plan) book.plan = await (await fetch(prefix + 'forest.json')).json()
      return book
    },
    async raw(path: string) {
      const id = path.split('?')[0]!.split('/').at(-1)!
      if (params.has('duplicateFrame') && id.startsWith('forest-')) {
        const key = (['portrait-dad', 'portrait-girl', 'walk-path', 'little-cook'] as const)[Number(id.slice(-1)) - 1]!
        return fetch(memolyV4ReferenceImages[key].dataUrl)
      }
      if (params.has('turnSheets') && id.startsWith('walk-')) {
        events.push({ method: 'photo', path, simultaneous: ++pendingPhotos })
        try {
          if (id === 'walk-2-2' && !params.has('shortBook')) {
            await new Promise<void>(resolve => window.addEventListener('release-photos', () => resolve(), { once: true }))
          }
          if (params.has('shortBook')) await new Promise(resolve => setTimeout(resolve, 70))
          if (id === 'walk-2-2' && transient) {
            transient = false
            throw new ApiRequestError(503, 'UNAVAILABLE', 'Загрузка временно недоступна')
          }
          return await fetch(memolyV4ReferenceImages['park-autumn'].dataUrl)
        } finally { pendingPhotos-- }
      }
      const file = id === pdf ? 'forest.pdf' : id === print ? 'forest.zip' :
        pages.includes(id) ? 'page-' + pages.indexOf(id) + '.jpg' :
          ids.includes(id) || id === 'forest-4' || /^other-[12]$/.test(id) ? id + '.png' : ''
      if (path.includes('/photos/') && ((params.has('holdPhotos') && !path.endsWith('?revision=1')) ||
        (params.has('holdFold') && document.querySelector('.book-page [data-wide]')))) {
        Object.assign(window, { heldRevision: Number(path.split('?revision=')[1]) })
        await new Promise<void>(resolve => window.addEventListener('release-photos', () => resolve(), { once: true }))
      }
      if (params.has('slowRevision') && path.endsWith('?revision=1')) {
        await revisionChanged
        throw new ApiRequestError(404, 'NOT_FOUND', 'Нет файла')
      }
      if (!file) throw new ApiRequestError(404, 'NOT_FOUND', 'Нет файла')
      if (visual) return fetch(prefix + file)
      if (id === pdf) return new Response('synthetic file', { headers: { 'Content-Type': 'application/pdf' } })
      return fetch(memolyV4ReferenceImages['park-autumn'].dataUrl)
    },
  }
}
