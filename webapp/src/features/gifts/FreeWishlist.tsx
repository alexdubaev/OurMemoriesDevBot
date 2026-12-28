import { useEffect, useState } from 'react'
import { giftMetadataResponseSchema, giftUrlSchema, type FreeList, type GiftPriority, type FreeWishlistAction } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import { ThemeProvider } from '@/features/theme'
import { WebpIcon } from '@/components/WebpIcon'
import { isSafeExternalLink } from '@/platform/external-link'
import { familyPath, isTestApp, wishlistPath } from '@/platform/app-routes'
import { freeList } from './free-list-api'
import { shopName } from './model'
import { trackWishlist } from '@/features/family'
import { EventBoard } from './EventBoard'
import { manage, type GiftItem } from './event-api'
import { Button, Priority, PriorityPicker } from './EventControls'
import { Invitation } from './Invitation'
import './gifts.css'

const fragment = location.hash.slice(1)
const shared = fragment.startsWith('product=') ? '' : fragment
const requested = giftUrlSchema.safeParse(new URLSearchParams(fragment).get('product'))
const primary = 'gift-button gift-button--primary'

async function reducePhoto(file: File) {
  if (file.size > 12_000_000 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw Error()
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 420 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.78).split(',')[1]!
  } finally { bitmap.close() }
}

export function FreeWishlist() {
  useEffect(() => {
    const reload = () => location.reload()
    window.addEventListener('hashchange', reload)
    return () => window.removeEventListener('hashchange', reload)
  }, [])
  return <ThemeProvider>{fragment.startsWith('event=') ? <Invitation token={fragment.slice(6)}/> : <Wishlist />}</ThemeProvider>
}

function Wishlist() {
  const [list, setList] = useState<FreeList | null>()
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState(requested.success)
  const [priority, setPriority] = useState<GiftPriority>('normal')
  const [revision, setRevision] = useState(0)
  const [added, setAdded] = useState<string>()
  const [title, setTitle] = useState('')
  const [price, setPrice] = useState('')
  const [url, setUrl] = useState(requested.data ?? '')
  const [photo, setPhoto] = useState<string | null>(null)
  const [confirm, setConfirm] = useState('')
  const [booking, setBooking] = useState<Pick<GiftItem, 'id' | 'title' | 'version'>>()
  const [closeIssue, setCloseIssue] = useState('')
  const [name, setName] = useState('Мой вишлист')
  const link = list?.link ? location.origin + wishlistPath + '#' + list.link : ''
  const owner = !shared && Boolean(link)
  const open = () => ({ action: 'open' as const, limit: 30, ...(shared ? { link: shared } : {}) })

  async function prepareClose() {
    if (!list?.link || busy) return
    setBusy(true)
    setConfirm('close')
    setCloseIssue('')
    setBooking(undefined)
    try {
      let cursor: string | undefined
      let outstanding = false
      do {
        const page = await manage(undefined, { action: 'open', limit: 30, cursor })
        const legacy = page.gifts.find(gift => gift.status === 'taken' && !gift.pledges.length)
        if (legacy) {
          setBooking({ id: legacy.id, title: legacy.title, version: legacy.version })
          return
        }
        if (page.gifts.some(gift => gift.status !== 'free')) outstanding = true
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      if (outstanding) setCloseIssue('В списке есть договорённости по подаркам. Проверьте их в разделе «Все желания».')
    } catch { setCloseIssue('Не удалось проверить брони. Попробуйте ещё раз.') }
    finally { setBusy(false) }
  }

  async function send(action: FreeWishlistAction) {
    setBusy(true)
    setNotice('')
    try {
      const updated = await freeList(action)
      if (action.action === 'open' && action.cursor && updated && list && updated.version === list.version) {
        setList({ ...updated, items: [...list.items, ...updated.items] })
      } else if (action.action === 'open' && action.cursor) {
        setList(await freeList(open()))
        setNotice('Список изменился. Открыта первая страница.')
      } else setList(updated)
      if (action.action === 'create') trackWishlist('create', 'free')
      if (action.action === 'reserve') trackWishlist('reserve')
      if (action.action === 'add') {
        setAdded(updated?.items.find(i => i.url === action.item.url)?.id)
        setPriority('normal')
      }
      setRevision(value => value + 1)
      setConfirm('')
      setBooking(undefined)
      setCloseIssue('')
      if (action.action === 'add' || action.action === 'close') {
        setDraft(false)
        setTitle('')
        setPrice('')
        setUrl('')
        setPhoto(null)
      }
    } catch (error) {
      if (owner && (action.action === 'close' || action.action === 'cancel')) {
        setBooking(undefined)
        setCloseIssue('Не удалось подтвердить действие. Обновите список и проверьте брони.')
      } else setNotice(error instanceof Error ? error.message : 'Не удалось сохранить. Обновите список.')
    } finally { setBusy(false) }
  }
  useEffect(() => {
    let live = true
    void freeList(open())
      .then(data => { if (live) setList(data) })
      .catch(() => { if (live) setNotice('Список недоступен. Проверьте ссылку и обновите страницу.') })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [])
  async function lookup() {
    setBusy(true)
    setNotice('')
    try {
      const response = await fetch('/api/v1/free-wishlist/metadata', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) })
      const data = giftMetadataResponseSchema.parse(await response.json())
      if (data.title) setTitle(data.title)
      if (data.price) setPrice(data.price)
      if (data.photo) setPhoto(data.photo.dataBase64)
      if (!data.title || !data.photo) setNotice('Магазин передал не все данные. Их можно добавить вручную.')
    } catch { setNotice('Магазин не ответил. Заполните карточку вручную.') }
    finally { setBusy(false) }
  }
  async function choose(file: File) {
    setBusy(true)
    try { setPhoto(await reducePhoto(file)); setNotice('') }
    catch { setNotice('Выберите JPEG, PNG или WebP до 12 МБ.') }
    finally { setBusy(false) }
  }

  return <main className="gifts-page wish-standalone">
    <header className="gifts-header">
      <Typography as="h1" variant="memoryScreen" className="gifts-title">{list?.title ?? (shared ? 'Вишлист' : 'Что подарить?')}</Typography>
      <Typography as="p" variant="memoryCaption" tone="muted">{list
        ? (owner ? 'Управлять списком можно в этом браузере.' : 'Выберите подарок. Бронь сохранится в этом браузере.')
        : shared ? 'Гостевой доступ' : 'Соберите подарки из разных магазинов и отправьте близким одну ссылку.'}</Typography>
    </header>
    {notice && <Typography as="p" role="status" variant="memoryBody" className="gifts-notice">{notice}</Typography>}
    {list === undefined && (busy ? <Typography as="p" variant="memoryBody">Открываем список…</Typography>
      : <button className="gift-button" onClick={() => void send(open())}><Typography as="span" variant="memoryButton">Обновить</Typography></button>)}
    {list === null && !shared && <form className="gift-form" onSubmit={e => { e.preventDefault(); void send({ action: 'create', title: name }) }}>
      <label className="gift-field"><Typography as="span" variant="memoryMeta">Название списка</Typography>
        <input type="text" maxLength={64} value={name} onChange={e => setName(e.target.value)} placeholder="Например, первый день рождения" /></label>
      <button className={primary} disabled={busy || !name.trim()}><Typography as="span" variant="memoryButton">Создать без регистрации</Typography></button>
      <Typography as="p" variant="memoryCaption" tone="muted">Список бессрочный. Управлять им можно в этом браузере. Не указывайте адрес и другие личные данные. {isTestApp ? 'Ссылку сможет открыть каждый, у кого есть пароль TEST.' : 'Список увидит каждый, у кого есть ссылка.'}</Typography>
    </form>}
    {list && <>
      {owner && draft && <form className="gift-form wish-editor" onSubmit={e => {
        e.preventDefault()
        void send({ action: 'add', version: list.version, item: { title: title.trim() || shopName(url), price: price.trim() || null, url, photo, priority } })
      }}>
        <label className="gift-field"><Typography as="span" variant="memoryMeta">Ссылка на товар</Typography>
          <input type="text" inputMode="url" required maxLength={2048} disabled={busy} value={url} placeholder="https://…" onChange={e => {
            setUrl(e.target.value.trim()); setPhoto(null); setPrice(''); setTitle('')
          }} onPaste={e => {
            const text = e.clipboardData.getData('text')
            const match = text.match(/https?:\/\/[^\s]+/u)?.[0]
            if (match && giftUrlSchema.safeParse(match).success) {
              e.preventDefault(); setUrl(match); setTitle(text.replace(match, '').trim().slice(0, 120)); setPhoto(null); setPrice('')
            }
          }}/></label>
        <button type="button" className="gift-button" disabled={busy || !giftUrlSchema.safeParse(url).success} onClick={() => void lookup()}><Typography as="span" variant="memoryButton">Заполнить по ссылке</Typography></button>
        <label className="gift-field"><Typography as="span" variant="memoryMeta">Название подарка</Typography>
          <input type="text" maxLength={120} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} placeholder={shopName(url) || 'Например, беговел'} /></label>
        <label className="gift-field"><Typography as="span" variant="memoryMeta">Цена, по желанию</Typography>
          <input type="text" maxLength={30} value={price} disabled={busy} onChange={e => setPrice(e.target.value)} placeholder="2 500 ₽" /></label>
        <PriorityPicker value={priority} onChange={setPriority} disabled={busy}/>
        <div className="gift-photo-picker">
          {photo && <span className="gift-card-photo"><img alt="Фото товара" src={'data:image/webp;base64,' + photo} /></span>}
          <label className="gift-button"><Typography as="span" variant="memoryButton">{photo ? 'Заменить фото' : 'Выбрать фото'}</Typography>
            <input type="file" className="gift-photo-input" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e => { const f = e.target.files?.[0]; if (f) void choose(f) }} /></label>
        </div>
        <div className="gift-card-actions">
          <button className={primary} disabled={busy || !giftUrlSchema.safeParse(url).success}><Typography as="span" variant="memoryButton">Сохранить</Typography></button>
          <button className="gift-button" type="button" disabled={busy} onClick={() => setDraft(false)}><Typography as="span" variant="memoryButton">Отмена</Typography></button>
        </div>
      </form>}
      {owner && <EventBoard creating={draft} canEdit added={added} revision={revision}
        onCreate={() => { setDraft(true); window.scrollTo(0, 0) }}
        onDenied={() => { setList(undefined); setNotice('Доступ к управлению закрыт. Откройте список в браузере, где вы его создали.') }}
        onVersion={version => setList(prev => prev ? { ...prev, version } : prev)}
        renderRemove={gift => confirm === gift.id ? <div className="gift-card-actions">
          <Button kind="danger" disabled={busy} onClick={() => void send({ action: 'remove', id: gift.id, version: gift.version })}>Удалить подарок</Button>
          <Button onClick={() => setConfirm('')}>Оставить</Button></div>
          : <Button kind="link" disabled={busy} onClick={() => setConfirm(gift.id)}>Удалить</Button>}>
      {!draft && <Button kind="primary" disabled={busy} onClick={() => setDraft(true)}>Добавить подарок</Button>}
      {list.items.length > 0 && !draft && <details>
        <summary><Typography variant="memoryButton">Ссылка на весь список</Typography></summary>
        <div className="gift-form">
        <label className="gift-field"><Typography as="span" variant="memoryMeta">Общая ссылка для близких</Typography>
          <input type="text" readOnly value={link} onFocus={e => e.currentTarget.select()} /></label>
        <button className="gift-button" onClick={() => void navigator.clipboard.writeText(link).then(() => setNotice('Ссылка скопирована.')).catch(() => setNotice('Скопируйте ссылку из поля выше.'))}><Typography as="span" variant="memoryButton">Скопировать ссылку</Typography></button>
      </div></details>}
      </EventBoard>}
      {!owner && <>
      <div className="gift-card-actions">
        <Typography as="span" variant="memoryBodyMedium">Свободно {list.items.filter(i => i.status === 'free').length} из {list.items.length}</Typography>
        <button className="gift-link-button" disabled={busy} onClick={() => void send(open())}><Typography as="span" variant="memoryButton">Обновить</Typography></button>
      </div>
      {!list.items.length && <Typography as="p" variant="memoryBody">{owner ? 'Добавьте первый подарок, чтобы поделиться списком.' : 'В этом списке пока нет подарков.'}</Typography>}
      <ul className="gifts-list">{list.items.map(item => <li key={item.id} className="gift-card">
        <a className="wish-product" href={isSafeExternalLink(item.url) ? item.url : undefined} target="_blank" rel="noopener noreferrer">
          <span className="gift-card-photo">{item.photo ? <img alt="" src={'data:image/webp;base64,' + item.photo} /> : <WebpIcon name="gift" size={40} decorative />}</span>
          <span className="gift-card-body"><Priority value={item.priority ?? 'normal'}/><Typography as="span" variant="memoryBodyMedium" className="gift-card-title">{item.title}</Typography>
            <Typography as="span" variant="memoryCaption" className="gift-card-meta">{[item.price, shopName(item.url)].filter(Boolean).join(' · ')}</Typography>
            <Typography as="span" variant="memoryButton">В магазин</Typography></span>
        </a>
        {item.status !== 'free' && <Typography as="p" variant="memoryBody">{item.status === 'mine' ? 'Ваша бронь' : 'Уже забронировано'}</Typography>}
        {!owner && item.status !== 'taken' && <button className={item.status === 'mine' ? 'gift-button' : primary} disabled={busy}
          onClick={() => void send({ action: item.status === 'mine' ? 'cancel' : 'reserve', id: item.id, version: list.version, link: shared })}>
          <Typography as="span" variant="memoryButton">{item.status === 'mine' ? 'Снять бронь' : 'Забронировать'}</Typography></button>}
      </li>)}</ul>
      {list.nextCursor && <Button disabled={busy} onClick={() => void send({ ...open(), cursor: list.nextCursor ?? undefined })}>Показать ещё</Button>}
      </>}
      {owner && <>
        <a className="wish-enter" href={familyPath}><Typography as="span" variant="memoryButton">Сохранить в memoLy</Typography></a>
        <Typography as="p" variant="memoryCaption">После входа откройте «Вишлист», выберите ребёнка и нажмите «Из бесплатного списка». Брони и обещанные доли останутся здесь.</Typography>
        {confirm === 'close' ? <div className="wish-fields">
          <Typography as="p" variant="memoryBody" role="status">{busy ? 'Проверяем список…' : closeIssue || (booking
            ? `Гость забронировал «${booking.title}». Договоритесь с ним об отмене. Снятие брони оставит список открытым.`
            : 'У гостей больше не будет доступа. Удалённый список нельзя восстановить.')}</Typography>
          <div className="gift-card-actions">
            {!busy && !closeIssue && (booking
              ? <Button kind="danger" onClick={() => void send({ action: 'cancel', id: booking.id, version: booking.version, link: list.link! })}>Снять бронь</Button>
              : <Button kind="danger" onClick={() => void send({ action: 'close', version: list.version })}>Удалить список</Button>)}
            <Button disabled={busy} onClick={() => setConfirm('')}>Оставить</Button>
          </div>
        </div> : <Button kind="link" disabled={busy} onClick={() => void prepareClose()}>Закрыть список</Button>}
      </>}
    </>}
    {!owner && shared && <a className="wish-enter" href={wishlistPath}><Typography as="span" variant="memoryButton">Создать свой вишлист</Typography></a>}
  </main>
}
