/* eslint-disable typographyPolicy/use-typography-component -- Scoped Family Hub typography follows the frozen reference dimensions. */
import type { FamilyHomeResponse } from '@web-app-demo/contracts'

import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'

import { BrandLogo } from '@/components/BrandLogo'
import { Button } from '@/components/ui/button'
import { ChildAvatar } from './ChildAvatar'
import { roleLabel } from './model'
import { useChildAvatar } from './useChildAvatar'
import type { AuthenticatedTransport } from '@/platform/api'

import './family-hub.css'

type FamilySummary = FamilyHomeResponse['items'][number]

export function FamilySummaryCard({ family, onSelect, transport, avatarAccessConfirmed, disabled = false }: {
  family: FamilySummary
  onSelect: (familyId: string) => void
  transport: AuthenticatedTransport
  avatarAccessConfirmed: boolean
  disabled?: boolean
}) {
  const avatar = useChildAvatar(transport, family.familyId, family.childAvatarMediaId, { membershipEpoch: family.membershipEpoch, enabled: avatarAccessConfirmed })
  const unread = family.unreadState === 'ready' ? family.unreadCount : null
  const countLabel = unread === null
    ? family.unreadState === 'unavailable' ? 'Счётчик временно недоступен' : 'Счётчик пока не включён'
    : `${unread} непросмотренных воспоминаний`
  return <button
    aria-label={`${family.name}${family.displaySubtitle ? `, ${family.displaySubtitle}` : ''}, ${roleLabel(family.role, family.isOwner)}. ${countLabel}`}
    className="family-hub-card"
    disabled={disabled}
    onClick={() => onSelect(family.familyId)}
    type="button"
  >
    <span aria-hidden="true" className="family-hub-avatar"><ChildAvatar avatarCrop={family.childAvatarCrop ?? null} avatarUrl={avatar.url} status={avatar.status} name={family.name.split(/\s+/).at(-1) ?? family.name} size="family-card" /></span>
      <span className="family-hub-card-copy">
        <strong className="family-hub-card-name">{family.name}</strong>
        {family.displaySubtitle ? <span className="family-hub-card-subtitle">{family.displaySubtitle}</span> : null}
        <span className="family-hub-card-role">{family.setupStatus === 'needs_child' ? 'Завершить настройку' : roleLabel(family.role, family.isOwner)}</span>
        {family.unreadState === 'not_enabled' ? <span className="family-hub-card-unread-state">Счётчик пока не включён</span> : null}
    </span>
    <span className="family-hub-card-side">
      {unread !== null && unread > 0 ? <span className="family-hub-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span> : null}
      {family.unreadState === 'unavailable' ? <span className="family-hub-count-unknown" aria-hidden="true">—</span> : null}
      <HugeiconsIcon aria-hidden className="family-hub-chevron" icon={ArrowRight01Icon} size={18} strokeWidth={2} />
    </span>
  </button>
}

export function FamilyHubPage({ onMax, home, loading, error, notice, busy, loadingMore, onRetry, onLoadMore, onCreate, onSelect, transport, avatarAccessConfirmed }: {
  onMax?: () => void
  home: FamilyHomeResponse | null
  loading: boolean
  error: string | null
  notice: string | null
  busy: boolean
  loadingMore: boolean
  onRetry: () => void
  onLoadMore: () => void
  onCreate: () => void
  onSelect: (familyId: string) => void
  transport: AuthenticatedTransport
  avatarAccessConfirmed: boolean
}) {
  const own = home?.items.filter((family) => family.isOwner) ?? []
  const invited = home?.items.filter((family) => !family.isOwner) ?? []
  const empty = !loading && !error && home?.items.length === 0
  const countUnavailable = home?.items.some((family) => family.unreadState === 'unavailable')

  return <div className="family-hub-page" data-slot="family-hub">
    <main aria-busy={loading || busy} className="family-hub-shell">
      <BrandLogo />
      <header className="family-hub-intro"><h1>Мои семьи</h1>{home?.items.length ? <p>Выберите семейный альбом</p> : null}</header>
      {notice ? <div className="family-hub-notice" role="status">{notice}</div> : null}
      {countUnavailable ? <div className="family-hub-notice" role="status">Счётчик новых воспоминаний временно недоступен. Семьи можно открыть.</div> : null}
      {loading ? <div aria-label="Загружаем семьи" className="family-hub-skeleton" role="status"><span /><span /><span /></div> : null}
      {error ? <div className="family-hub-state" role="alert"><h2>Не удалось загрузить семьи</h2><p>{error}</p><Button onClick={onRetry} type="button">Повторить</Button></div> : null}
      {empty ? <div className="family-hub-state family-hub-state-empty"><h2>Пока здесь нет семей</h2><p>Создайте свой семейный альбом или откройте приглашение от близких.</p>{home?.canCreateOwnFamily ? <Button disabled={busy} onClick={onCreate} type="button">Создать свою семью</Button> : null}</div> : null}
      {own.length > 0 ? <section className="family-hub-section"><h2>Моя семья</h2><div className="family-hub-cards">{own.map((family) => <FamilySummaryCard avatarAccessConfirmed={avatarAccessConfirmed} disabled={busy} family={family} key={family.familyId} onSelect={onSelect} transport={transport} />)}</div></section> : null}
      {invited.length > 0 ? <section className="family-hub-section"><h2>Семьи близких</h2><div className="family-hub-cards">{invited.map((family) => <FamilySummaryCard avatarAccessConfirmed={avatarAccessConfirmed} disabled={busy} family={family} key={family.familyId} onSelect={onSelect} transport={transport} />)}</div></section> : null}
      {home?.nextCursor ? <Button variant="secondary" loading={loadingMore} onClick={onLoadMore} type="button">{loadingMore ? 'Загружаем…' : 'Показать ещё семьи'}</Button> : null}
      {home && home.items.length > 0 && home.canCreateOwnFamily ? <Button disabled={busy} onClick={onCreate} type="button">{busy ? 'Создаём семью…' : 'Создать свою семью'}</Button> : null}
      {onMax && <Button variant="ghost" type="button" onClick={onMax}>Открыть чат MAX</Button>}
    </main>
  </div>
}
