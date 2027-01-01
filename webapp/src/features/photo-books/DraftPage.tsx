import { photoBookLayout, type PhotoBookAuthor, type PhotoBookPage } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import { DraftImage } from './DraftImage'
import { original } from './api'
import { coordinates, bookFonts, type Size } from './preview'

// Neighbouring sheets keep their image nodes, but have no gesture targets.
export function DraftPage({ book, page, unavailable, measure, active = true }: {
  active?: boolean
  book: PhotoBookAuthor; page: PhotoBookPage; unavailable: () => void
  measure?: (id: string, size: Size) => void
}) {
  const text = page.lines.map(line => line.text).join('\n')
  const { horizontal, vertical } = coordinates(page)
  // Keep the painted elements in place during swaps, even while a drag
  // animation is running. Only their coordinates change. Targets retain reading order.
  const frames = [...page.frames].sort((a, b) => a.photoId.localeCompare(b.photoId))
  return <div className={active ? 'book-draft' : undefined} role="img" aria-label={`Страница ${page.number + 1}. ${text}`} style={{ backgroundColor: page.background }}>
    {frames.map(({ photoId, x, y, width, height, crop }) =>
      <div key={photoId} data-print={photoId} className={active ? 'book-frame' : undefined} data-frame={active ? photoId : undefined} style={{ left: horizontal(x), top: vertical(y), width: horizontal(width), height: vertical(height) }}>
        <div style={{ width: 100 / crop.width + '%', height: 100 / crop.height + '%', transform: `translate(${-crop.x * 100}%, ${-crop.y * 100}%)` }}>
          <DraftImage frame path={original(book.id, book.revision, photoId)} onUnavailable={unavailable}
            onSize={size => measure?.(photoId, size)} />
        </div>
      </div>)}
    {page.lines.map((line, i) => {
      const em = photoBookLayout.millimetres(line.sizePt)
      return <Typography key={i} as="span" style={{
        left: horizontal(line.x), top: vertical(line.baseline - em * 1.33 * .76),
        fontFamily: bookFonts[line.font], fontSize: em * 100 / page.width + 'cqw', color: line.color, lineHeight: 1.33,
      }}>{line.text}</Typography>
    })}
  </div>
}
