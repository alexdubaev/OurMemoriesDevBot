import { Typography } from '@/components/typography'
import { useContext, useEffect, useState } from 'react'
import type { PhotoBookShelfItem } from '@web-app-demo/contracts'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { WebpIcon } from '@/components/WebpIcon'
import { artifact } from './api'
import { BookImage } from './BookImage'
import { LibraryContext } from './scope'
import { sortRecent } from './recent'

export function Shelf({ albumId }: { albumId?: string }) {
  const library = useContext(LibraryContext)
  const api = library?.api
  const [items, setItems] = useState<PhotoBookShelfItem[]>()
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!api) return
    let alive = true
    let timer: number | undefined
    async function read() {
      try {
        const response = await api!.shelf(albumId)
        if (!alive) return
        setFailed(false)
        setItems(response.items)
        if (response.items.some(i => i.state === 'building')) timer = window.setTimeout(read, 3200)
      } catch {
        if (alive) { setFailed(true); setItems([]) }
      }
    }
    void read()
    return () => { alive = false; clearTimeout(timer) }
  }, [api, albumId, retry])
  if (!library || (albumId && !items?.length)) return null
  return <section className={albumId ? 'book-related' : 'book-shelf'} aria-label="Полка фотокниг">
    {albumId ? <Typography as="h2" variant="memoryScreen">Фотокниги</Typography> : null}
    {failed ? <div role="alert"><Typography as="span" variant="memoryBodyMedium">Не удалось открыть полку </Typography><Button variant="link" onClick={() => setRetry(n => n + 1)}>Повторить</Button></div> :
      items?.length === 0 ? <div role="status"><Typography as="span" variant="memoryBodyMedium">Здесь пока нет книг</Typography></div> : null}
    {items?.length ? <div className="book-covers">
      {sortRecent(items, library.recent).map(item => <div className="book-tile" key={item.id}>
        <button className="book-cover" aria-label={item.title} type="button" onClick={() => library.open({ book: item.id })}>
          {item.coverFileId ? <BookImage lazy path={artifact(item.id, item.coverFileId)} onUnavailable={() => setItems(old => old?.filter(i => i.id !== item.id))} /> : <Typography as="span">{item.title}</Typography>}
        </button>
        {library.full && item.role === 'author' ? <DropdownMenu modal={false}>
          <DropdownMenuTrigger className="book-cover-menu" aria-label={`Меню книги «${item.title}»`}>
            <WebpIcon name="more" size={20} decorative />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={12} className="book-options-menu">
            <DropdownMenuItem variant="destructive" onSelect={() => library.open({ book: item.id, confirmRemoval: true })}>
              <WebpIcon name="trash" size={20} decorative /><Typography as="span" variant="memoryBody">Удалить книгу</Typography>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu> : null}
      </div>)}
    </div> : null}
  </section>
}

export function BookTabs({ books, select }: { books: boolean; select: (books: boolean) => void }) {
  return <div className="book-tabs" role="tablist" aria-label="Коллекция" onKeyDown={event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? false : event.key === 'End' || !books
    select(next)
    event.currentTarget.querySelectorAll('button')[Number(next)]?.focus()
  }}>
    {['Альбомы', 'Фотокниги'].map((name, i) => <button key={name} type="button" role="tab" tabIndex={books === !!i ? 0 : -1}
      aria-selected={books === !!i} onClick={() => select(!!i)}><Typography as="span" variant="memoryBodyMedium">{name}</Typography></button>)}
  </div>
}
