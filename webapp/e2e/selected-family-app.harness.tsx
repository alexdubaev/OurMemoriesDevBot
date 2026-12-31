import '../src/production.css'
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { CommentDto, GiftDto, GiftEventAction, MemoryReaction } from '@web-app-demo/contracts'
import { AuthContext } from '@/features/auth'
import type { AuthContextValue } from '@/features/auth'
import App from '@/App'
import { createBrowserDevHostBridge } from '@/platform/telegram'
import { activatePrivateCacheIdentity, allowPrivateFamilyCache, cachePrivateImageResponse, persistentUiQueryKey, privateCacheIdentityGeneration, privateFamilyCacheGeneration } from '@/platform/persistence/private-cache'
import { syncPrivateMediaAccessToken } from '@/platform/media/private-media-access'
import { ApiRequestError, type AuthenticatedTransport } from '@/platform/api'
import { giftsQueryKeys } from '@/features/gifts/queries'
import { astryxGiftCover } from '@/components/astryx-icon-manifest'
import { memolyV4ReferenceImages } from './fixtures/memoly-v4-reference-images'
import { bookFixture } from './fixtures/photo-books'
import { albumFixture } from './fixtures/albums'
import type { HttpRequestOptions } from '../src/platform/api/http-client'

const userId = '33333333-3333-4333-8333-333333333333'
const familyId = '11111111-1111-4111-8111-111111111111'
const childId = '55555555-5555-4555-8555-555555555555'
const avatarMediaId = 'aaa00000-0000-4000-8000-000000000012'
const avatarPath = `/api/v1/families/${familyId}/media/${avatarMediaId}/content?variant=display`
const secondUserId = '44444444-4444-4444-8444-444444444444'
const secondFamilyId = '22222222-2222-4222-8222-222222222222'
const secondChildId = '66666666-6666-4666-8666-666666666666'
const secondAvatarMediaId = 'bbb00000-0000-4000-8000-000000000021'
const params = new URLSearchParams(location.search)
const giftId = '88888888-8888-4888-8888-888888888888'
const giftPhotoId = '99999999-9999-4999-8999-999999999999'
const giftFixture = { id: giftId, childId, title: 'Конструктор', url: 'https://shop.example/item', price: '2500 ₽', photoMediaId: giftPhotoId, createdBy: { userId, name: 'Synthetic owner' }, reservation: null, version: 1, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' }
let currentGift: GiftDto = giftFixture
const parties = new Map<string, Extract<GiftEventAction, { action: 'save' }>>()
const createdGifts: GiftDto[] = []
const giftEvidence = { shareBodies: [] as Array<Record<string, unknown>>, metadataRequests: [] as Array<{ familyId: string; url: string }>, uploadReservations: [] as Array<{ purpose: string; contentType: string; byteSize: number; uploadId: string; assetId: string }>, uploadBytes: [] as Array<{ size: number; type: string; name: string }>, finalizedUploads: [] as string[], createBodies: [] as Array<Record<string, unknown>>, updateBodies: [] as Array<Record<string, unknown>> }
const books = params.has('books') ? bookFixture(params) : null
const albums = params.has('albums') ? albumFixture(familyId, childId, userId, params) : null
if (albums && params.has('cinemaDemo')) {
  const first = albums.feedMemories[0]!
  const kind = params.get('firstPost')
  if (kind === 'note' || kind === 'voice') {
    const id = '88888888-8888-4888-8888-888888888888'
    const path = `/api/v1/families/${familyId}/media/${id}/content`
    albums.feedMemories[0] = { ...first, kind, body: 'Сегодня первый снег', attachments: kind === 'note' ? [] : [{
      id, source: 'private_storage', kind: 'voice', width: null, height: null, durationMs: 5000,
      renditionStatus: 'ready', waveform: null, previewPath: null, displayPath: null,
      playbackPath: path + '?variant=playback', originalDownloadPath: path + '?variant=original',
    }] }
  }
}
// Opt in only on the local demo server with native MP4 range responses.
const videoDemo = params.has('cinemaDemo') && params.get('cinemaVideos')
const videoPosters = new Map<string, { width: number; height: number }>()

// Match the 80 px corner markers of both local MP4 fixtures without loading a video before play.
async function videoPoster({ width, height }: { width: number; height: number }) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fdfd00'
  context.fillRect(0, 0, width, height)
  const size = 80
  for (const [color, x, y] of [
    ['#fd0000', 0, 0], ['#0000fe', width - size, 0],
    ['#007f00', 0, height - size], ['#7f007e', width - size, height - size],
  ] as const) {
    context.fillStyle = color
    context.fillRect(x, y, size, size)
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(value => value ? resolve(value) : reject(new Error('Cannot create video poster')), 'image/webp', 1)
  })
  return new Response(blob)
}

if (videoDemo && albums) {
  const feed = albums.feedMemories
  const video = (index: number) => {
    const portrait = index % 2 === 1
    const id = `a8000000-0000-4000-8000-00000000000${index}`
    const path = `/api/v1/families/${familyId}/media/${id}/content`
    const previewPath = path + '?variant=preview'
    const dimensions = portrait ? { width: 360, height: 640 } : { width: 640, height: 360 }
    videoPosters.set(previewPath, dimensions)
    return {
      id, source: 'private_storage' as const, kind: 'video' as const,
      ...dimensions,
      durationMs: 2000, renditionStatus: 'ready' as const, waveform: null,
      previewPath, displayPath: null, playbackPath: path + '?variant=playback', originalDownloadPath: path + '?variant=original',
    }
  }
  const portrait = { ...feed[0]!, id: 'a8100000-0000-4000-8000-000000000001', kind: 'video' as const, attachments: [video(1)], body: 'Вертикальное видео' }
  const landscape = { ...feed[1]!, id: 'a8100000-0000-4000-8000-000000000002', kind: 'video' as const, attachments: [video(2)], body: 'Горизонтальное видео' }
  const group = {
    ...feed[2]!, id: 'a8100000-0000-4000-8000-000000000003', kind: 'media' as const, body: 'Видео и фото вместе',
    attachments: [video(4), video(3), feed[3]!.attachments[0]!, feed[2]!.attachments[0]!],
  }
  if (videoDemo === 'portrait') feed.unshift(portrait)
  else if (videoDemo === 'landscape') feed.unshift(landscape)
  else if (videoDemo === 'mixed') feed.unshift(group)
  else feed.splice(3, 0, portrait, landscape, group)
}
const welcomeClaimKey = `__selected-family-welcome-claimed:${userId}`
const user: NonNullable<AuthContextValue['user']> = { id: userId, email: null, displayName: 'Synthetic owner', role: 'user', theme: 'lavender', createdAt: '2026-10-01T00:00:00.000Z' }
const secondUser = { ...user, id: secondUserId }
const family = { id: familyId, name: 'Семья Алисы', timezone: 'Europe/Moscow', ownerUserId: userId }
const secondFamily = { id: secondFamilyId, name: 'Семья Миши', timezone: 'Europe/Moscow', ownerUserId: userId }
const child = { id: childId, name: 'Алиса', birthDate: '2024-01-17', sex: 'girl', avatarMediaId: avatarMediaId as string | null, avatarCrop: null as { x: number; y: number; width: number; height: number } | null, version: 1, isComplete: true }
const secondChild = { id: secondChildId, name: 'Миша', birthDate: '2023-08-04', sex: 'boy', avatarMediaId: secondAvatarMediaId as string | null, avatarCrop: null as { x: number; y: number; width: number; height: number } | null, version: 1, isComplete: true }
const familyResponse = { family, child: params.has('noChild') ? null : child,
  ...(params.has('giftSiblings') ? { children: [child, secondChild] } : {}) }
const secondFamilyResponse = { family: secondFamily, child: secondChild }
const member = { userId, avatarPath: null, displayName: 'Synthetic owner', familyDisplayName: null, role: params.has('viewer') ? 'viewer' : 'full', isOwner: !params.has('viewer'), joinedAt: '2026-10-01T00:00:00.000Z', version: 1 }
const members = [member]
const home = {
  version: 1, ownFamilyId: familyId, ownFamilyStatus: 'active', canCreateOwnFamily: false,
  items: [
    { familyId, name: family.name, displaySubtitle: child.name, childAvatarMediaId: avatarMediaId, childAvatarCrop: null, isOwner: true, role: 'full', setupStatus: 'ready', capabilities: { canCreateInvite: true, canManageMembers: true, canEditChild: true, canPublishNote: true, canPublishPhoto: true, canPublishVoice: true, canPublishVideo: false, canUploadChildAvatar: true }, unreadCount: params.has('bookUnread') ? 3 : null, unreadState: params.has('bookUnread') ? 'ready' : 'not_enabled', membershipEpoch: 1 },
    { familyId: secondFamilyId, name: secondFamily.name, displaySubtitle: secondChild.name, childAvatarMediaId: secondAvatarMediaId, childAvatarCrop: null, isOwner: true, role: 'full', setupStatus: 'ready', capabilities: { canCreateInvite: true, canManageMembers: true, canEditChild: true, canPublishNote: true, canPublishPhoto: true, canPublishVoice: true, canPublishVideo: false, canUploadChildAvatar: true }, unreadCount: null, unreadState: 'not_enabled', membershipEpoch: 1 },
  ],
  nextCursor: null,
}
function currentHome() {
  return { ...home, items: home.items.filter((item) => !params.has('onlyOneFamily') || item.familyId === familyId).map((item) => item.familyId === familyId
    ? { ...item, childAvatarMediaId: child.avatarMediaId, childAvatarCrop: child.avatarCrop }
    : item) }
}

activatePrivateCacheIdentity(userId)
if (!params.has('hubFirst')) allowPrivateFamilyCache(userId, familyId, 1)
allowPrivateFamilyCache(secondUserId, secondFamilyId)
syncPrivateMediaAccessToken('synthetic-selected-family-token', userId)

const timeline: Array<{ stage: string; at: number; url?: string; cacheHit?: boolean; duration?: number }> = []
const rawPaths: string[] = []
const memoryQueries: string[] = []
const nativeIdbGet = IDBObjectStore.prototype.get
IDBObjectStore.prototype.get = function (query: IDBValidKey | IDBKeyRange) {
  const request = nativeIdbGet.call(this, query)
  if (typeof query === 'string' && query.includes(':image:')) {
    const startedAt = performance.now()
    timeline.push({ stage: 'idb:image:start', at: startedAt })
    request.addEventListener('success', () => timeline.push({ stage: 'idb:image:ready', at: performance.now(), cacheHit: request.result !== undefined, duration: performance.now() - startedAt }), { once: true })
    request.addEventListener('error', () => timeline.push({ stage: 'idb:image:error', at: performance.now(), duration: performance.now() - startedAt }), { once: true })
  }
  return request
}
const nativeCreateObjectURL = URL.createObjectURL.bind(URL)
const nativeRevokeObjectURL = URL.revokeObjectURL.bind(URL)
const liveBlobUrls = new Set<string>()
URL.createObjectURL = (blob) => { const url = nativeCreateObjectURL(blob); liveBlobUrls.add(url); return url }
URL.revokeObjectURL = (url) => { liveBlobUrls.delete(url); nativeRevokeObjectURL(url) }
const imageDecode = HTMLImageElement.prototype.decode
HTMLImageElement.prototype.decode = function () {
  const url = this.currentSrc || this.src
  timeline.push({ stage: 'decode:start', at: performance.now(), url })
  return imageDecode.call(this).then(() => { timeline.push({ stage: 'decode:ready', at: performance.now(), url }) })
}
Object.assign(window, {
  __selectedFamilyAvatarTimeline: timeline,
  __selectedFamilyRawPaths: rawPaths,
  __selectedFamilyMemoryQueries: memoryQueries,
  __selectedFamilyAvatarRequests: [] as number[],
  __selectedFamilyLiveBlobCount: () => liveBlobUrls.size,
  __selectedFamilyIsBlobLive: (url: string) => liveBlobUrls.has(url),
  __selectedFamilyUpdateAvatar: (mediaId: string | null, crop: typeof child.avatarCrop) => {
    child.avatarMediaId = mediaId
    child.avatarCrop = crop
    timeline.push({ stage: 'profile:save', at: performance.now(), url: mediaId ?? undefined })
    window.dispatchEvent(new CustomEvent('member-avatar-updated', { detail: { accountId: userId } }))
  },
  __selectedFamilyRevokeAccess: () => window.dispatchEvent(new CustomEvent('memoly:private-family-access-revoked', { detail: { userId, familyId } })),
  __selectedFamilyChangeAccount: () => undefined as void,
  __selectedFamilyGiftEvidence: giftEvidence,
})
const nativeFetch = window.fetch.bind(window)
window.fetch = (async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href)
  if (videoDemo && url.origin === location.origin && url.pathname === `/api/v1/families/${familyId}/media/playback-session`) {
    return Response.json({})
  }
  if (url.pathname.startsWith('/e2e/gift-upload/')) {
    const body = init?.body
    if (body instanceof Blob) giftEvidence.uploadBytes.push({ size: body.size, type: body.type, name: body instanceof File ? body.name : '' })
    return new Response(null, { status: 200 })
  }
  return nativeFetch(input, init)
}) as typeof window.fetch

// Standalone preview only. Nothing here reaches a backend or survives a reload.
const demoComments = new Map<string, CommentDto[]>()
const demoRequests = new Map<string, CommentDto>()
const demoSummary = (memoryId: string) => ({
  memoryId, count: demoComments.get(memoryId)?.length ?? 0, capabilities: { read: true, create: true },
})

function previewDiscussion(path: string, options?: HttpRequestOptions) {
  const prefix = `/api/v1/families/${familyId}/memories/`
  if (!params.has('cinemaDemo') || !path.startsWith(prefix)) return
  const [memoryId, action, id] = path.slice(prefix.length).split('?')[0].split('/')
  const method = options?.method ?? 'GET'
  if (memoryId === 'comment-summaries') {
    const { memoryIds } = options?.body as { memoryIds: string[] }
    return { items: memoryIds.map(demoSummary) }
  }
  const memory = albums?.feedMemories.find((item) => item.id === memoryId)
  if (!memory) return
  if (action === 'reaction' && method === 'PUT') {
    const { reaction } = options?.body as { reaction: MemoryReaction | null }
    memory.currentUserReaction = reaction
    memory.reactionCounts = reaction ? { [reaction]: 1 } : {}
    memory.likes = { likedByMe: reaction === 'heart', count: reaction ? 1 : 0 }
    return { currentUserReaction: reaction, reactionCounts: memory.reactionCounts, likes: memory.likes }
  }
  if (action !== 'comments') return
  const comments = demoComments.get(memoryId) ?? []
  demoComments.set(memoryId, comments)
  if (method === 'GET') return { items: comments.slice(0, 20), nextCursor: null, summary: demoSummary(memoryId) }
  const now = new Date().toISOString()
  if (method === 'POST') {
    const key = memoryId + ':' + (new Headers(options?.headers).get('Idempotency-Key') ?? crypto.randomUUID())
    let comment = demoRequests.get(key)
    if (!comment) {
      comment = { id: crypto.randomUUID(), memoryId, familyId, body: (options?.body as { body: string }).body,
        author: { id: userId, name: 'Папа', avatarPath: null, avatarCrop: null }, createdAt: now, updatedAt: now,
        version: 1, capabilities: { edit: true, delete: true } }
      comments.unshift(comment)
      demoRequests.set(key, comment)
    }
    return { comment, summary: demoSummary(memoryId) }
  }
  const index = comments.findIndex((comment) => comment.id === id)
  if (index < 0) throw new ApiRequestError(404, 'NOT_FOUND', 'Comment not found')
  if (method === 'DELETE') {
    comments.splice(index, 1)
    return { deletedId: id, summary: demoSummary(memoryId) }
  }
  if (method === 'PATCH') {
    const comment = comments[index]
    comment.body = (options?.body as { body: string }).body
    comment.version += 1
    comment.updatedAt = now
    return { comment, summary: demoSummary(memoryId) }
  }
}

const transport = {
  request: async (path: string, schema: { parse: (value: unknown) => unknown }, options?: HttpRequestOptions) => {
    if (path.includes('/photo-books')) return books ? schema.parse(await books.request(path, options)) : schema.parse({ items: [] })
    const preview = previewDiscussion(path, options)
    if (preview) return schema.parse(preview)
    if (albums) {
      try { const response = await albums.request(path, options); if (response.handled) return schema.parse(response.value) }
      catch (reason) {
        const evidence = (window as typeof window & { __albumsEvidence?: { errors?: string[] } }).__albumsEvidence
        if (evidence) { evidence.errors ??= []; evidence.errors.push(`${options?.method ?? 'GET'} ${path}: ${reason instanceof Error ? reason.message : String(reason)}`) }
        throw reason
      }
    }
    if (path.startsWith('/api/v1/me/families')) {
      const startedAt = performance.now()
      timeline.push({ stage: 'rights:data:home:start', at: startedAt })
      const homeDelay = Number(params.get('homeDelay') ?? 0)
      if (homeDelay > 0) await new Promise((resolve) => window.setTimeout(resolve, homeDelay))
      timeline.push({ stage: 'rights:data:home', at: performance.now(), duration: performance.now() - startedAt })
      return schema.parse(currentHome())
    }
    if (path === `/api/v1/families/${familyId}`) { const startedAt = performance.now(); timeline.push({ stage: 'rights:data:family:start', at: startedAt }); timeline.push({ stage: 'rights:data:family', at: performance.now(), duration: performance.now() - startedAt }); return schema.parse(familyResponse) }
    if (path === `/api/v1/families/${secondFamilyId}`) { const startedAt = performance.now(); timeline.push({ stage: 'rights:data:family:start', at: startedAt }); timeline.push({ stage: 'rights:data:family', at: performance.now(), duration: performance.now() - startedAt }); return schema.parse(secondFamilyResponse) }
    if (path === `/api/v1/families/${familyId}/members` || path === `/api/v1/families/${secondFamilyId}/members`) return schema.parse({ items: members })
    if (path === `/api/v1/families/${familyId}/invites` || path === `/api/v1/families/${secondFamilyId}/invites`) return schema.parse({ items: [] })
    if (path === `/api/v1/families/${familyId}/usage` || path === `/api/v1/families/${secondFamilyId}/usage`) return schema.parse({ usedBytes: 0, quotaBytes: null })
    if (path === `/api/v1/families/${familyId}/max-channel` || path === `/api/v1/families/${secondFamilyId}/max-channel`) return schema.parse({ state: 'unconfigured', title: null, canManage: true })
    if (path === `/api/v1/families/${familyId}/gifts/metadata` && options?.method === 'POST') {
      const body = options.body as { url: string }
      giftEvidence.metadataRequests.push({ familyId, url: body.url })
      const delay = Number(params.get('giftMetadataDelay') ?? 0)
      if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay))
      const state = params.get('giftMetadata') ?? 'ready'
      if (state === 'unavailable' || state === 'unsupported') return schema.parse({ status: state, title: null, price: null, photo: null })
      if (state === 'partial') return schema.parse({ status: 'partial', title: 'Кукла для игры', price: null, photo: null })
      const bytes = new Uint8Array(await (await nativeFetch(astryxGiftCover.url)).arrayBuffer())
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      return schema.parse({ status: 'ready', title: 'Игрушка из магазина', price: '3490 ₽', photo: { contentType: 'image/webp', dataBase64: btoa(binary) } })
    }
    if (path === `/api/v1/families/${familyId}/uploads` && options?.method === 'POST') {
      const body = options.body as { purpose: string; contentType: string; byteSize: number }
      const uploadId = crypto.randomUUID()
      const assetId = crypto.randomUUID()
      giftEvidence.uploadReservations.push({ ...body, uploadId, assetId })
      return schema.parse({ assetId, upload: { uploadId, method: 'PUT', url: `${location.origin}/e2e/gift-upload/${uploadId}`, headers: { 'Content-Type': body.contentType, 'If-None-Match': '*' }, contentLength: body.byteSize, expiresAt: '2026-10-24T12:00:00.000Z' }, reservationExpiresAt: '2026-10-24T12:00:00.000Z' })
    }
    if (path.startsWith(`/api/v1/families/${familyId}/uploads/`) && path.endsWith('/finalize') && options?.method === 'POST') {
      const uploadId = path.split('/').at(-2)!
      const reservation = giftEvidence.uploadReservations.find((entry) => entry.uploadId === uploadId)!
      const assetId = reservation.assetId
      giftEvidence.finalizedUploads.push(assetId)
      return schema.parse({ asset: { id: assetId, purpose: reservation.purpose, kind: 'photo', originalStatus: 'stored', renditionStatus: 'ready', width: 72, height: 72, durationMs: null, waveform: null, previewPath: `/api/v1/families/${familyId}/media/${assetId}/content?variant=preview`, displayPath: `/api/v1/families/${familyId}/media/${assetId}/content?variant=display`, playbackPath: null, originalDownloadPath: `/api/v1/families/${familyId}/media/${assetId}/content?variant=original` } })
    }
    if (path === `/api/v1/families/${familyId}/gifts/shares` && options?.method === 'POST') {
      giftEvidence.shareBodies.push(options.body as Record<string, unknown>)
      return schema.parse({ token: 'A'.repeat(43) })
    }
    if (path === `/api/v1/families/${familyId}/gifts` && options?.method === 'POST') {
      const body = options.body as { title: string; url: string; price?: string; photoMediaId: string }
      giftEvidence.createBodies.push(body)
      const created = { ...giftFixture, id: crypto.randomUUID(), title: body.title, url: body.url, price: body.price ?? null, photoMediaId: body.photoMediaId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
      createdGifts.unshift(created)
      return schema.parse({ gift: created })
    }
    if (path === `/api/v1/gift-events/${familyId}`) {
      const body = options?.body as GiftEventAction
      if (body.action === 'save' && body.childId) parties.set(body.childId, body)
      const saved = body.childId && parties.get(body.childId)
      const summary = saved && {
        id: '76555555-5555-4555-8555-555555555555', title: saved.card.title, date: saved.card.date,
        version: 1, state: saved.publish ? 'published' : 'draft', active: saved.publish, count: saved.items.length,
      }
      const event = saved && summary && (body.action === 'save' || body.eventId === summary.id)
        ? { ...summary, card: saved.card, items: saved.items, timezone: family.timezone,
          token: saved.publish ? 'P'.repeat(43) : null, photoConsent: saved.photoConsent }
        : null
      const familyGift = body.childId === secondChild.id
        ? { ...giftFixture, id: '87555555-5555-4555-8555-555555555555', childId: secondChild.id, title: 'Паровоз' } : currentGift
      const { id, title, url, price, version } = familyGift
      return schema.parse({ event, events: summary ? [summary] : [], nextCursor: null, gifts: [{
        id, title, url, price, version, status: 'free', plan: null, priority: 'normal', basePriority: 'normal',
        familyGift, freePhoto: null, pledges: [], mine: null,
      }] })
    }
    if (path === `/api/v1/families/${familyId}/gifts`) {
      if (params.has('giftAccessDenied')) throw new ApiRequestError(404, 'NOT_FOUND', 'Family membership revoked')
      const siblingGifts = params.has('giftSiblings')
        ? [{ ...giftFixture, id: '87555555-5555-4555-8555-555555555555', childId: secondChild.id, title: 'Паровоз' }] : []
      return schema.parse({ gifts: [...createdGifts, currentGift, ...siblingGifts] })
    }
    if (path === `/api/v1/families/${familyId}/gifts/${giftId}` && options?.method === 'PATCH') {
      ;(window as typeof window & { __selectedFamilyGiftSaveStarted?: boolean }).__selectedFamilyGiftSaveStarted = true
      const delay = Number(params.get('giftSaveDelay') ?? 0)
      if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay))
      const body = options.body as { title?: string; url?: string; price?: string | null; photoMediaId?: string }
      giftEvidence.updateBodies.push(body)
      currentGift = { ...currentGift, title: body.title ?? currentGift.title, url: body.url ?? currentGift.url, price: body.price === undefined ? currentGift.price : body.price, photoMediaId: body.photoMediaId ?? currentGift.photoMediaId, version: 2, updatedAt: '2026-10-24T10:00:00.000Z' }
      return schema.parse({ gift: currentGift })
    }
    if (path.startsWith(`/api/v1/families/${familyId}/memories`) || path.startsWith(`/api/v1/families/${secondFamilyId}/memories`)) {
      memoryQueries.push(path)
      const items = !path.includes(familyId) ? [] : params.has('feedPhotos') ? albums?.feedMemories ?? [] : params.has('channelMemory') ? [syntheticChannelMemory()] : []
      return schema.parse({ items, nextCursor: null })
    }
    if (path.startsWith(`/api/v1/families/${familyId}/questions/`) && options?.method === 'POST') {
      const body = options.body as { days?: number; time?: string }
      return schema.parse({ turn: child.id, days: body.days ?? 0, time: body.time ?? '19:00', connected: true, timezone: 'Europe/Moscow' })
    }
    if (path === '/api/v1/me/welcome/claim') {
      if (!params.has('welcomeFirst') || sessionStorage.getItem(welcomeClaimKey) === 'claimed') {
        return schema.parse({ showWelcome: false })
      }
      sessionStorage.setItem(welcomeClaimKey, 'claimed')
      return schema.parse({ showWelcome: true })
    }
    throw new Error(`Unexpected synthetic API request: ${path}`)
  },
  raw: async (path: string) => {
    if (books && path.includes('/photo-books')) return books.raw(path)
    rawPaths.push(path)
    const poster = videoPosters.get(path)
    if (poster) return videoPoster(poster)
    const albumImage = await albums?.raw(path)
    if (albumImage) return albumImage
    if ((child.avatarMediaId && path.startsWith(`/api/v1/families/${familyId}/media/${child.avatarMediaId}/content?variant=display`)) || path.startsWith(`/api/v1/families/${secondFamilyId}/media/${secondChild.avatarMediaId}/content?variant=display`)) {
      const requests = (window as typeof window & { __selectedFamilyAvatarRequests: number[] }).__selectedFamilyAvatarRequests
      requests.push(performance.now())
      timeline.push({ stage: 'fetch:start', at: performance.now(), url: path })
      const delay = Number(params.get('avatarDelay') ?? 0)
      if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay))
      timeline.push({ stage: 'fetch:ready', at: performance.now(), url: path })
    }
    const response = await fetch(params.has('cinemaDemo') ? '/assets/max-demo/autumn.webp' : memolyV4ReferenceImages['portrait-girl'].dataUrl)
    return new Response(await response.blob(), { status: 200, headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'image/svg+xml' } })
  },
} as unknown as AuthenticatedTransport

function syntheticChannelMemory() {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    familyId,
    childId,
    author: { id: secondUserId, name: 'Synthetic channel publisher', avatarPath: null, avatarCrop: null },
    kind: 'note',
    body: 'Synthetic channel memory',
    occurredAt: '2026-10-17T10:00:00.000Z',
    firstPublishedAt: '2026-10-17T10:00:00.000Z',
    sourcePublishedAt: null,
    createdAt: '2026-10-17T10:00:00.000Z',
    version: 1,
    status: 'published',
    attachments: [],
    reactionCounts: {},
    currentUserReaction: null,
    likes: { count: 0, likedByMe: false },
    capabilities: { edit: false, delete: false, like: true },
    publicationAttribution: { kind: 'channel', name: 'Домашний канал', avatarPath: `/api/v1/families/${familyId}/media/max-channels/1234567890123456789/avatar` },
  }
}

const hostBridge = (() => {
  const base = createBrowserDevHostBridge()
  const handlers: Array<() => void> = []
  Object.assign(window, { __albumsTriggerBack: () => handlers.at(-1)?.() })
  return { ...base, onBack: (handler: () => void) => { handlers.push(handler); return () => { const index = handlers.lastIndexOf(handler); if (index >= 0) handlers.splice(index, 1) } } }
})()

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
queryClient.setQueryData(persistentUiQueryKey(userId), params.has('hubFirst')
  ? { home, family: null, members, screen: 'hub', selectedFamilyId: null, membershipEpoch: null, filter: 'all' }
  : { home, family: familyResponse, members, screen: params.get('savedTab') ?? 'feed', selectedFamilyId: familyId, membershipEpoch: 1, filter: 'all' })
queryClient.setQueryData(persistentUiQueryKey(secondUserId), { home, family: secondFamilyResponse, members, screen: 'feed', selectedFamilyId: secondFamilyId, membershipEpoch: 1, filter: 'all' })
if (params.has('giftAccessDenied')) queryClient.setQueryData(giftsQueryKeys.list(familyId, userId, 1), [currentGift])
Object.assign(window, { __selectedFamilyGiftCached: () => queryClient.getQueryData(giftsQueryKeys.list(familyId, userId, 1)) })

export function SelectedFamilyAppHarness() {
  const [activeUser, setActiveUser] = useState(user)
  Object.assign(window, { __selectedFamilyChangeAccount: () => {
    activatePrivateCacheIdentity(secondUserId)
    syncPrivateMediaAccessToken('synthetic-selected-family-token-2', secondUserId)
    setActiveUser(secondUser)
  } })
  return <AuthContext.Provider value={{ user: activeUser, externalIdentityProvider: 'max', isBootstrapping: false, isAuthenticated: true, sessionError: null, retrySession: async () => undefined, transport, updateTheme: async () => undefined, authenticateHost: async () => undefined, authenticateTelegram: async () => undefined, authenticateMax: async () => undefined, startBrowserLink: async () => { throw new Error('not used') }, browserLinkStatus: async () => { throw new Error('not used') }, approveBrowserLink: async () => undefined, redeemBrowserLink: async () => undefined, register: async () => undefined, login: async () => undefined, logout: async () => undefined, requestPasswordReset: async () => undefined, confirmPasswordReset: async () => undefined }}>
    <QueryClientProvider client={queryClient}><App hostBridge={hostBridge} /></QueryClientProvider>
  </AuthContext.Provider>
}

async function render() {
  if (params.has('cached')) {
    const cachedBytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/F2sAAAAASUVORK5CYII='), (char) => char.charCodeAt(0))
    await cachePrivateImageResponse(userId, avatarPath, new Response(new Blob([cachedBytes], { type: 'image/png' }), { status: 200, headers: { 'Content-Type': 'image/png' } }), privateCacheIdentityGeneration(), privateFamilyCacheGeneration(userId, familyId))
  }
  createRoot(document.getElementById('root')!).render(<SelectedFamilyAppHarness />)
}
void render()
