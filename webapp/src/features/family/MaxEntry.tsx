import { useState } from 'react'
import type { IntroAction, IntroView } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import { isEventUrl, wishlistPath } from '@/platform/app-routes'
import { familyCalendarDate } from './model'
import { dateLabel, type IntroDestination } from './max-metrics'

export type EntryProps = {
  state: IntroView
  send: (action: IntroAction) => void
  exit: (destination?: IntroDestination) => void
}

export function ProfileEntry({ state, send, confirm }: EntryProps & { confirm: () => void }) {
  const { turn, phase } = state
  const [name, setName] = useState(state.name ?? '')
  const [birth, setBirth] = useState(state.birth ?? '')
  const family = state.families.find(f => f.id === state.familyId)
  const matching = family?.children.find(c => c.name.normalize().toLowerCase() === name.normalize().trim().toLowerCase() &&
    (!birth || !c.birth || birth === c.birth))
  if (phase === 'name') return <>
    <Typography as="h1" variant="memoryDialog">Давайте познакомимся 😊</Typography>
    <label><Typography as="span" variant="memoryBody">Как зовут вашего ребёнка?</Typography>
      <input maxLength={60} value={name} onChange={event => setName(event.target.value)} autoComplete="off" /></label>
    <button className="primary" disabled={!name.trim()} onClick={() => send({ action: 'name', turn, name })}>
      <Typography as="span" variant="memoryBodyMedium">Дальше</Typography>
    </button>
  </>
  if (phase === 'birth') return <>
    <Typography as="h1" variant="memoryDialog">Когда родился ребёнок?</Typography>
    <Typography as="p" variant="memoryBody">{name} · Дата рождения поможет подобрать вопросы по возрасту и вовремя напомнить о важных датах.</Typography>
    <label><Typography as="span" variant="memoryCaption">Выбрать дату рождения</Typography>
      <input type="date" min="1900-01-01" max={familyCalendarDate(family?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)} value={birth} onChange={e => setBirth(e.target.value)} /></label>
    <button className="primary" disabled={!birth} onClick={() => send({ action: 'birth', turn, birth })}><Typography as="span" variant="memoryBodyMedium">Дальше</Typography></button>
    <button onClick={() => send({ action: 'birth', turn, birth: null })}><Typography as="span" variant="memoryButton">Указать позже</Typography></button>
  </>
  return <>
    <Typography as="h1" variant="memoryDialog">Всё верно?</Typography>
    <Typography as="p" className="max-bubble" variant="memoryScreen">{name} · {birth ? dateLabel(birth) : 'без даты рождения'}</Typography>
    <Typography as="p" variant="memoryBody">{family ? 'Записи увидят участники семьи «' + family.name + '».' : 'Создадим альбом «Наша семья». Пока вы не пригласите близких, записи увидите только вы.'}</Typography>
    {matching && family ? <button className="primary" onClick={() => send({ action: 'begin', turn, familyId: family.id, childId: matching.id })}>
      <Typography as="span" variant="memoryBodyMedium">Использовать существующий профиль · {matching.name}</Typography>
    </button> : <button className="primary" onClick={confirm}><Typography as="span" variant="memoryBodyMedium">Создать профиль</Typography></button>}
    <button onClick={() => send({ action: 'edit', turn })}><Typography as="span" variant="memoryButton">Исправить</Typography></button>
  </>
}


export function FamilyChoice({ state, send, exit }: EntryProps) {
  return <>
    <Typography as="h1" variant="memoryDialog">{state.product ? 'Кому добавить подарок?' : 'Чью историю продолжим?'}</Typography>
    {state.product && <Typography as="p" className="max-bubble" variant="memoryBody">{state.product.shop} · {state.product.url}</Typography>}
    {state.families.filter(f => f.full).map(f => <section key={f.id}>
      <Typography as="h2" variant="memoryScreen">{f.name}</Typography>
      {f.children.map(child => <button key={child.id} onClick={() => state.product
        ? exit({ familyId: f.id, productHint: { childId: child.id, url: state.product.url } })
        : send({ action: 'begin', turn: state.turn, familyId: f.id, childId: child.id })}>
        <Typography as="span" variant="memoryBodyMedium">{child.name}{child.birth ? ' · ' + dateLabel(child.birth) : ''}</Typography>
      </button>)}
      {!state.product && f.owner && <button onClick={() => send({ action: 'begin', turn: state.turn, familyId: f.id })}>
        <Typography as="span" variant="memoryButton">Создать профиль ребёнка</Typography>
      </button>}
    </section>)}
    {state.product ? <a href={'/wishlist#product=' + encodeURIComponent(state.product.url)}>
      <Typography as="span" variant="memoryBodyMedium">Создать свой вишлист с этим товаром</Typography>
    </a> : !state.families.some(f => f.owner) && <button onClick={() => send({ action: 'begin', turn: state.turn })}>
      <Typography as="span" variant="memoryBodyMedium">Начать свою семейную историю</Typography>
    </button>}
  </>
}

export function EntryLink({ onProduct }: { onProduct?: EntryProps['send'] }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState(false)
  function open() {
    if (onProduct) {
      if (!value.includes('https://') || /#(?:family|event|gift)=/i.test(value)) { setError(true); return }
      onProduct({ action: 'product', message: value })
      return
    }
    try {
      const url = new URL(value.trim())
      if (url.origin === location.origin && /^#family=[a-zA-Z0-9_-]{32,128}$/.test(url.hash)) {
        history.replaceState(null, '', '/?max=1' + url.hash)
        location.reload()
        return
      }
      if (url.origin === location.origin && isEventUrl(url.href)) {
        location.assign(wishlistPath + url.hash)
        return
      }
    } catch { /* Show the same hint for malformed and unrelated links. */ }
    setError(true)
  }
  return <details>
    <summary><Typography as="span" variant="memoryButton">{onProduct ? 'Добавить подарок по ссылке' : 'Вставить ссылку на приглашение'}</Typography></summary>
    <Typography as="p" variant="memoryCaption">{onProduct ? 'Вставьте ссылку на товар.' : 'Вставьте ссылку, которую вам прислали близкие.'}</Typography>
    <textarea rows={2} maxLength={2550} aria-label={onProduct ? 'Ссылка на товар' : 'Ссылка на приглашение'} value={value} onChange={e => { setValue(e.target.value); setError(false) }} />
    {error && <Typography as="p" role="alert" variant="memoryCaption">Проверьте ссылку и вставьте её целиком.</Typography>}
    <button disabled={!value.trim()} onClick={open}><Typography as="span" variant="memoryButton">Открыть</Typography></button>
  </details>
}
