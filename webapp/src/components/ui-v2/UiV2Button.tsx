import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Button } from '@/components/ui/button'

export type UiV2ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & {
  children: ReactNode
  className?: string
  loading?: boolean
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger'
}

/** Shared v2 button surface; feature styles should control placement only. */
export function UiV2Button({ children, className = '', variant = 'secondary', ...props }: UiV2ButtonProps) {
  const action = variant === 'danger' ? 'destructive' : variant === 'quiet' ? 'ghost' : variant
  return <Button className={className} variant={action} {...props}>{children}</Button>
}
