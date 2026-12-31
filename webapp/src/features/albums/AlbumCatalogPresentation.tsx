/* eslint-disable typographyPolicy/use-typography-component -- extracted album markup retains the production page’s semantic headings and native controls. */
import type { ReactNode } from 'react'
import type { AlbumDto } from '@web-app-demo/contracts'

import { Button } from '@/components/ui/button'
import { WebpIcon } from '@/components/WebpIcon'
import './cinema-albums.css'
import type { AlbumFilter } from './api'
import type { AlbumGroup } from './child-groups'
import { countLabel, kindNames } from './model'

export type AlbumCardPresentationProps = {
  album: AlbumDto
  cover?: ReactNode
  onOpen: (album: AlbumDto) => void
}

/** Pure album card markup shared by the real catalog and synthetic walkthroughs. */
export function AlbumCardPresentation({ album, cover, onOpen }: AlbumCardPresentationProps) {
  return <button className="albums-card" onClick={() => onOpen(album)} type="button">
    <span className={`albums-cover albums-kind-${album.kind}`}>
      {cover ?? <span>{kindNames[album.kind]}</span>}
    </span>
    <strong>{album.title}</strong>
    <small>{album.kind === 'year' ? `${album.entryCount} из 12 месяцев` : countLabel(album.entryCount, album.kind === 'workshop' ? ['работа', 'работы', 'работ'] : ['история', 'истории', 'историй'])}</small>
  </button>
}

export type AlbumCatalogPresentationProps = {
  hasTabs?: boolean
  albums: AlbumDto[]
  catalogCursor?: string | null
  error?: boolean
  filter: AlbumFilter
  groups?: AlbumGroup[] | null
  loading: boolean
  loadingMore?: boolean
  refreshing?: boolean
  onCreate?: () => void
  onFilterChange: (filter: AlbumFilter) => void
  onLoadMore?: () => void
  onOpenAlbum: (album: AlbumDto) => void
  renderCover?: (album: AlbumDto) => ReactNode
  role: 'full' | 'viewer'
}

/** Pure catalog shell. Fetching, routing and mutations remain owned by AlbumsPage. */
export function AlbumCatalogPresentation({ hasTabs, albums, catalogCursor = null, error = false, filter, groups = null, loading, loadingMore = false, refreshing = false, onCreate, onFilterChange, onLoadMore, onOpenAlbum, renderCover, role }: AlbumCatalogPresentationProps) {
  const albumCard = (album: AlbumDto) => <AlbumCardPresentation album={album} cover={renderCover?.(album)} key={album.id} onOpen={onOpenAlbum} />
  return <>
    {hasTabs ? <h1 className="sr-only">Альбомы</h1> : <div className="albums-heading">
      <h1>Альбомы</h1>
      {role === 'full' ? <Button aria-label="Создать альбом" onClick={onCreate} type="button" variant="link"><WebpIcon decorative name="plus" size={20} />Создать</Button> : null}
    </div>}
    <div aria-label="Фильтр альбомов" className="albums-chips">
      {(['all', 'template', 'custom'] as const).map((value, index) => <button aria-pressed={filter === value} key={value} onClick={() => onFilterChange(value)} type="button">{['Все', 'По шаблону', 'Свои'][index]}</button>)}
    </div>
    {loading ? <Loading /> : groups ? <div className="albums-groups">{groups.map((group) => <section aria-label={group.title} className="albums-group" data-albums-group={group.childId ?? 'family'} key={group.key}><h2 className="albums-group-title">{group.title}</h2><div className="albums-catalog">{group.albums.map(albumCard)}</div></section>)}</div> : <div className="albums-catalog">{albums.map(albumCard)}</div>}
    {!loading && !error && !albums.length ? <div className="albums-empty"><h2>Соберите свою первую историю</h2><p>Здесь будут моменты первого года, открытия и маленькие творения.</p>{role === 'full' ? <Button onClick={onCreate} type="button">Создать альбом</Button> : <p>Альбомы появятся, когда семья их создаст.</p>}</div> : null}
    {catalogCursor && !loading ? <Button disabled={refreshing} loading={loadingMore} onClick={onLoadMore} type="button" variant="secondary">Ещё альбомы</Button> : null}
  </>
}

function Loading() {
  return <div aria-label="Загрузка альбомов" className="albums-loading" role="status"><span /><span /><span /><span /></div>
}
