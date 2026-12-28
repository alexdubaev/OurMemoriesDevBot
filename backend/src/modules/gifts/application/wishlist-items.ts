import { createHash } from 'node:crypto'
import type { FreeList } from '@web-app-demo/contracts'

export const digest = (s: string) => createHash('sha256').update(s).digest('base64url')
export const ownerKey = (session: string) => digest('owner:' + session)
type FreeItem = Omit<FreeList['items'][number], 'status'> & { holder: string | null }
export const freeItems = (row: { items: unknown }) => row.items as FreeItem[]
