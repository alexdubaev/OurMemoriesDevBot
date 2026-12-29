import { useContext, useId } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon } from '@hugeicons/core-free-icons'
import { cinemaAccentSchema, type CinemaAccent } from '@web-app-demo/contracts'
import { Button } from '@/components/ui/button'
import { Typography } from '@/components/typography'
import { AccentContext } from './account-accent'

const labels: Record<CinemaAccent, string> = {
  orange: 'Оранжевый',
  pink: 'Розовый',
  green: 'Зелёный',
  blue: 'Синий',
  cyan: 'Голубой',
}

export function CinemaAccentPicker() {
  const { accent, select, status, retry } = useContext(AccentContext)
  const name = useId()
  return <fieldset className="min-w-0">
    <legend className="w-full">
      <span className="flex flex-wrap justify-between gap-x-3">
        <Typography variant="memoryToolbar">Цвет акцента</Typography>
        <Typography variant="label" tone="muted">{labels[accent]}</Typography>
      </span>
    </legend>
    <div className="mt-2 flex flex-wrap justify-between">
      {cinemaAccentSchema.options.map((color) => (
        <label className="relative grid size-11 cursor-pointer place-items-center" key={color}>
          <input aria-label={labels[color]} checked={color === accent} className="peer absolute inset-0 size-full cursor-pointer opacity-0"
            disabled={status === 'loading' || status === 'read-error'} name={name} onChange={() => select(color)} type="radio" value={color} />
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-full text-[var(--cinema-on-primary)] outline-offset-2 peer-checked:outline-2 peer-checked:outline-[var(--cinema-text)] peer-focus-visible:outline-4 peer-focus-visible:outline-[var(--cinema-focus)] peer-disabled:opacity-60"
            style={{ backgroundColor: `var(--cinema-${color})` }}>
            {color === accent && <HugeiconsIcon icon={Tick02Icon} size={20} strokeWidth={3} />}
          </span>
        </label>
      ))}
    </div>
    {status === 'saving' && <Typography variant="srOnly" role="status">Сохраняем цвет</Typography>}
    {status === 'loading' && <Typography variant="memoryCaption" role="status">Загружаем цвет…</Typography>}
    {(status === 'read-error' || status === 'save-error') && <div>
      <Typography tone="destructive" variant="memoryCaption" role="alert">
        {status === 'read-error' ? 'Не удалось загрузить цвет.' : 'Не удалось сохранить цвет. Вернули прежний.'}
      </Typography>
      <Button onClick={retry} type="button" variant="link">Повторить</Button>
    </div>}
  </fieldset>
}
