import type { PrismaTransactionClient } from '../../../idempotency'
export { digest, ownerKey, freeItems } from '../application/wishlist-items'

/** Legacy bookings, event writes and transfers lock this same row before reading JSON. */
export async function lockFreeList(tx: PrismaTransactionClient, ownerHash: string) {
  await tx.$queryRaw`SELECT owner_hash FROM free_wishlists WHERE owner_hash=${ownerHash} FOR UPDATE`
  return tx.freeWishlist.findUnique({ where: { ownerHash } })
}
