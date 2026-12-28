import type { CSSProperties, HTMLAttributes } from 'react'

import { resolveAstryxIconMask } from './astryx-icon-manifest'
import type { WebpIconName, WebpIconState } from './webp-icon-types'

export type { WebpIconName, WebpIconState } from './webp-icon-types'

type IconAccessibility =
  | { decorative: true; label?: never }
  | { decorative?: false; label: string }

export type WebpIconProps = HTMLAttributes<HTMLSpanElement> & IconAccessibility & {
  name: WebpIconName
  size?: number
  state?: WebpIconState
}

export function WebpIcon({
  decorative = false,
  label,
  name,
  size = 24,
  state = 'default',
  style,
  ...props
}: WebpIconProps) {
  const iconStyle = { '--webp-icon-size': `${size}px`, ...style } as CSSProperties

  const { maskImage, maskPosition, maskSize } = resolveAstryxIconMask(name)
  return <span
    {...props}
    aria-hidden={decorative ? true : undefined}
    aria-label={decorative ? undefined : label}
    data-slot="webp-icon"
    data-astryx-icon={name}
    role={decorative ? undefined : 'img'}
    style={{
      ...iconStyle,
      display: 'inline-block',
      flexShrink: 0,
      width: size,
      height: size,
      backgroundColor: state === 'white' ? '#fff' : 'currentColor',
      maskImage,
      maskPosition,
      maskRepeat: 'no-repeat',
      maskSize,
      WebkitMaskImage: maskImage,
      WebkitMaskPosition: maskPosition,
      WebkitMaskRepeat: 'no-repeat',
      WebkitMaskSize: maskSize,
    }}
  />
}
