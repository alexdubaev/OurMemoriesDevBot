import type { Ref } from 'react'

import { Typography } from '@/components/typography'
import { BrandLogo } from '@/components/BrandLogo'
import { LiquidNavbarSurface, type NimbusFx } from '@/components/ui/liquid-glass-navbar'
import { WebpIcon, type WebpIconName } from '@/components/WebpIcon'
import { useIsMobile } from '@/hooks/use-mobile'

import { useNavigationAppearance, type NavigationTab } from './navigation-appearance-context'

import './BottomNavigation.css'

const columns = { feed: 0, albums: 1, gifts: 3, family: 4 } satisfies Record<NavigationTab, number>

export type BottomNavigationProps = {
  active: NavigationTab
  addButtonRef?: Ref<HTMLButtonElement>
  appearance?: 'default' | 'memoly'
  onAdd?: () => void
  onFamily: () => void
  onAlbums?: () => void
  onFeed: () => void
  onGifts?: () => void
  role: 'full' | 'viewer'
}

export function BottomNavigation({
  active,
  addButtonRef,
  appearance = 'default',
  onAdd,
  onFamily,
  onAlbums,
  onFeed,
  onGifts,
  role,
}: BottomNavigationProps) {
  const navAppearance = useNavigationAppearance()
  const mobile = useIsMobile()
  const style = navAppearance?.style ?? 'classic'
  const glass = mobile && style === 'glass'
  const moving = glass && navAppearance?.motion?.to === active ? navAppearance.motion : null

  function navigate(to: NavigationTab, onClick?: () => void) {
    if (!onClick) return
    navAppearance?.moveIndicator(active, to)
    onClick()
  }

  return (
    <nav
      aria-label="Основная навигация"
      className="astryx-nav"
      data-bottom-navigation-appearance={appearance}
      data-nav-style={style}
      data-slot="bottom-navigation"
      data-testid="bottom-navigation"
    >
      <BrandLogo aria-hidden="true" className="astryx-nav-brand" />
      <LiquidNavbarSurface
        active={columns[active]}
        className="astryx-nav-list"
        enabled={glass}
        tone="dark"
        fromIndex={moving ? columns[moving.from] : undefined}
        onSettled={() => { if (moving) navAppearance?.finishMotion(moving) }}
      >
        <NavButton active={active === 'feed'} fx={moving?.to === 'feed' ? 'glow' : undefined} icon="home" label="Лента" onClick={() => navigate('feed', onFeed)} position="home" />
        <NavButton active={active === 'albums'} fx={moving?.to === 'albums' ? 'spin' : undefined} icon="archive-box" label="Альбомы" onClick={() => navigate('albums', onAlbums)} position="archive-box" />
        {role === 'full' ? (
          <button
            aria-label="Добавить"
            className="astryx-nav-item astryx-nav-add"
            data-liquid-nav-item
            data-nav-position="add"
            disabled={!onAdd}
            onClick={onAdd}
            ref={addButtonRef}
            type="button"
          >
            <span aria-hidden="true" className="astryx-nav-plus"><WebpIcon decorative name="plus" size={glass ? 18 : 20} /></span>
            <Typography as="span" className="nimbus-label" variant="memoryNav">Добавить</Typography>
          </button>
        ) : (
          <div
            aria-label="Режим просмотра"
            className="astryx-nav-item astryx-nav-viewer"
            data-liquid-nav-item
            data-nav-position="viewer"
            data-nav-viewer="true"
            role="img"
          >
            <WebpIcon decorative name="lock" size={glass ? 18 : 20} />
            <Typography as="span" className="nimbus-label" variant="memoryNav">Просмотр</Typography>
          </div>
        )}
        <NavButton active={active === 'gifts'} fx={moving?.to === 'gifts' ? 'pop' : undefined} icon="gift" label="Вишлист" onClick={() => navigate('gifts', onGifts)} position="gifts" />
        <NavButton active={active === 'family'} fx={moving?.to === 'family' ? 'wave' : undefined} icon="family" label="Семья" onClick={() => navigate('family', onFamily)} position="family" />
      </LiquidNavbarSurface>
    </nav>
  )
}

function NavButton({ active, fx, icon, label, onClick, position }: {
  active: boolean
  fx?: NimbusFx
  icon: WebpIconName
  label: string
  onClick?: () => void
  position: string
}) {
  return (
    <button
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      className="astryx-nav-item"
      data-liquid-nav-item
      data-nav-position={position}
      onClick={onClick}
      type="button"
    >
      <span className="astryx-nav-icon nv-ico" data-fx={fx}><WebpIcon decorative name={icon} size={20} /></span>
      <Typography as="span" className="nimbus-label" variant="memoryNav">{label}</Typography>
    </button>
  )
}
