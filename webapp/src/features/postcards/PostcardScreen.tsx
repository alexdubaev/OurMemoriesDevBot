import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'

function ScreenActions({ children }: { children: ReactNode }) {
  return <footer>{children}</footer>
}

export function PostcardScreen({ title, heading, back, children, actions, suspended = false, className = '' }: {
  title: string; heading?: ReactNode; back: () => void; children: ReactNode; actions: ReactNode; suspended?: boolean; className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    if (suspended) return
    node.showModal()
    // Mobile keyboards can shrink only the visual viewport, leaving 100dvh unchanged.
    const viewport = window.visualViewport
    function fit() {
      const height = viewport && viewport.scale === 1 ? viewport.height : window.innerHeight
      const top = viewport && viewport.scale === 1 ? viewport.offsetTop : 0
      node.style.setProperty('--pc-height', height + 'px')
      node.style.setProperty('--pc-top', top + 'px')
      node.toggleAttribute('data-compact', height < 460)
    }
    fit()
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    window.addEventListener('resize', fit)
    return () => {
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      window.removeEventListener('resize', fit)
      node.close()
    }
  }, [suspended])
  return <dialog ref={ref} aria-label={title} className={'pc-screen ' + className}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); back() }}>
    <header>
      <button className="pc-back" type="button" aria-label="Назад" onClick={back}>
        <WebpIcon name="chevron" decorative size={20}/>
      </button>
      {heading ?? <Text as="h2" variant="memoryEmptyTitle">{title}</Text>}
    </header>
    <div className="pc-scroll">{children}</div>
    {actions != null && <ScreenActions>{actions}</ScreenActions>}
  </dialog>
}
