import { useId, type HTMLAttributes } from 'react'

import { cn } from '@/lib/utils'

export function BrandLogo({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  const filterId = useId()
  return (
    <span {...props} className={cn('memoly-wordmark', className)} data-slot="app-brand">
      <svg aria-hidden="true" width="0" height="0" className="absolute">
        <filter id={filterId} colorInterpolationFilters="sRGB">
          {/* Only the white heart has high green. Punch it out after the contrast edge. */}
          <feColorMatrix in="SourceGraphic" result="cutout" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 -2.2 0 0 2.1" />
          <feDropShadow in="SourceGraphic" dx="0" dy="0" stdDeviation="0.85" floodColor="white" result="edge" />
          <feComposite in="edge" in2="cutout" operator="in" />
        </filter>
      </svg>
      <img alt="memoLy" src="/assets/brand/memoly-logo-correct.webp" width="1200" height="400" draggable={false} style={{ filter: `url(#${filterId})` }} />
    </span>
  )
}
