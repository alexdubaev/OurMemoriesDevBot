import { useEffect, useState, type ReactNode } from 'react'
import { Typography as Text } from '@/components/typography'
import { Button } from '@/components/ui/button'

import { postcardText } from './caption'
import type { PostcardData } from './catalog'
import { Postcard } from './Postcard'
import { exportQr } from './qr'
import { exportPostcard, type Format } from './render'

function save(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(href), 30_000)
}

export function PostcardActions({ data, invitation, children }: {
  data: PostcardData
  invitation?: 'ready' | 'options'
  children?: ReactNode
}) {
  const [format, setFormat] = useState<Format>('chat')
  const [result, setResult] = useState<{ source: PostcardData, format: Format, file: File }>()
  const [manual, setManual] = useState('')
  const [failed, setFailed] = useState<PostcardData>()
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let stale = false
    exportPostcard(data, format).then((blob) => {
      if (!stale) setResult({ source: data, format, file: new File([blob], 'memoLy-' + format + '.png', { type: 'image/png' }) })
    }).catch(() => {
      if (!stale) { setFailed(data); setResult(undefined) }
    })
    return () => { stale = true }
  }, [data, format])

  const file = result && result.source === data && result.format === format ? result.file : undefined
  let text = ''
  try {
    text = postcardText(data)
  } catch {
    // Invalid invitation URLs must never reach the clipboard, system share or a QR code.
    text = ''
  }
  if (invitation && text && data.title !== 'Приглашаем на праздник') text = 'Приглашаем на праздник!\n' + text
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setManual('')
      setNotice(value === data.url ? 'Ссылка скопирована.' : invitation ? 'Приглашение скопировано. Вставьте его в сообщение близким.' : 'Текст скопирован.')
    } catch {
      if (invitation) setManual(value)
      setNotice('Выделите текст выше и скопируйте вручную.')
    }
  }
  const share = async () => {
    if (!text) return
    if (!navigator.share) return copy(text)
    try {
      if (file && navigator.canShare?.({ files: [file], text })) await navigator.share({ files: [file], text })
      else await navigator.share({ text })
      setManual('')
      setNotice('')
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) await copy(text)
    }
  }
  if (invitation) {
    const download = async (type: Format | 'png' | 'svg') => {
      try {
        if (type === 'png' || type === 'svg') save(await exportQr(data.url!, type), 'memoLy-qr.' + type)
        else save(type === 'chat' && file ? file : await exportPostcard(data, type), 'memoLy-' + type + '.png')
      } catch {
        setNotice('Не удалось сохранить. Попробуйте ещё раз.')
      }
    }
    return <section className="pc-actions wish-ready" aria-label="Готовое приглашение">
      {invitation === 'ready' && <Postcard data={data}/>}
      {invitation === 'ready' && text && <div className="pc-send">
        <Button className="pc-primary" variant="primary" type="button" disabled={!file && data !== failed} onClick={share}>
          <Text as="span" variant="memoryButton">{file ? 'Отправить приглашение' : data === failed ? 'Отправить текст приглашения' : 'Готовим открытку…'}</Text>
        </Button>
        {children}
      </div>}
      {manual && <textarea readOnly aria-label="Скопируйте приглашение" onFocus={e => e.currentTarget.select()} value={manual}/>}
      {notice && <Text role="status" variant="bodySm">{notice}</Text>}
      {invitation === 'options' && <section className="wish-fields">
        {text && data.url && <>
          <button type="button" onClick={() => copy(data.url!)}><Text variant="memoryButton">Скопировать ссылку</Text></button>
          <button type="button" onClick={() => void download('chat')}><Text variant="memoryButton">Сохранить открытку</Text></button>
          <label><Text variant="memoryMeta">Ещё варианты</Text>
            <select value="" onChange={e => void download(e.target.value as Format | 'png' | 'svg')}>
              <option value="" disabled>Сохранить для печати или истории</option>
              <option value="story">Для истории</option>
              <option value="a5">Для печати на листе А5</option>
              <option value="png">Код приглашения для фото</option>
              <option value="svg">Код приглашения для типографии</option>
            </select>
          </label>
        </>}
      </section>}
    </section>
  }
  return <section className="pc-actions" aria-label="Готовая открытка">
    <label>
      <Text variant="label">Формат открытки</Text>
      <select value={format} onChange={(e) => {
        setNotice('')
        setFormat(e.target.value as Format)
      }}>
        <option value="chat">Для чата · 1080 × 1350</option>
        <option value="story">Вертикальный · 1080 × 1920</option>
        <option value="a5">Для печати A5 · 1748 × 2480</option>
      </select>
    </label>
    <Postcard data={data} format={format} />
    {text && <>
      <Text variant="bodySmMedium">{file && data.photo ? 'В открытке будут фотография и этот текст' : 'Текст для отправки'}</Text>
      <Text variant="bodySm" className="pc-copy">{text}</Text>
      {data.url && <Text variant="bodySm">Общую ссылку можно переслать. Уже сохранённые картинки останутся у получателей.</Text>}
      <div className="pc-row">
        <button type="button" className="pc-primary" onClick={share}><Text variant="label">{file ? 'Поделиться' : 'Поделиться текстом'}</Text></button>
        {data.url && <button type="button" onClick={() => copy(data.url!)}><Text variant="label">Скопировать ссылку</Text></button>}
        {file && <button type="button" onClick={() => save(file, file.name)}><Text variant="label">Сохранить открытку</Text></button>}
        {data.url && (['png', 'svg'] as const).map((kind) =>
          <button type="button" key={kind} onClick={async () => {
            try { save(await exportQr(data.url!, kind), 'memoLy-qr.' + kind) }
            catch { setNotice('Не удалось создать QR-код. Проверьте ссылку и повторите попытку.') }
          }}><Text variant="label">Скачать QR-код · {kind.toUpperCase()}</Text></button>)}
      </div>
      {notice && <Text role="status" variant="bodySm">{notice}</Text>}
    </>}
  </section>
}
