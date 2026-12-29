import type { MemoryReaction } from '@web-app-demo/contracts'
import { useEffect, useRef, type ReactElement } from 'react'

import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Typography } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import type { ReactionHapticStyle } from '@/platform/reaction-haptics'

const reactionOptions: Array<{ value: MemoryReaction; emoji: string; label: string }> = [
  { value: 'heart', emoji: '❤️', label: 'Сердце' },
  { value: 'love', emoji: '🥰', label: 'Влюблённость' },
  { value: 'laugh', emoji: '😂', label: 'Смех' },
  { value: 'touched', emoji: '🥹', label: 'Тронут' },
  { value: 'wow', emoji: '😮', label: 'Удивление' },
  { value: 'clap', emoji: '👏', label: 'Аплодисменты' },
]

export function MemoryReactions({ counts, current, interactive, onSelect, open, point, onOpenChange, onHaptic, returnFocusRef, onComments, commentCount, trigger, onPick }: {
  counts: Partial<Record<MemoryReaction, number>>
  current: MemoryReaction | null
  interactive: boolean
  onSelect: (reaction: MemoryReaction | null) => void
  open: boolean
  point: { x: number; y: number }
  onOpenChange: (open: boolean) => void
  onHaptic?: (style: ReactionHapticStyle) => void
  returnFocusRef: React.RefObject<HTMLElement | null>
  onComments?: (trigger: HTMLButtonElement) => void
  commentCount?: number
  /** Feed taps and long presses share the point anchor. Albums own their trigger. */
  onPick?: (point: { x: number; y: number }) => void
  trigger?: ReactElement
}) {
  const firstChoice = useRef<HTMLButtonElement>(null)
  const pickedFrom = useRef<HTMLButtonElement | null>(null)
  const used = reactionOptions.filter(({ value }) => (counts[value] ?? 0) > 0 && (!onPick || value !== 'heart'))
  useEffect(() => {
    if (open) requestAnimationFrame(() => { if (open) firstChoice.current?.focus({ preventScroll: true }) })
  }, [open])

  const select = (value: MemoryReaction) => {
    onHaptic?.('soft')
    onSelect(current === value ? null : value)
    onOpenChange(false)
  }

  return <>
    {interactive ? <footer className="memory-reaction-footer" data-slot="memory-reaction-footer">
      {onPick ? <button aria-expanded={open} aria-haspopup="dialog" aria-description={counts.heart ? `Сердце, ${counts.heart}${current === 'heart' ? ', ваша реакция' : ''}` : undefined} aria-label={current ? 'Изменить или убрать реакцию' : 'Поставить реакцию'}
        className="ui-v2-reaction-button" data-current-reaction={current ?? undefined} onClick={(event) => {
          const button = event.currentTarget
          pickedFrom.current = button
          const bounds = button.getBoundingClientRect()
          onPick({ x: bounds.left + bounds.width / 2, y: bounds.top })
        }} type="button">
        <WebpIcon decorative name={current === 'heart' ? 'heart-filled' : 'heart'} size={26} />
        {counts.heart ? <Typography as="span" className="reaction-result-count" data-reaction="heart" data-reaction-result="" variant="memoryMeta">{counts.heart}</Typography> : null}
      </button> : null}
      {onComments ? <CommentAction count={commentCount} onClick={onComments} /> : null}
      {used.length ? <div aria-label={`Реакции: ${used.map(({ value, label }) => `${label} ${counts[value]}${current === value ? ', ваша реакция' : ''}`).join(', ')}`} className="memory-reactions" data-slot="memory-reactions" role="group">
      {used.map(({ value, emoji }) => <span className={`reaction-result${current === value ? ' is-mine' : ''}`} data-reaction={value} data-reaction-result="" key={value}>
        <Typography as="span" aria-hidden="true" className="reaction-result-emoji" variant="memoryMeta">{emoji}</Typography>
        <Typography as="span" className="reaction-result-count" variant="memoryMeta">{counts[value]}{current === value ? <span aria-hidden="true" className="reaction-own-dot" /> : null}</Typography>
      </span>)}
      </div> : null}
    </footer> : null}
    {interactive ? <Popover onOpenChange={onOpenChange} open={open}>
      <>{trigger ? <PopoverTrigger asChild>{trigger}</PopoverTrigger> : <PopoverAnchor asChild><span aria-hidden="true" className="reaction-anchor" style={{ left: point.x, top: point.y }} /></PopoverAnchor>}</>
      <PopoverContent align="center" aria-label="Выбрать реакцию" className="reaction-picker" collisionPadding={collisionPadding()} onCloseAutoFocus={(event) => { event.preventDefault(); const target = pickedFrom.current ?? returnFocusRef.current; pickedFrom.current = null; if (interactive && target?.isConnected) target.focus({ preventScroll: true }) }} onEscapeKeyDown={() => onOpenChange(false)} onOpenAutoFocus={(event) => event.preventDefault()} onPointerDownOutside={trigger ? undefined : () => onOpenChange(false)} side="top" sideOffset={14}>
        <div aria-label="Реакции" className="reaction-picker-options" role="group" onKeyDown={(event) => {
          const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
          const index = choices.indexOf(event.target as HTMLButtonElement)
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); choices[(index + 1) % choices.length]?.focus() }
          if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); choices[(index - 1 + choices.length) % choices.length]?.focus() }
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); (event.target as HTMLButtonElement).click() }
        }}>{reactionOptions.map(({ value, emoji, label }, index) => <button aria-label={`${label}${current === value ? ', выбрана' : ''}`} aria-pressed={current === value} className={`reaction-choice${current === value ? ' is-selected' : ''}`} key={value} onClick={() => select(value)} ref={index === 0 ? firstChoice : undefined} title={label} type="button"><Typography as="span" className="reaction-choice-emoji" variant="memoryMeta">{emoji}</Typography>{current === value ? <Typography as="span" aria-hidden="true" className="reaction-choice-check" variant="memoryMeta">✓</Typography> : null}</button>)}</div>
      </PopoverContent>
    </Popover> : null}
  </>
}

function CommentAction({ count, onClick }: { count?: number; onClick: (trigger: HTMLButtonElement) => void }) {
  const label = count === undefined ? 'Открыть комментарии' : `Открыть комментарии, ${count}`
  return <button aria-label={label} className="comments-entry" onClick={(event) => onClick(event.currentTarget)} type="button"><WebpIcon decorative name="comments" size={26} />{count && count > 0 ? <Typography as="span" aria-hidden="true" variant="memoryMeta">{count}</Typography> : null}</button>
}

function collisionPadding() {
  const defaults = { top: 12, right: 12, bottom: 88, left: 12 }
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') return defaults
  const surface = document.querySelector('[data-memoly-feed]') ?? document.documentElement
  const styles = getComputedStyle(surface)
  const inset = (side: 'top' | 'right' | 'bottom' | 'left') => {
    const hostInset = Number.parseFloat(styles.getPropertyValue(`--host-inset-${side}`))
    const safeAreaInset = Number.parseFloat(styles.getPropertyValue(`--reaction-safe-inset-${side}`))
    const finiteNonnegative = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0
    return Math.max(finiteNonnegative(hostInset), finiteNonnegative(safeAreaInset))
  }
  return { top: defaults.top + inset('top'), right: defaults.right + inset('right'), bottom: defaults.bottom + inset('bottom'), left: defaults.left + inset('left') }
}
