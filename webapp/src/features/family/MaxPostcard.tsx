import { useState } from 'react'
import { Typography } from '@/components/typography'
import { Postcard, templates } from '@/features/postcards'

type Props = {
  series: 'welcome' | 'question' | 'year'
  title: string
  message?: string
  month?: number
}

export function MaxPostcard({ series, title, message, month }: Props) {
  const designs = templates.filter(template => template.series === series)
  const [templateId, setTemplateId] = useState(designs[0]!.id)
  const [birthday, setBirthday] = useState(false)
  const isBirthday = month === 12 && birthday
  return <>
    <Postcard data={{
      templateId, title, month: isBirthday ? 13 : month,
      message: isBirthday ? 'С первым днём рождения!' : message,
    }} />
    {month === 12 && <label>
      <Typography as="span" variant="memoryCaption">Повод для открытки</Typography>
      <select value={isBirthday ? 13 : 12} onChange={event => setBirthday(event.target.value === '13')}>
        <option value="12">12 месяцев</option>
        <option value="13">Первый день рождения</option>
      </select>
    </label>}
    <label>
      <Typography as="span" variant="memoryCaption">Оформление открытки</Typography>
      <select value={templateId} onChange={event => setTemplateId(event.target.value)}>
        {designs.map(design => <option value={design.id} key={design.id}>{design.name}</option>)}
      </select>
    </label>
  </>
}
