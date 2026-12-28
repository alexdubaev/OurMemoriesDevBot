import type { FamilyInviteDto, FamilyMemberDto, FamilyResponse } from '@web-app-demo/contracts'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { Typography } from '@/components/typography'
import { BottomNavigation } from '@/components/BottomNavigation'
import { FamilyPresentation, type FamilyMemberActions } from '@/features/memoly-ui'
import type { AuthenticatedTransport } from '@/platform/api'
import type { HostBridge } from '@/platform/host-bridge'
import { createMaxInviteLink } from '@/platform/max-invite-link'
import { createInvite, leaveFamily, loadFamilyUsage, revokeInvite, updateFamily, updateFamilyMember } from './api'
import { FirstYearReminders } from './FirstYearReminders'
import { LittleQuestions } from './LittleQuestions'
import { FamilyChildAvatar } from './FamilyChildAvatar'
import { createInviteLink as createTelegramInviteLink } from './invite-link'
import { createInviteResult } from './invite-result'
import { shareInviteWithFallback } from './InvitationScreens'
import { canAddChild, familyChildren } from './model'
import { canManageFamilyMaxChannel, useFamilyMaxChannelStatus } from './useFamilyMaxChannelStatus'

type FamilyRefreshOptions = { failureMode?: 'global' | 'throw' }

export function FamilyScreen({
  onMax,
  active = true,
  familyResponse,
  childAvatar,
  invites,
  members,
  transport,
  hostBridge,
  currentUserId,
  onAdd,
  onAllFamilies,
  onEditChild,
  onAddChild,
  childAvatarsEnabled = false,
  membershipEpoch = null,
  settingsRequest,
  onSettingsRequestHandled,
  onFeed,
  onGifts,
  onAlbums,
  onRefresh,
  createInviteLink,
  maxBotUsername,
  canOpenInstall = false,
  installLabel,
  onOpenInstall = () => undefined,
}: {
  active?: boolean
  familyResponse: FamilyResponse
  childAvatar?: { url: string | null; status: 'absent' | 'loading' | 'ready' | 'error' }
  invites: FamilyInviteDto[]
  members: FamilyMemberDto[]
  transport: AuthenticatedTransport
  hostBridge: Pick<HostBridge, 'onBack'>
  onMax?: () => void
  currentUserId: string
  onAdd: () => void
  onAllFamilies?: () => void
  onEditChild: (childId: string) => void
  /** Opens the add-child form; offered to the owner only. */
  onAddChild?: () => void
  /** Per-child avatars load only once the selected family scope is confirmed. */
  childAvatarsEnabled?: boolean
  membershipEpoch?: number | null
  settingsRequest?: number
  onSettingsRequestHandled?: () => void
  onFeed: () => void
  onGifts?: () => void
  onAlbums?: () => void
  onRefresh: (options?: FamilyRefreshOptions) => Promise<void>
  createInviteLink: (rawToken: string) => string | null
  maxBotUsername?: string
  canOpenInstall?: boolean
  installLabel?: string
  onOpenInstall?: () => void
}) {
  const [error, setError] = useState<Error | null>(null)
  const [savedRefreshFailed, setSavedRefreshFailed] = useState(false)
  const [inviteError, setInviteError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [inviteReady, setInviteReady] = useState<{ maxUrl: string | null; telegramUrl: string; expiresAt: string; inviteeDisplayName?: string } | null>(null)
  const [inviteActions, setInviteActions] = useState({
    max: { copyState: 'idle' as const, shareState: 'idle' as const },
    telegram: { copyState: 'idle' as const, shareState: 'idle' as const },
  })
  const resetInviteActions = () => setInviteActions({
    max: { copyState: 'idle', shareState: 'idle' },
    telegram: { copyState: 'idle', shareState: 'idle' },
  })
  const inviteUrl = (provider: 'max' | 'telegram') => provider === 'max' ? inviteReady?.maxUrl : inviteReady?.telegramUrl
  const updateInviteAction = (provider: 'max' | 'telegram', action: 'copyState' | 'shareState', value: string) => {
    setInviteActions((current) => ({ ...current, [provider]: { ...current[provider], [action]: value } }))
  }
  const copyInvite = async (provider: 'max' | 'telegram') => {
    const url = inviteUrl(provider)
    if (!url) { updateInviteAction(provider, 'copyState', 'failed'); return }
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(url)
      updateInviteAction(provider, 'copyState', 'copied')
    } catch {
      updateInviteAction(provider, 'copyState', 'failed')
    }
  }
  const shareInvite = async (provider: 'max' | 'telegram') => {
    const url = inviteUrl(provider)
    if (!url) { updateInviteAction(provider, 'shareState', 'failed'); return }
    const share = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
      ? (value: string) => navigator.share({ url: value })
      : undefined
    const copy = typeof navigator !== 'undefined' && navigator.clipboard?.writeText
      ? (value: string) => navigator.clipboard.writeText(value)
      : undefined
    updateInviteAction(provider, 'shareState', await shareInviteWithFallback(url, share, copy))
  }
  const [now, setNow] = useState(() => Date.now())
  const [usage, setUsage] = useState<{ usedBytes: number; quotaBytes: number | null } | null>(null)
  const [usageFailed, setUsageFailed] = useState(false)
  const current = members.find((member) => member.userId === currentUserId)
  const isOwner = current?.isOwner === true
  const child = familyResponse.child
  const displayedChildAvatar = childAvatar ?? { url: null, status: child?.avatarMediaId ? 'loading' as const : 'absent' as const }
  const children = familyChildren(familyResponse)
  const canInvite = (isOwner || current?.role === 'full') && child?.isComplete === true
  const maxChannel = useFamilyMaxChannelStatus(transport, familyResponse.family.id, currentUserId, current?.role ?? null)
  const canManageMaxChannel = canManageFamilyMaxChannel(current?.role ?? null, maxChannel.status)
  const activeInvites = useMemo(() => invites.filter((invite) => Date.parse(invite.expiresAt) > now), [invites, now])

  useEffect(() => {
    const refreshClock = () => setNow(Date.now())
    const nextExpiry = activeInvites.reduce<number | null>((next, invite) => {
      const expiry = Date.parse(invite.expiresAt)
      return next === null || expiry < next ? expiry : next
    }, null)
    const timer = nextExpiry === null ? null : window.setTimeout(refreshClock, Math.max(0, nextExpiry - Date.now()))
    document.addEventListener('visibilitychange', refreshClock)
    window.addEventListener('online', refreshClock)
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refreshClock)
      window.removeEventListener('online', refreshClock)
    }
  }, [activeInvites, now])

  const refreshUsage = useCallback(() => void loadFamilyUsage(transport, familyResponse.family.id).then((next) => {
    setUsage(next)
    setUsageFailed(false)
  }).catch(() => setUsageFailed(true)), [familyResponse.family.id, transport])

  useEffect(() => { if (active) refreshUsage() }, [active, refreshUsage])

  async function run(action: () => Promise<unknown>, throwOnError = false) {
    setBusy(true)
    setError(null)
    setSavedRefreshFailed(false)
    try {
      try {
        await action()
      } catch (reason) {
        setError(reason instanceof Error ? reason : new Error('Не удалось обновить семью.'))
        if (throwOnError) throw reason
        return
      }
      try {
        await onRefresh({ failureMode: 'throw' })
        setSavedRefreshFailed(false)
      } catch (reason) {
        const refreshError = new Error('Изменение сохранено, но данные семьи не удалось обновить.', { cause: reason })
        setError(refreshError)
        setSavedRefreshFailed(true)
      }
    } finally {
      setBusy(false)
    }
  }

  const memberActions: Record<string, FamilyMemberActions> = Object.fromEntries(members.map((member) => [
    member.userId,
    {
      canEditAlias: !member.isOwner && (isOwner || current?.role === 'full'),
      canManageRole: isOwner && !member.isOwner,
      canRemove: isOwner && !member.isOwner,
    },
  ]))

  return (
    <div className="ml-page">
      <FamilyPresentation
          questions={active && current?.role === 'full' && children.length && typeof location !== 'undefined' && location.hostname === 'test.memoly.ru'
            ? <>
              <FirstYearReminders profiles={children} timezone={familyResponse.family.timezone}
                scope={[currentUserId, familyResponse.family.id, membershipEpoch].join(':')} />
              {onMax && <div className="little-chat"><button type="button" onClick={onMax}><Typography as="span" variant="memoryButton">Открыть пробный чат MAX</Typography></button></div>}
              <LittleQuestions key={[currentUserId, familyResponse.family.id, membershipEpoch].join(':')}
                familyId={familyResponse.family.id} profiles={children} transport={transport} />
            </> : null}
          active={active}
          busy={busy}
          canEditChild={isOwner}
          canInvite={canInvite}
          canLeaveFamily={Boolean(current && !isOwner)}
        canManageFamily={isOwner}
        canOpenInstall={canOpenInstall}
        installLabel={installLabel}
        onOpenInstall={onOpenInstall}
          childAvatarUrl={displayedChildAvatar.url}
          childAvatarStatus={displayedChildAvatar.status}
          inviteActions={inviteActions}
          familyResponse={familyResponse}
          currentUserId={currentUserId}
          hostBridge={hostBridge}
          hasError={Boolean(error)}
          savedRefreshFailed={savedRefreshFailed}
          inviteError={inviteError}
          inviteReady={inviteReady}
          invites={activeInvites}
          memberActions={memberActions}
          members={members}
          maxChannelStatus={maxChannel.status}
          maxChannelLoading={maxChannel.loading}
          maxChannelError={maxChannel.error}
          canManageMaxChannel={canManageMaxChannel}
          onRetryMaxChannel={maxChannel.retry}
          onCloseInvite={() => { setInviteReady(null); resetInviteActions() }}
          onAllFamilies={onAllFamilies}
          onCreateInvite={async (input) => {
            setBusy(true)
            setError(null)
            setInviteError(false)
            try {
              let rawToken: string | null = null
              const result = await createInviteResult({
                create: async () => {
                  const created = await createInvite(transport, familyResponse.family.id, {
                    role: input.role,
                    inviteeDisplayName: input.inviteeDisplayName,
                  }, input.idempotencyKey)
                  rawToken = created.rawToken
                  return created
                },
                refresh: async () => {
                  try {
                    await onRefresh({ failureMode: 'throw' })
                    setSavedRefreshFailed(false)
                  } catch (reason) {
                    setSavedRefreshFailed(true)
                    throw reason
                  }
                },
                toUrl: (rawToken) => createInviteLink(rawToken) ?? createTelegramInviteLink(rawToken),
              })
              if (!rawToken) throw new Error('Не удалось создать ссылку приглашения.')
              setInviteReady({
                maxUrl: createMaxInviteLink(rawToken, maxBotUsername),
                telegramUrl: createTelegramInviteLink(rawToken),
                expiresAt: result.expiresAt,
                inviteeDisplayName: input.inviteeDisplayName,
              })
              resetInviteActions()
            } catch (reason) {
              setInviteError(true)
              throw reason
            } finally {
              setBusy(false)
            }
          }}
          onEditChild={onEditChild}
          onAddChild={onAddChild && canAddChild(isOwner, children) ? onAddChild : undefined}
          renderChildAvatar={(item) => <FamilyChildAvatar child={item} enabled={childAvatarsEnabled} familyId={familyResponse.family.id} membershipEpoch={membershipEpoch} transport={transport} />}
          settingsRequest={settingsRequest}
          onSettingsRequestHandled={onSettingsRequestHandled}
          onLeaveFamily={async () => {
            if (!current) return
            await run(() => leaveFamily(transport, familyResponse.family.id, currentUserId, current.version), true)
          }}
          onRefresh={() => { void onRefresh(savedRefreshFailed ? { failureMode: 'throw' } : undefined).then(() => { setSavedRefreshFailed(false); setError(null) }).catch(() => setSavedRefreshFailed(true)) }}
          onRefreshUsage={refreshUsage}
          onRemoveMember={async (member) => run(() => leaveFamily(
            transport, familyResponse.family.id, member.userId, member.version,
          ), true)}
          onRevokeInvite={async (invite) => run(() => revokeInvite(
            transport, familyResponse.family.id, invite.id,
          ), true)}
          onCopyInvite={copyInvite}
          onShareInvite={shareInvite}
          onUpdateMember={async (member, input) => run(() => updateFamilyMember(
            transport, familyResponse.family.id, member.userId, { ...input, expectedVersion: member.version },
          ), true)}
          onUpdateFamily={async (input) => run(() => updateFamily(transport, familyResponse.family.id, input), true)}
          usage={usage}
          usageFailed={usageFailed}
      />
      <BottomNavigation appearance="memoly" active="family" onAdd={onAdd} onAlbums={onAlbums ?? noopGifts} onFamily={() => undefined} onFeed={onFeed} onGifts={onGifts ?? noopGifts} role={current?.role === 'full' ? 'full' : 'viewer'} />
    </div>
  )
}

// Screens rendered outside the app shell (fixtures, harnesses) have no gifts tab to open.
const noopGifts = () => undefined
