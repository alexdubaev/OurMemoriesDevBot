import { useContext, useId, useLayoutEffect, useState } from 'react'

import { Typography } from '@/components/typography'
import { AuthContext } from '@/features/auth'

const colors = {
  orange: 'Оранжевый',
  pink: 'Розовый',
  green: 'Зелёный',
  blue: 'Синий',
  cyan: 'Голубой',
}
type Accent = keyof typeof colors
const accents = Object.keys(colors) as Accent[]
const preferenceKey = (userId: string) => 'memoly:cinema-accent:' + userId

function readAccent(userId?: string): Accent {
  if (!userId) return 'orange'
  try {
    const saved = window.localStorage.getItem(preferenceKey(userId))
    return accents.find(color => color === saved) ?? 'orange'
  } catch {
    return 'orange'
  }
}

/** Mount with the navigation shell, including before the first visit to Family. */
export function CinemaAccent() {
  const auth = useContext(AuthContext)
  const userId = auth?.isAuthenticated ? auth.user?.id : undefined
  useLayoutEffect(() => {
    const root = document.documentElement
    if (!root.hasAttribute('data-cinema')) return
    root.dataset.cinemaAccent = readAccent(userId)
    return () => { delete root.dataset.cinemaAccent }
  }, [userId])
  return null
}

export function CinemaAccentChoices({ userId }: { userId: string }) {
  const [selected, setSelected] = useState(() => readAccent(userId))
  const [failed, setFailed] = useState(false)
  const name = useId()

  function choose(color: Accent) {
    try {
      window.localStorage.setItem(preferenceKey(userId), color)
    } catch {
      setFailed(true)
      return
    }
    document.documentElement.setAttribute('data-cinema-accent', color)
    setSelected(color)
    setFailed(false)
  }

  return <fieldset className="cinema-accents">
    <legend><Typography as="span" variant="memoryButton">Цвет акцента</Typography></legend>
    <Typography as="span" className="cinema-accent-name" variant="memoryMeta">{colors[selected]}</Typography>
    <div className="cinema-swatches">
      {accents.map(color => <label key={color}>
        <input aria-label={colors[color]} checked={color === selected} name={name}
          onChange={() => choose(color)} type="radio" value={color} />
        <span aria-hidden="true" style={{ backgroundColor: 'var(--cinema-' + color + ')' }} />
      </label>)}
    </div>
    <Typography as="p" variant="memoryMeta" tone="muted">Только в этом браузере для вашего аккаунта.</Typography>
    {failed ? <Typography as="p" role="alert" tone="destructive" variant="memoryMeta">
      Не удалось сохранить цвет. Выберите его ещё раз.
    </Typography> : null}
  </fieldset>
}
