import { useEffect, useState } from 'react'
import { Typography as Text } from '@/components/typography'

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

export function PostcardActions({ data }: { data: PostcardData }) {
  const [format, setFormat] = useState<Format>('chat')
  const [result, setResult] = useState<{ source: PostcardData, format: Format, file: File }>()
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let stale = false
    exportPostcard(data, format).then((blob) => {
      if (!stale) setResult({ source: data, format, file: new File([blob], 'memoLy-' + format + '.png', { type: 'image/png' }) })
    }).catch(() => {
      if (!stale) setResult(undefined)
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
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setNotice(value === data.url ? 'Ссылка скопирована.' : 'Текст скопирован.')
    } catch {
      setNotice('Выделите текст выше и скопируйте вручную.')
    }
  }
  const share = async () => {
    if (!text) return
    if (!navigator.share) return copy(text)
    try {
      if (file && navigator.canShare?.({ files: [file], text })) await navigator.share({ files: [file], text })
      else await navigator.share({ text })
      setNotice('')
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) await copy(text)
    }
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
