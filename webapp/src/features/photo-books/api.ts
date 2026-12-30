import {
  albumPageSchema, photoBookDeletedSchema, photoBookEditionSchema, photoBookJobSchema, photoBookSchema,
  photoBookSelectionSchema, photoBookShelfSchema, type PhotoBookChoice, type PhotoBookContent, type PhotoBookJobKind,
  type PhotoBookSelection, type PhotoBookSource, type UpdatePhotoBookRequest,
} from '@web-app-demo/contracts'
import type { z } from 'zod'
import { ApiRequestError, type AuthenticatedTransport } from '@/platform/api'

export function photoBooksApi(transport: AuthenticatedTransport, familyId: string, lost: () => void) {
  const base = `/api/v1/families/${encodeURIComponent(familyId)}`
  const root = base + '/photo-books'
  let controller = new AbortController()

  async function scoped<T>(operation: (signal: AbortSignal) => Promise<T>, local?: AbortSignal) {
    const signal = local ? AbortSignal.any([controller.signal, local]) : controller.signal
    try {
      signal.throwIfAborted()
      const result = await operation(signal)
      signal.throwIfAborted()
      return result
    } catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError && [401, 403].includes(reason.status)) lost()
      throw reason
    }
  }
  function request<S extends z.ZodType>(path: string, schema: S, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT' = 'GET', body?: unknown, key?: string, local?: AbortSignal) {
    return scoped(signal => transport.request(root + path, schema, {
      method, signal, body, headers: method === 'GET' ? undefined : { 'Idempotency-Key': key ?? crypto.randomUUID() },
    }), local)
  }
  async function select(source: PhotoBookSource, signal: AbortSignal) {
    const result = await request('/selections', photoBookSelectionSchema, 'POST', source, undefined, signal)
    const seen = new Set<string>()
    while (result.nextCursor) {
      if (seen.has(result.nextCursor)) throw new Error('Repeated selection cursor')
      seen.add(result.nextCursor)
      const part = await request(`/selections/${result.selectionId}?cursor=${encodeURIComponent(result.nextCursor)}`, photoBookSelectionSchema, 'GET', undefined, undefined, signal)
      joinPage(result, part)
    }
    const count = result.chapters.flatMap(c => c.stories.flatMap(s => s.photos)).length
    if (count !== result.photoCount) throw new Error('Incomplete selection')
    return result
  }
  return {
    abort: () => controller.abort(),
    renew: () => { if (controller.signal.aborted) controller = new AbortController() },
    albums: (cursor?: string) => scoped(signal => transport.request(base + '/albums?filter=all&limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), albumPageSchema, { signal })),
    shelf: (albumId?: string) => request(albumId ? '?albumId=' + encodeURIComponent(albumId) : '', photoBookShelfSchema),
    select,
    create: (choice: PhotoBookChoice, key: string, style?: Pick<PhotoBookContent, 'settings' | 'theme' | 'edits'>) =>
      request('', photoBookSchema, 'POST', style ? { ...choice, theme: style.theme, settings: style.settings, edits: style.edits } : choice, key),
    open: (id: string, edition?: string, signal?: AbortSignal) =>
      request('/' + id + (edition ? '?editionId=' + edition : ''), photoBookSchema, 'GET', undefined, undefined, signal),
    update: (id: string, body: UpdatePhotoBookRequest, key?: string) => request('/' + id, photoBookSchema, 'PATCH', body, key),
    edition: (id: string, revision: number) => request(`/${id}/editions`, photoBookEditionSchema, 'POST', { revision }),
    share: (id: string, editionId: string | null) => request(`/${id}/sharing`, photoBookSchema, 'PUT', { editionId }),
    remove: (id: string) => request('/' + id, photoBookDeletedSchema, 'DELETE'),
    start: (id: string, revision: number, kind: PhotoBookJobKind, key: string, editionId?: string) =>
      request(`/${id}/jobs`, photoBookJobSchema, 'POST', { kind, revision, editionId }, key),
    job: (id: string, jobId: string) => request(`/${id}/jobs/${jobId}`, photoBookJobSchema),
    cancel: (id: string, jobId: string) => request(`/${id}/jobs/${jobId}/cancel`, photoBookJobSchema, 'POST'),
    file: (path: string, local: AbortSignal) => scoped(async signal => (await transport.raw(root + path, { signal })).blob(), local),
  }
}

function joinPage(result: PhotoBookSelection, part: PhotoBookSelection) {
  if (part.selectionId !== result.selectionId) throw new Error('Selection changed')
  for (const chapter of part.chapters) {
    const previous = result.chapters.at(-1)
    if (previous?.id !== chapter.id) { result.chapters.push(chapter); continue }
    for (const story of chapter.stories) {
      const current = previous.stories.at(-1)
      if (current?.id === story.id) current.photos.push(...story.photos)
      else previous.stories.push(story)
    }
  }
  result.nextCursor = part.nextCursor
}
export type BooksApi = ReturnType<typeof photoBooksApi>
export const artifact = (id: string, file: string) => `/${id}/artifacts/${file}`
export const original = (id: string, revision: number, photo: string) => `/${id}/photos/${encodeURIComponent(photo)}?revision=${revision}`
