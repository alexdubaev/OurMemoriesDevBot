// Keep the server's ordering for books that have not been opened in this session.
export function sortRecent<T extends { id: string }>(items: readonly T[], recent: readonly string[]): T[] {
  const positions = new Map(recent.map((id, index) => [id, index]))
  return [...items].sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity))
}
