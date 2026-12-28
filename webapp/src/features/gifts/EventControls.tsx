import type { GiftPriority } from '@web-app-demo/contracts'
import type { ComponentProps } from 'react'
import { Typography as Text } from '@/components/typography'
import { isSafeExternalLink } from '@/platform/external-link'
import { money, type GuestItem } from './event-api'
import { shopName } from './model'
import './events.css'

const priorities = { high: 'Очень хочется', normal: 'Будем рады', low: 'На выбор' }

export function Priority({ value }: { value: GiftPriority }) {
  return <Text as="span" variant="memoryCaption" className="wish-priority" data-priority={value}>
    {value === 'high' && <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
      <path d="M12 21C9 18 2 14 2 8a5.6 5.6 0 0 1 10-3.5A5.6 5.6 0 0 1 22 8c0 6-7 10-10 13Z"/>
    </svg>}{priorities[value]}
  </Text>
}

export function PriorityPicker({ value, onChange, disabled, inherit }: {
  value: GiftPriority | null; onChange: (value: GiftPriority) => void; disabled?: boolean; inherit?: () => void
}) {
  return <label className="gift-field"><Text variant="memoryMeta">{inherit ? 'Приоритет на праздник' : 'Приоритет'}</Text>
    <select value={value ?? ''} disabled={disabled} onChange={e => e.target.value ? onChange(e.target.value as GiftPriority) : inherit?.()}>
      {inherit && <option value="">Как в общем списке</option>}
      {Object.entries(priorities).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  </label>
}

export function Button({ children, kind, ...props }: ComponentProps<'button'> & { kind?: 'primary' | 'danger' | 'link' }) {
  return <button type="button" className={kind === 'link' ? 'gift-link-button' : 'gift-button' + (kind ? ' gift-button--' + kind : '')} {...props}>
    <Text as="span" variant="memoryButton">{children}</Text>
  </button>
}

export function Check({ children, ...props }: ComponentProps<'input'>) {
  return <label className="wish-check"><input type="checkbox" {...props}/><Text as="span" variant="memoryBody">{children}</Text></label>
}

export function Field({ children, ...props }: ComponentProps<'input'>) {
  return <label className="gift-field"><Text variant="memoryMeta">{children}</Text><input type="text" {...props}/></label>
}

export function Product({ gift, photo }: { gift: GuestItem; photo?: string | null }) {
  return <a className="wish-product" href={isSafeExternalLink(gift.url) ? gift.url : undefined} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
    {photo && <span className="gift-card-photo"><img alt="" src={'data:image/webp;base64,' + photo} /></span>}
    <span className="gift-card-body">
      <Priority value={gift.priority}/>
      <Text as="span" variant="memoryBodyMedium">{gift.title}</Text>
      <Text as="span" variant="memoryCaption">{[gift.price, shopName(gift.url)].filter(Boolean).join(' · ')}</Text>
      <Text as="span" variant="memoryButton" className="wish-shop">В магазин</Text>
    </span>
  </a>
}

export function PurchaseSummary({ gift }: { gift: GuestItem }) {
  const { plan, status } = gift
  const whole = status === 'taken' && (!plan || plan.remaining > 0)
  return <>
    {status === 'purchased' && <Text variant="memoryBodyMedium">Куплено</Text>}
    {status === 'gifted' && <Text variant="memoryBodyMedium">Подарено</Text>}
    {whole && <Text variant="memoryBodyMedium">{gift.mine ? 'Ваша бронь' : 'Уже забронировано'}</Text>}
    {plan && !whole && (status === 'free' || plan.participants > 0) && <div className="wish-progress">
      <Text variant="memoryBody">Обещано {money(plan.pledged)} из {money(plan.target)}</Text>
      <progress aria-label="Обещанные доли" max={plan.target} value={plan.pledged}/>
      <Text variant="memoryCaption">Осталось {money(plan.remaining)} · Участников {plan.participants}</Text>
      <Text variant="memoryBodyMedium">{plan.remaining ? 'Покупку организует ' : 'Сумма набрана. Покупку организует '}{plan.organizer}</Text>
      {plan.contact && <Text variant="memoryBody">{plan.contact}</Text>}
    </div>}
  </>
}
