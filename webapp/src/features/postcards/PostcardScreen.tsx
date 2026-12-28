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
    return () => node.close()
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
