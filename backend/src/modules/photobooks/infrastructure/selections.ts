import { photoBookSelectionSchema, photoBookSourceSchema, type PhotoBookSelectionQuery, type PhotoBookSource } from '@web-app-demo/contracts'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import { project } from './sources'
import { missing, type Access } from '../application/access'
import { page, type Reference } from '../application/selection'

export async function selection(tx: Tx, access: Access, id: string) {
  const row = await tx.photoBookSelection.findFirst({ where: {
    id, familyId: access.familyId, authorId: access.userId, accessStamp: access.stamp, expiresAt: { gt: new Date() },
  } })
  if (!row) throw missing()
  const source = photoBookSourceSchema.parse(row.source)
  const projection = await project(tx, access, source, row.snapshot as Reference[])
  return { projection, source, row }
}

export async function selectionPage(tx: Tx, access: Access, input: PhotoBookSource | string, query: PhotoBookSelectionQuery) {
  const { row, projection, source } = typeof input === 'string' ? await selection(tx, access, input) : await (async () => {
    const projection = await project(tx, access, input)
    const row = await tx.photoBookSelection.create({ data: {
      familyId: access.familyId, authorId: access.userId, accessStamp: access.stamp, source: input,
      snapshot: projection.refs, expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
    } })
    return { projection, source: input, row }
  })()
  return photoBookSelectionSchema.parse({
    ...page(projection, query, row.id), source, timezone: access.timezone, expiresAt: row.expiresAt.toISOString(),
  })
}
