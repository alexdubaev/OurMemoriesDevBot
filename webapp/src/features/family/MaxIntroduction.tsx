import { useEffect, useRef, useState } from 'react'
import { type IntroAction, type IntroView } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import { ApiRequestError, type AuthenticatedTransport } from '@/platform/api'
import { isTestApp } from '@/platform/app-routes'
import { createFamilyBootstrap } from './api'
import { MaxDemo } from './MaxDemo'
import { MaxCapture } from './MaxCapture'
import { EntryLink, FamilyChoice, ProfileEntry } from './MaxEntry'
import { MaxPostcard } from './MaxPostcard'
import { MaxNext } from './MaxNext'
import { introRequest, recordIntro, type IntroDestination } from './max-metrics'
import './max-intro.css'

type Props = {
  initial: IntroView
  transport: AuthenticatedTransport
  onExit: (destination?: IntroDestination) => Promise<void>
}

export default function MaxIntroduction({ initial, transport, onExit }: Props) {
  const [state, setState] = useState(initial)
  const [view, setView] = useState<'dialogue' | 'resume' | 'demo' | 'choose' | 'menu' | 'invite'>(() =>
    !initial.reminderDue && initial.phase === 'welcome' || initial.phase === 'regular' || initial.phase === 'card' ? 'dialogue' : 'resume')
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [notice, setNotice] = useState('')
  const [hidden, setHidden] = useState(false)
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const { phase, turn, familyId, childId } = state
  const family = state.families.find(f => f.id === familyId)
  const child = family?.children.find(c => c.id === childId)
  const current = useRef(state)
  const reminder = useRef<HTMLDivElement>(null)
  const seenReminder = useRef<string | undefined>(undefined)
  const dismissed = useRef<string | undefined>(undefined)
  const dueAt = state.reminderAt
  const showReminder = Boolean(dueAt && !hidden && view !== 'demo')
  useEffect(() => {
    const node = reminder.current
    if (!showReminder || !node || !dueAt || seenReminder.current === dueAt) return
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5) ||
        document.hidden || !node.isConnected || seenReminder.current === dueAt) return
      observer.disconnect()
      seenReminder.current = dueAt
      void introRequest(transport, { action: 'reminderShown', turn, dueAt }).then(next => {
        setState(previous => previous.turn === turn && next.turn === turn && previous.reminderAt === dueAt
          ? { ...previous, reminders: next.reminders, remindersAvailable: next.remindersAvailable } : previous)
      }).catch(() => { seenReminder.current = undefined })
    }, { threshold: 0.5 })
    observer.observe(node)
    return () => observer.disconnect()
  }, [showReminder, dueAt, turn, transport])
  useEffect(() => { current.current = state }, [state])
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [phase, view])
  useEffect(() => {
    let closed = false
    const check = () => {
      if (view === 'demo') return
      if (document.hidden) { setHidden(true); return }
      const before = current.current
      void introRequest(transport, { action: 'open' }).then(next => {
        if (closed || document.hidden) return
        if (locked.current || current.current.turn !== before.turn) { setHidden(false); return }
        if (next.turn !== before.turn || next.phase !== before.phase || next.text !== before.text) {
          setState(next)
          setView('dialogue')
        } else {
          const pending = next.reminderAt && next.reminderAt !== dismissed.current ? next.reminderAt : undefined
          setState(previous => {
            if (previous.turn !== next.turn) return previous
            const keep = previous.reminderAt === seenReminder.current && !hidden && (next.reminders || !next.remindersAvailable)
            const at = pending ?? (keep ? previous.reminderAt : undefined)
            if (at === previous.reminderAt && next.reminders === previous.reminders && next.remindersAvailable === previous.remindersAvailable &&
              JSON.stringify(next.families) === JSON.stringify(previous.families)) return previous
            return { ...previous, families: next.families, reminders: next.reminders, remindersAvailable: next.remindersAvailable,
              reminderAt: at, reminderDue: Boolean(at) }
          })
        }
        setHidden(false)
      }).catch(() => { if (!closed) setHidden(true) })
    }
    const timer = window.setInterval(check, 30000)
    document.addEventListener('visibilitychange', check)
    return () => { closed = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', check) }
  }, [transport, view, hidden])

  function lock(value: boolean) {
    locked.current = value
    setBusy(value)
  }
  async function run(work: () => Promise<void>) {
    if (locked.current) return
    lock(true)
    setNotice('')
    try { await work() }
    catch (error) {
      const status = error instanceof ApiRequestError ? error.status : 0
      if (status === 404 || status === 403 || status === 409) {
        const updated = await introRequest(transport, { action: 'open' }).catch(() => null)
        if (updated) { setState(updated); setView('dialogue') }
        if (!updated && status !== 409) setHidden(true)
      }
      setNotice(status === 409 ? 'Шаг уже изменился. Проверьте актуальные данные.' :
        status === 422 ? 'Проверьте данные. Для подарка пришлите ссылку на один товар.' :
          status === 403 || status === 404 ? 'Доступ изменился. Проверьте выбранную семью и профиль.' :
            'Не удалось сохранить. Проверьте подключение и повторите действие.')
      if (!status || status >= 500) recordIntro(transport, { action: 'error' })
    } finally { lock(false) }
  }
  async function advance(input: IntroAction) {
    const next = await introRequest(transport, input)
    setState(next)
    if (input.action === 'skip' && next.familyId) { await onExit({ familyId: next.familyId }); return }
    if (input.action !== 'reminders' || view === 'resume') setView(input.action === 'product' ? 'choose' : 'dialogue')
    if (input.action === 'reminders') setNotice(next.reminders ? 'Напоминания включены только для этого знакомства.' : 'Больше не будем напоминать о знакомстве.')
  }
  const send = (input: IntroAction) => void run(() => advance(input))
  const exit = (destination?: IntroDestination) => void run(() => onExit(destination))
  function begin() {
    if (state.families.length) { setState({ ...state, product: undefined }); setView('choose') }
    else send({ action: 'begin', turn })
  }
  const confirm = () => void run(async () => {
    const id = familyId ?? (await createFamilyBootstrap(transport, deviceZone, turn)).family.id
    await advance({ action: 'confirm', turn, familyId: id })
  })
  const common = { state, exit, send }
  const menu = view === 'menu' || (view === 'dialogue' && (phase === 'welcome' || phase === 'regular'))
  if (view === 'demo') return <MaxDemo start={begin} close={() => setView('menu')} />
  return <>
  {hidden && <main className="max-dialogue">
    <Typography as="p" variant="memoryBody">Нужно проверить доступ к переписке.</Typography>
    <button onClick={() => location.reload()}><Typography as="span" variant="memoryButton">Обновить</Typography></button>
  </main>}
  <main className="max-dialogue" hidden={hidden}>
    <header>
      <Typography as="span" variant="memoryToolbar">memoLy · MAX</Typography>
      <button disabled={busy} onClick={() => exit()}><Typography as="span" variant="memoryButton">Мои семьи</Typography></button>
    </header>
    <Typography as="p" variant="memoryCaption">{isTestApp ? 'Пробный чат на TEST. Сообщения в MAX не отправляются.' : 'Общаемся здесь, в memoLy. Сообщения в MAX не отправляются.'}</Typography>
    <fieldset disabled={busy} aria-busy={busy}>
      {showReminder && <div ref={reminder} className="max-prompt" role="region" aria-label="Напоминание о знакомстве">
        <Typography as="p" variant="memoryBody" role="status">{phase === 'review' ? 'Осталось проверить запись и сохранить её в семейную историю.' :
          child ? child.name + ' · История уже создана. Какой момент вы хотите сохранить первым?' :
            phase === 'confirm' ? 'Проверьте имя и дату перед созданием истории.' :
              phase === 'birth' ? 'Можно указать день рождения или сделать это позже.' :
                'Начать семейную историю можно с одного снимка. Хотите выбрать любимую фотографию?'}</Typography>
        <button className="primary" onClick={() => {
          dismissed.current = dueAt
          setState({ ...state, reminderDue: false, reminderAt: undefined })
          if (phase === 'welcome') begin()
          else setView('dialogue')
        }}><Typography as="span" variant="memoryButton">Продолжить</Typography></button>
        <button onClick={() => send({ action: 'reminders', turn, timezone: deviceZone, enabled: false })}>
          <Typography as="span" variant="memoryButton">Не напоминать</Typography>
        </button>
      </div>}
      {view === 'resume' && showReminder ? null : view === 'resume' ? <>
        <Typography as="h1" variant="memoryDialog">{child ? child.name + ' · История уже создана' : 'Продолжим семейную историю?'}</Typography>
        <Typography as="p" variant="memoryBody">{child ? 'Какой момент вы хотите сохранить первым?' : 'Начать семейную историю можно с одного снимка. Хотите выбрать любимую фотографию?'}</Typography>
        <button className="primary" onClick={() => setView('dialogue')}><Typography as="span" variant="memoryBodyMedium">Продолжить</Typography></button>
        <button onClick={() => setView('menu')}><Typography as="span" variant="memoryButton">Выбрать другое действие</Typography></button>
      </> : view === 'choose' ? <FamilyChoice {...common} /> : view === 'invite' ? <>
        <Typography as="h1" variant="memoryDialog">Меня пригласили близкие</Typography>
        <Typography as="p" variant="memoryBody">Нажмите на ссылку в сообщении от близких. Перед вступлением вы увидите название семьи и свои права. Если ссылка больше не работает, попросите прислать новую.</Typography>
      </> : menu ? <>
        {phase === 'welcome' ? <>
          <img className="max-hero" width="1100" height="733" src="/assets/max-demo/reading.webp" alt="Мама и дочка вместе читают книгу" onError={e => { e.currentTarget.hidden = true }} />
          <Typography as="h1" variant="memoryDialog" balance>Дети растут быстрее, чем нам кажется ❤️</Typography>
          <Typography as="p" variant="memoryBody">Сегодня вы помните, как малыш впервые улыбнулся и как смешно называл любимую игрушку. А через десять лет?</Typography>
          <Typography as="p" variant="memoryBody">В memoLy можно сохранить фотографии, голос ребёнка и маленькие семейные истории. Начнём с одного воспоминания?</Typography>
        </> : <>
          <Typography as="h1" variant="memoryDialog">Что хотите сделать?</Typography>
          {phase !== 'regular' && !showReminder && <button className="primary" onClick={() => setView('dialogue')}><Typography as="span" variant="memoryBodyMedium">Продолжить</Typography></button>}
          {state.families.map(item => <button key={item.id} onClick={() => exit({ familyId: item.id })}><Typography as="span" variant="memoryBodyMedium">Открыть ленту · {item.name}</Typography></button>)}
        </>}
        <button className="primary" onClick={begin}><Typography as="span" variant="memoryBodyMedium">{phase === 'regular' ? 'Добавить воспоминание' : 'Создать историю ребёнка'}</Typography></button>
        <button onClick={() => { recordIntro(transport, { action: 'demo' }); setView('demo') }}><Typography as="span" variant="memoryBodyMedium">Посмотреть, как это работает</Typography></button>
        <a href="/wishlist"><Typography as="span" variant="memoryBodyMedium">Создать вишлист</Typography></a>
        <button onClick={() => setView('invite')}><Typography as="span" variant="memoryBodyMedium">Меня пригласили близкие</Typography></button>
        {phase === 'welcome' && <details>
          <summary><Typography as="span" variant="memoryButton">Приветственная открытка</Typography></summary>
          <MaxPostcard series="welcome" title="Дети растут быстрее, чем нам кажется" message="Начнём с одного воспоминания?" />
        </details>}
      </> : phase === 'name' || phase === 'birth' || phase === 'confirm' ?
        <ProfileEntry key={turn} {...common} confirm={confirm} /> :
        family && child ? <>
          <MaxCapture state={state} transport={transport} key={turn} send={send} lock={lock} />
          {phase === 'card' && <MaxNext {...common} transport={transport} family={family} child={child} />}
        </> : null}
      {view !== 'resume' && !menu && <button onClick={() => setView('menu')}><Typography as="span" variant="memoryButton">Выбрать другое действие</Typography></button>}
      <EntryLink send={send} />
      {!showReminder && state.remindersAvailable && phase !== 'regular' && phase !== 'card' && <button className="max-reminder" onClick={() => send({
        action: 'reminders', turn, timezone: deviceZone, enabled: !state.reminders && !state.reminderDue,
      })}><Typography as="span" variant="memoryButton">{state.reminders || state.reminderDue ? 'Не напоминать' : 'Напомнить о знакомстве · не больше двух раз'}</Typography></button>}
    </fieldset>
    {busy && <Typography as="p" role="status" variant="memoryCaption">Сохраняем…</Typography>}
    {notice && <Typography as="p" role="status" variant="memoryBody">{notice}</Typography>}
  </main></>
}
