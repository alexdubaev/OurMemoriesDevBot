import { createHash } from 'node:crypto'
import { cinemaAccentSchema, type CinemaAccent } from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import type { PrivateStorage } from '../../../storage'

// Each immutable key is a monotonically increasing version, independent of clock
// skew and the provider's listing order. Only the body contains the preference.
export function createAccountAccents(db: DbClient, storage: PrivateStorage) {
  async function readVersion(key: string) {
    const data = await storage.readRange(key, { start: 0, end: 6 })
    return data ? new TextDecoder().decode(data) : null
  }

  async function access(userId: string, next?: CinemaAccent) {
    const prefix = 'account-accents/' + createHash('sha256').update('cinema:v1:' + userId).digest('hex')
    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${prefix}, 0))`
      const versions = (await storage.listObjects(prefix))
        .map(({ key }) => key)
        .filter((key) => key.startsWith(prefix + '/') && /^\d{20}$/.test(key.slice(prefix.length + 1)))
        .sort()
      const latest = versions.at(-1)
      if (!next) {
        return { accent: latest ? cinemaAccentSchema.parse(await readVersion(latest)) : 'orange' as const }
      }

      const version = latest ? BigInt(latest.slice(-20)) + 1n : 1n
      const key = prefix + '/' + String(version).padStart(20, '0')
      const blob = new Blob([next])
      try {
        await storage.writeObject({ key, body: blob.stream(), contentLength: blob.size, contentType: 'text/plain' })
      } catch (error) {
        // A provider can lose the acknowledgement after committing the bytes.
        if (await readVersion(key) !== next) throw error
      }

      // The next writer retries failed cleanup. Keep the lock while cleaning up
      // so a concurrent filesystem listing cannot stat a just-deleted object.
      await Promise.allSettled(versions.map((oldKey) => storage.deleteObject(oldKey)))
      return { accent: next }
    }, { timeout: 15_000 })
  }
  return {
    read: (userId: string) => access(userId),
    save: (userId: string, accent: CinemaAccent) => access(userId, accent),
  }
}
