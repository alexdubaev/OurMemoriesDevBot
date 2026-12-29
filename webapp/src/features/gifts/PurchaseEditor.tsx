import type { GiftEventAction } from '@web-app-demo/contracts'
import { useState } from 'react'
import { Typography as Text } from '@/components/typography'
import { Button, Check, Field, PriorityPicker, PurchaseSummary } from './EventControls'
import { money, parseRubles, rubles, type GiftItem } from './event-api'

type Change = Extract<GiftEventAction, { giftId: string }>
type WithoutKey<T> = T extends Change ? Omit<T, 'requestId' | 'expectedVersion' | 'giftId'> : never
type Command = WithoutKey<Change>

export function PurchaseEditor({ gift, canEdit, busy, issue, change }: {
  gift: GiftItem; canEdit: boolean; busy: boolean; issue: string; change: (command: Command) => void
}) {
  const { status, plan, pledges } = gift
  const [editing, setEditing] = useState(false)
  const [confirmation, setConfirmation] = useState<Command>()
  const [priority, setPriority] = useState(gift.basePriority)
  const [together, setTogether] = useState(!!plan || !!gift.familyGift)
  const [target, setTarget] = useState(plan ? rubles(plan.target) : '')
  const [organizer, setOrganizer] = useState(plan?.organizer ?? gift.familyGift?.createdBy.name ?? 'Создатель списка')
  const [contact, setContact] = useState(plan?.contact ?? '')
  const [consent, setConsent] = useState(!!plan?.contact)
  const amount = parseRubles(target)
  const locked = !!plan?.participants
  const finished = status === 'gifted' || status === 'purchased'
  return <>
    {(!gift.familyGift || plan || pledges.length > 0 || status === 'purchased') && <PurchaseSummary gift={gift}/>}
    {pledges.length > 0 && <div className="wish-fields">
      <Text variant="memoryBodyMedium">Договорённости</Text>
      {pledges.map(pledge => <div className="gift-card-actions" key={pledge.id}>
        <Text variant="memoryBody">{pledge.name} · {pledge.amount ? money(pledge.amount) : 'Весь подарок'}</Text>
        {canEdit && !finished && <Button kind="link" disabled={busy}
          onClick={() => setConfirmation({ action: 'release', pledgeId: pledge.id, confirmed: true })}>
          {pledge.amount ? 'Снять долю' : 'Снять бронь'}
        </Button>}
      </div>)}
    </div>}
    {canEdit && !finished && (editing ? <div className="wish-fields">
      {!gift.familyGift && <PriorityPicker value={priority} onChange={setPriority} disabled={busy}/>}
      <Check checked={together} disabled={busy || locked} onChange={e => setTogether(e.target.checked)}>Можно подарить вместе</Check>
      {together && <>
        <Field disabled={busy || locked} inputMode="decimal" maxLength={13} value={target} onChange={e => setTarget(e.target.value)}>Стоимость подарка, ₽</Field>
        {!amount && <Text variant="memoryCaption">Укажите положительную сумму с точностью до копейки.</Text>}
        {locked && <Text variant="memoryCaption">Цель закреплена. Чтобы изменить её, сначала согласуйте с участниками отмену каждой доли.</Text>}
        <Field maxLength={80} value={organizer} onChange={e => setOrganizer(e.target.value)}>Кто организует покупку</Field>
        <Field maxLength={180} value={contact} onChange={e => { setContact(e.target.value); setConsent(false) }}>Контакт, по желанию</Field>
        <Text variant="memoryBody">Гости увидят цель {amount ? money(amount) : '…'}. Покупку организует {organizer.trim() || '…'}.</Text>
        {contact.trim() && <Check checked={consent} onChange={event => setConsent(event.target.checked)}>
          Разрешаю показать гостям контакт «{contact.trim()}»
        </Check>}
        <Text variant="memoryCaption">Вы договариваетесь о сумме. Оплату и покупку участники организуют сами</Text>
      </>}
      <Button kind="primary" disabled={busy || (together && (!amount || !organizer.trim() || (!!contact.trim() && !consent)))}
        onClick={() => change({ action: 'configure', priority, contactConsent: together && consent,
          plan: together && amount ? { target: amount, organizer: organizer.trim(), contact: contact.trim() || null } : null })}>
        {together ? 'Подтвердить цель' : 'Сохранить настройки'}
      </Button>
      <Button disabled={busy} onClick={() => setEditing(false)}>Отмена</Button>
    </div> : <Button data-purchase-options kind="link" disabled={busy} onClick={() => setEditing(true)}>{plan ? 'Изменить условия' : 'Подарить вместе'}</Button>)}
    {canEdit && !confirmation && ((status === 'taken' && pledges.length > 0) || status === 'purchased') && <Button kind="primary" disabled={busy}
      onClick={() => setConfirmation({ action: status === 'purchased' ? 'gift' : 'purchase' })}>{status === 'purchased' ? 'Подарено' : 'Куплено'}</Button>}
    {confirmation && <div className="wish-fields">
      <Text variant="memoryBody">{confirmation.action === 'release'
        ? 'Снять договорённость с участником «' + pledges.find(item => item.id === confirmation.pledgeId)?.name + '»? Сначала предупредите его об отмене.'
        : confirmation.action === 'purchase' ? 'Покупка состоялась? После подтверждения изменить доли будет нельзя.'
        : 'Перенести подарок в историю? Он исчезнет из гостевых списков.'}</Text>
      <div className="gift-card-actions">
        <Button kind={confirmation.action === 'release' ? 'danger' : 'primary'} disabled={busy} onClick={() => change(confirmation)}>Подтвердить</Button>
        <Button disabled={busy} onClick={() => setConfirmation(undefined)}>Отмена</Button>
      </div>
    </div>}
    {issue && <Text variant="memoryBody" role="alert">{issue}</Text>}
  </>
}
