import { createContext, useContext } from 'react'
import type { ChildDto, PhotoBookSource } from '@web-app-demo/contracts'
import type { HostBridge } from '@/platform/telegram'
import type { BooksApi } from './api'

export type Start = { book: string; confirmRemoval?: boolean } | { create: PhotoBookSource | null }
export type Library = {
  api: BooksApi
  host: HostBridge
  profiles: readonly Pick<ChildDto, 'name' | 'id'>[]
  full: boolean
  familyName: string
  timezone: string
  open: (start: Start) => void
  recent: readonly string[]
  recordOpen: (id: string) => void
  visible: boolean
}
export const LibraryContext = createContext<Library | null>(null)
export function useLibrary() {
  const value = useContext(LibraryContext)
  if (!value) throw new Error('Photo books need a selected family')
  return value
}
export function fiveMonths(timezone: string, today = new Date()) {
  const to = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(today)
  const [year, month] = to.split('-').map(Number)
  const from = new Date(Date.UTC(year, month - 5, 1)).toISOString().slice(0, 10)
  return { from, to }
}
