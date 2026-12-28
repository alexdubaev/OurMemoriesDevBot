import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Typography } from '@/components/typography'

export type UiV2ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & {
  children: ReactNode
  className?: string
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger'
}

/** Shared v2 button surface; feature styles should control placement only. */
export function UiV2Button({ children, className = '', variant = 'secondary', ...props }: UiV2ButtonProps) {
  return <button className={`ui-v2-button ui-v2-button--${variant} ${className}`.trim()} {...props}><Typography as="span">{children}</Typography></button>
}
