import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { photoBookSelectionQuerySchema, photoBookSourceSchema, createPhotoBookRequestSchema, createPhotoBookJobRequestSchema,
  createPhotoBookEditionRequestSchema, updatePhotoBookRequestSchema, photoBookSharingRequestSchema, idempotencyKeyHeadersSchema,
} from '@web-app-demo/contracts'
import type { AuthHttpEnv } from '../../auth'
import { invalid } from '../application/access'
import type { PhotoBookService } from '../application/books'

const uuid = z.uuid().toLowerCase()
const root = '/families/:familyId/photo-books'
type RequestContext = Context<AuthHttpEnv>
function scope(c: RequestContext) {
  return { familyId: uuid.parse(c.req.param('familyId')), principal: { userId: c.var.user.id, sessionId: c.var.user.sessionId } }
}
async function body(c: RequestContext): Promise<unknown> {
  try { return await c.req.json() } catch { throw invalid('Некорректный запрос') }
}

function key(c: RequestContext) {
  return idempotencyKeyHeadersSchema.parse({ 'idempotency-key': c.req.header('Idempotency-Key') })['idempotency-key']
}

export function createPhotoBookRoutes(requireAuth: MiddlewareHandler<AuthHttpEnv>, service: PhotoBookService) {
  const routes = new Hono<AuthHttpEnv>()
  const id = (c: RequestContext) => uuid.parse(c.req.param('id'))
  for (const path of [root, root + '/*']) {
    routes.use(path, async (c, next) => {
      c.header('Cache-Control', 'private, no-store')
      c.header('X-Content-Type-Options', 'nosniff')
      await next()
    }, requireAuth, bodyLimit({ maxSize: 2 * 1024 * 1024 }))
  }
  routes.post(root + '/selections', async c => {
    const source = photoBookSourceSchema.parse(await body(c))
    return c.json(await service.select(scope(c), source, { limit: 48 }), 201)
  })
  routes.get(root + '/selections/:selectionId', async c => {
    const selectionId = uuid.parse(c.req.param('selectionId'))
    const query = photoBookSelectionQuerySchema.parse(c.req.query())
    return c.json(await service.select(scope(c), selectionId, query))
  })
  routes.get(root, async c => c.json(await service.shelf(scope(c), uuid.optional().parse(c.req.query('albumId')))))
  routes.post(root, async c => {
    const input = createPhotoBookRequestSchema.parse(await body(c))
    const { book, replayed } = await service.create(scope(c), input, key(c))
    return c.json(book, replayed ? 200 : 201)
  })
  routes.get(root + '/:id', async c => {
    const editionId = uuid.optional().parse(c.req.query('editionId'))
    return c.json(await service.open(scope(c), id(c), editionId))
  })
  routes.patch(root + '/:id', async c => {
    const input = updatePhotoBookRequestSchema.parse(await body(c))
    return c.json(await service.update(scope(c), id(c), input))
  })
  routes.post(root + '/:id/jobs', async c => {
    const input = createPhotoBookJobRequestSchema.parse(await body(c))
    const { job, replayed } = await service.start(scope(c), id(c), input, key(c))
    return c.json(job, replayed ? 200 : 201)
  })
  routes.get(root + '/:id/jobs/:jobId', async c =>
    c.json(await service.job(scope(c), id(c), uuid.parse(c.req.param('jobId')))))
  routes.post(root + '/:id/jobs/:jobId/cancel', async c =>
    c.json(await service.job(scope(c), id(c), uuid.parse(c.req.param('jobId')), true)))
  routes.post(root + '/:id/editions', async c => {
    const { revision } = createPhotoBookEditionRequestSchema.parse(await body(c))
    return c.json(await service.edition(scope(c), id(c), revision), 201)
  })
  routes.put(root + '/:id/sharing', async c => {
    const { editionId } = photoBookSharingRequestSchema.parse(await body(c))
    return c.json(await service.share(scope(c), id(c), editionId))
  })
  routes.delete(root + '/:id', async c => c.json(await service.remove(scope(c), id(c))))
  async function photo(c: RequestContext, sourceId: string, revision?: number) {
    const photoId = z.string().regex(/^[A-Za-z0-9_:-]{1,160}$/).parse(c.req.param('photoId'))
    const bytes = await service.photo(scope(c), sourceId, photoId, revision)
    c.header('Content-Type', 'image/jpeg')
    return c.body(new Uint8Array(bytes))
  }
  routes.get(root + '/selections/:selectionId/photos/:photoId', c => photo(c, uuid.parse(c.req.param('selectionId'))))
  routes.get(root + '/:id/photos/:photoId', c => photo(c, id(c), z.coerce.number().int().positive().parse(c.req.query('revision'))))
  routes.get(root + '/:id/artifacts/:fileId', async c => {
    const file = await service.file(scope(c), id(c), uuid.parse(c.req.param('fileId')))
    c.header('Content-Type', file.contentType)
    if (file.kind !== 'preview') c.header('Content-Disposition', 'attachment; filename="memoly.' + (file.kind === 'pdf' ? 'pdf' : 'zip') + '"')
    return c.body(new Uint8Array(file.bytes))
  })
  return routes
}
