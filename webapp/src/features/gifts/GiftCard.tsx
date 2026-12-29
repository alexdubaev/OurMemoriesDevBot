import { useState, type ReactNode } from 'react'
import { WebpIcon } from '@/components/WebpIcon'
import { Priority } from './EventControls'
import type { GiftItem } from './event-api'
import type { GiftDto } from '@web-app-demo/contracts'

import { Typography } from '@/components/typography'
import type { AuthenticatedTransport } from '@/platform/api'
import { usePrivateImageResource, type PrivateImageResourceState } from '@/platform/media/use-private-image-url'

import { giftPhotoPath } from './api'
import { boughtSummary, giftActions, reservationStatus, shopName, type GiftViewer } from './model'

export type GiftActionKind = 'reserve' | 'cancel' | 'bought' | 'unbought'

export type GiftCardProps = {
  accountId: string
  familyId: string
  eventItem?: GiftItem
  details?: ReactNode
  gift: GiftDto
  /** Another action is running, so every button on the page waits. */
  locked: boolean
  onAction: (gift: GiftDto, action: GiftActionKind) => void
  onDelete: (gift: GiftDto) => void
  onEdit: (gift: GiftDto) => void
  onOpenLink: (gift: GiftDto) => void
  pendingAction: GiftActionKind | null
  scopeKey: string
  timeZone?: string
  transport: AuthenticatedTransport
  variant: 'open' | 'bought'
  viewer: GiftViewer
}

export type GiftCardPresentationProps = Pick<GiftCardProps, 'eventItem' | 'details' | 'gift' | 'locked' | 'onAction' | 'onDelete' | 'onEdit' | 'onOpenLink' | 'pendingAction' | 'timeZone' | 'variant' | 'viewer'> & {
  photo: PrivateImageResourceState
}

export function GiftCard({
  accountId, familyId, eventItem, details, gift, locked, onAction, onDelete, onEdit, onOpenLink, pendingAction, scopeKey, timeZone, transport, variant, viewer,
}: GiftCardProps) {
  const photo = usePrivateImageResource(accountId, giftPhotoPath(familyId, gift.photoMediaId), transport, true, undefined, scopeKey)
  return <GiftCardPresentation eventItem={eventItem} details={details} gift={gift} locked={locked} onAction={onAction} onDelete={onDelete} onEdit={onEdit} onOpenLink={onOpenLink} pendingAction={pendingAction} photo={photo} timeZone={timeZone} variant={variant} viewer={viewer} />
}

/** Pure card markup shared by the live wishlist and synthetic walkthroughs. */
export function GiftCardPresentation({ eventItem, details: children, gift, locked, onAction, onDelete, onEdit, onOpenLink, pendingAction, photo, timeZone, variant, viewer }: GiftCardPresentationProps) {
  const [expanded, setExpanded] = useState(false)
  const actions = giftActions(gift, viewer)
  const coordinated = !!eventItem && (eventItem.pledges.length > 0 || eventItem.status === 'sharing' || eventItem.status === 'purchased')
  const status = reservationStatus(gift, viewer.currentUserId)
  const shop = shopName(gift.url)
  const meta = [gift.price, shop].filter(Boolean).join(' · ')
  const showStatus = variant === 'open'
  const labels: Record<GiftActionKind, string> = {
    reserve: 'Забронирую', cancel: 'Снять бронь', bought: 'Купил(а)', unbought: 'Отменить отметку',
  }
  const available: GiftActionKind[] = coordinated ? [] : [
    ...(actions.canReserve ? ['reserve' as const] : []),
    ...(actions.canMarkBought ? ['bought' as const] : []),
    ...(actions.canCancelReservation ? ['cancel' as const] : []),
    ...(actions.canUnmarkBought ? ['unbought' as const] : []),
  ]

  const compact = eventItem && (actions.canEdit || actions.canDelete || available.length > 0)
  return (
    <article className="gift-card" data-gift-id={gift.id} data-gift-variant={variant}>
      <div className="wish-product-row">
        <button
          aria-label={`${gift.title}. Открыть в магазине`}
          className="gift-card-link"
          onClick={() => onOpenLink(gift)}
          type="button"
        >
          <span aria-hidden="true" className="gift-card-photo" data-photo-status={photo.status}>
            {photo.url
              ? <img alt="" decoding="async" draggable={false} src={photo.url} />
              : null}
          </span>
          <span className="gift-card-body">
            {eventItem && eventItem.priority !== 'normal' && <Priority value={eventItem.priority}/>}
            <Typography as="span" className="gift-card-title" variant="memoryBodyMedium">{gift.title}</Typography>
            {meta ? <Typography as="span" className="gift-card-meta" variant="memoryCaption">{meta}</Typography> : null}
            {coordinated ? null : showStatus && (!eventItem || eventItem.status === 'free' || status.kind !== 'free')
              ? <Typography as="span" className="gift-card-status" data-status={status.kind} variant="memoryCaption">{status.label}</Typography>
              : showStatus ? null : <Typography as="span" className="gift-card-status" data-status="bought" variant="memoryCaption">{boughtSummary(gift, viewer.currentUserId, timeZone)}</Typography>}
          </span>
        </button>
        {compact && <button className="gift-manage-button" type="button" disabled={locked}
          aria-expanded={expanded} aria-label={'Действия с подарком «' + gift.title + '»'} onClick={() => setExpanded(!expanded)}>
          <WebpIcon name="more" decorative/>
        </button>}
      </div>
      {(!compact || expanded) && (available.length > 0 || actions.canEdit || actions.canDelete) ? (
        <div className="gift-card-actions">
          {available.map((action) => (
            <button
              className={`gift-button${action === 'reserve' || action === 'bought' ? ' gift-button--primary' : ''}`}
              disabled={locked}
              key={action}
              onClick={() => onAction(gift, action)}
              type="button"
            >
              <Typography as="span" variant="memoryButton">{pendingAction === action ? 'Сохраняем…' : labels[action]}</Typography>
            </button>
          ))}
          {actions.canEdit ? (
            <button aria-label={`Изменить подарок «${gift.title}»`} className="gift-manage-button" disabled={locked} onClick={() => onEdit(gift)} type="button">
              <Typography as="span" variant="memoryButton">Изменить</Typography>
            </button>
          ) : null}
          {actions.canDelete && !coordinated ? (
            <button aria-label={`Удалить подарок «${gift.title}»`} className="gift-manage-button" disabled={locked} onClick={() => onDelete(gift)} type="button">
              <Typography as="span" variant="memoryButton">Удалить</Typography>
            </button>
          ) : null}
        </div>
      ) : null}
      {children && <div className="wish-fields" data-options={expanded}>{children}</div>}
    </article>
  )
}
