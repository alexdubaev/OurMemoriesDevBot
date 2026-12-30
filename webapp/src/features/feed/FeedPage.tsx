import { maxVideoPosterReadinessSchema, maxVideoReadinessSchema, type AlbumDto, type ChildDto, type MaxVideoPosterReadiness, type MaxVideoReadiness, type MemoryAttachment, type MemoryDto } from '@web-app-demo/contracts'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject, TouchEvent as ReactTouchEvent } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import useEmblaCarousel from 'embla-carousel-react'

import { Button } from '@/components/ui/button'
import { useInterruptedDraft } from '@/components/ui-v2/use-unsaved-changes'
import { BrandLogo } from '@/components/BrandLogo'
import { MemolyBottomSheet } from '@/components/MemolyBottomSheet'
import { Typography } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { DrawerDescription, DrawerTitle } from '@/components/ui/drawer'
import { ApiRequestError, type AuthenticatedTransport } from '@/platform/api'
import { isMemoLyApp } from '@/platform/app-routes'
import { AuthContext } from '@/features/auth'
import { ChildAvatar, FamilyChildAvatar, FirstYearReminders, feedChildSubtitle, useChildAvatar } from '@/features/family'
import { ChildHeader } from '@/components/ChildHeader'
import { FamilyHeaderV2 } from '@/components/ui-v2/FamilyHeaderV2'
import { useMemolyTheme } from '@/features/theme'
import { privateMediaSource } from '@/platform/media/private-media-access'
import { usePrivateImageResource } from '@/platform/media/use-private-image-url'
import { toggleAudioPlayback } from './audio-playback'
import type { HostBridge, TelegramInsets } from '@/platform/telegram'
import { requestReactionHaptic } from '@/platform/reaction-haptics'
import { loadFeed, loadMemory, openTelegramVideo } from './api'
import { navigateToTelegramVideo, useSingleFlightTelegramVideoHandoff } from './telegram-video-handoff'
import { ChildFilterChips, EmptyState, FeedSkeleton, InlineError, type FeedFilter } from './components'
import { childFilterChips, composerInitialChildIds, missingChildFilterId, normalizeChildFilter, UNTAGGED_CHILD_FILTER, type ChildFilter } from './child-filter'
import { ChildAlbumsStrip } from './ChildAlbumsStrip'
import { canEditChildTags } from './child-tag-editor'
import { MemoryChildTagsEditor } from './MemoryChildTagsEditor'
import { FeedPresentation, MemoryCardPresentation } from './presentation'
import { feedQueryKeys, isFeedListKey, useFeedQuery, useMemoryDelete, useMemoryReaction } from './queries'
import { refreshFromTop, shouldCheckForNew, shouldRefreshInitialEmptyFeed } from './live-refresh'
import { MediaPlaybackCoordinator } from './playback'
import { PlaybackContext } from './playback-context'
import { usePlaybackRegistration } from './use-playback-registration'
import { isVoiceWaveformPeakPlayed, voiceWaveformProgress } from './voice-waveform'
import { shouldRenderInitialFeedError } from '@/features/app'
import { PwaInstallPrompt } from '@/features/pwa-install'
import { MemoryEditor, NoteComposer, PhotoComposer } from '@/features/composer'
import { AddSheetPresentation } from '@/features/memoly-ui'
import { VideoComposer } from '@/features/max-video-upload'
import { composerModeForAdd, type ComposerMode } from './composer-routing'
import { loadMaxVideoSourceOnce } from './max-video-source'
import { maxVideoPosterPath, maxVideoPosterReadinessCache, maxVideoPosterReadinessInterval, maxVideoPosterReadinessPath, maxVideoReadinessCache, maxVideoReadinessInterval, maxVideoReadinessPath, withMaxVideoReadinessSlot } from './max-video-readiness'
import { hasPendingPrivateVideo, selectPendingPrivateVideoIds } from './pending-video-selection'
import { MemoryDeleteSpotlight } from './MemoryDeleteSpotlight'
import { useMemorySeenObserver } from './use-memory-seen-observer'
import { DatePeriodSheet } from './DatePeriodSheet'
import { LibraryContext, fiveMonths } from '@/features/photo-books'
import { familyCivilDate, feedDateBoundsForTimezone, feedDatePeriodLabel, type FeedDatePeriod } from './date-period'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { mediaCardSeenReady } from './seen-visibility'
import { VideoPlaybackControls } from './video-presentation'
import { FeedAuthorAvatar, FeedSharedAuthorAvatars } from './shared-author-avatars'
import { releaseVideoSource, useVideoViewportLifecycle } from './video-lifecycle'
import { getMediaFrameRatio, useMediaFrameRatio } from './media-ratio'
import { isSwipeBlockingTarget } from './swipe-target'
import { CommentsPanel, useCommentSummaries } from '@/features/comments'

type Props = {
  active?: boolean
  childId?: string
  childName: string
  childSubtitle: string
  childAvatarCrop?: { x: number; y: number; width: number; height: number } | null
  childAvatarMediaId?: string | null
  childAvatarUrl?: string | null
  childAvatarStatus?: 'absent' | 'loading' | 'ready' | 'error'
  familyId: string
  familyName: string
  familyTimezone: string
  accountId?: string
  membershipEpoch?: number | null
  unreadCount?: number | null
  unreadState?: 'ready' | 'unavailable' | 'not_enabled'
  onOwnCardSeen?: (memoryId: string) => void
  onSeenCandidate?: (memoryId: string) => void
  filter: FeedFilter
  hostBridge: HostBridge
  insets: TelegramInsets
  isAppBootstrapped?: boolean
  maxVideoUploadAcceptance?: boolean
  onMaxVideoLaunchHandled?: () => void
  onAddRequestHandled?: () => void
  onFamily: () => void
  onGifts?: () => void
  onAlbums?: () => void
  onOpenChild?: (childId: string) => void
  onOpenSettings?: () => void
  onAllFamilies: () => void
  onFilterChange: (filter: FeedFilter) => void
  onAccessLost: () => void
  openAddInitially?: boolean
  role: 'full' | 'viewer'
  transport: AuthenticatedTransport
  /** The family's children in server order. Two or more switch on the family header, filters and the composer picker. */
  childProfiles?: ChildDto[]
  childFilter?: ChildFilter
  onChildFilterChange?: (filter: ChildFilter) => void
  /** The filtered child answered 404 (removed elsewhere): reload the family and fall back to «Все» instead of leaving it. */
  onChildFilterMissing?: (childId: string) => void
  childAvatarsEnabled?: boolean
  onOpenAlbum?: (album: AlbumDto) => void
}

function pendingVideoQueryKey(familyId: string, accountId: string, membershipEpoch: number, memoryId: string) {
  return [...feedQueryKeys.all, familyId, 'video-rendition', accountId, membershipEpoch, memoryId] as const
}

const VideoQueryScope = createContext({ accountId: '', familyId: '', membershipEpoch: 0 })
const FeedSurfaceActive = createContext(true)
const MAX_AUTO_PENDING_VIDEOS = 3
const MAX_AUTO_PENDING_SUCCESSES = 12

function withCurrentVideoRenditions(memory: MemoryDto, current: MemoryDto | undefined): MemoryDto {
  if (!current || current.id !== memory.id || current.familyId !== memory.familyId) return memory
  const latest = new Map(current.attachments.filter((attachment) => attachment.source === 'private_storage' && attachment.kind === 'video').map((attachment) => [attachment.id, attachment]))
  let changed = false
  const attachments = memory.attachments.map((attachment) => {
    if (attachment.source !== 'private_storage' || attachment.kind !== 'video') return attachment
    const update = latest.get(attachment.id)
    if (!update || update.source !== 'private_storage' || update.kind !== 'video') return attachment
    const renditionStatus = update.renditionStatus !== 'pending' ? update.renditionStatus : attachment.renditionStatus
    const previewPath = update.previewPath ?? attachment.previewPath
    const displayPath = update.displayPath ?? attachment.displayPath
    const playbackPath = update.playbackPath ?? attachment.playbackPath
    if (renditionStatus === attachment.renditionStatus && previewPath === attachment.previewPath && displayPath === attachment.displayPath && playbackPath === attachment.playbackPath) return attachment
    changed = true
    return { ...attachment, renditionStatus, previewPath, displayPath, playbackPath }
  })
  return changed ? { ...memory, attachments } : memory
}

export function FeedPage({
  active = true, accountId = '', childAvatarCrop = null, childAvatarUrl, childAvatarStatus, childId, childName, childSubtitle, familyId, familyName, familyTimezone, filter, hostBridge, insets, membershipEpoch = null, unreadCount = null, unreadState = 'not_enabled', onSeenCandidate, onOwnCardSeen, onFamily, onGifts, onAllFamilies,
  isAppBootstrapped = true, maxVideoUploadAcceptance = false, onMaxVideoLaunchHandled, onAddRequestHandled, onAccessLost, onFilterChange, onOpenChild, onOpenSettings, onAlbums, role, transport,
  openAddInitially = false, childProfiles, childFilter = null, onChildFilterChange, onChildFilterMissing, childAvatarsEnabled = false, onOpenAlbum,
}: Props) {
  // `filter` remains in the route contract for compatibility; the feed now always includes every memory type.
  void filter
  const queryClient = useQueryClient()
  const displayedChildAvatarUrl = childAvatarUrl ?? null
  const displayedChildAvatarStatus = childAvatarStatus ?? (displayedChildAvatarUrl ? 'ready' : 'absent')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [dateSheetOpen, setDateSheetOpen] = useState(false)
  const [dateSelection, setDateSelection] = useState<{ timezone: string; period: FeedDatePeriod | null }>({ timezone: familyTimezone, period: null })
  if (dateSelection.timezone !== familyTimezone) {
    const period = dateSelection.period && feedDateBoundsForTimezone(dateSelection.period, familyTimezone) ? dateSelection.period : null
    setDateSelection({ timezone: familyTimezone, period })
  }
  const datePeriod = dateSelection.period
  const setDatePeriod = (period: FeedDatePeriod | null) => setDateSelection({ timezone: familyTimezone, period })
  const dateButtonRef = useRef<HTMLButtonElement | null>(null)
  const dateBounds = useMemo(() => datePeriod ? feedDateBoundsForTimezone(datePeriod, familyTimezone) : null, [datePeriod, familyTimezone])
  const books = useContext(LibraryContext)
  const effectiveDatePeriod = dateBounds ? datePeriod : null
  const [unreadCycle, setUnreadCycle] = useState(0)
  const { theme } = useMemolyTheme()
  const childList = useMemo(() => childProfiles ?? [], [childProfiles])
  const multiChild = childList.length >= 2
  const activeChildFilter = normalizeChildFilter(childFilter, childList, { allowUntagged: role === 'full' })
  const selectedChild = activeChildFilter && activeChildFilter !== UNTAGGED_CHILD_FILTER ? childList.find((item) => item.id === activeChildFilter) : undefined
  const feed = useFeedQuery(transport, familyId, 'all', unreadOnly, accountId, membershipEpoch ?? 0, unreadOnly ? unreadCycle : 0, active, activeChildFilter, true, dateBounds)
  // Shares its key with the «Без отметки» list: the chip shows only while untagged memories exist.
  const untaggedProbe = useFeedQuery(transport, familyId, 'all', false, accountId, membershipEpoch ?? 0, 0, active, UNTAGGED_CHILD_FILTER, active && multiChild && role === 'full')
  const showUntagged = multiChild && role === 'full' && ((untaggedProbe.data?.pages[0]?.items.length ?? 0) > 0 || activeChildFilter === UNTAGGED_CHILD_FILTER)
  const { fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage } = feed
  const { refetch } = feed
  const reaction = useMemoryReaction(transport, familyId, accountId, membershipEpoch ?? 0)
  const [actionSelection, setActionsMemory] = useState<MemoryDto | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<MemoryDto | null>(null)
  const [deleteTargetIndex, setDeleteTargetIndex] = useState<number | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const actionTriggerRef = useRef<HTMLButtonElement | null>(null)
  const deletion = useMemoryDelete(transport, familyId, () => undefined)
  const sentinel = useRef<HTMLDivElement | null>(null)
  const [detail, setDetail] = useState<MemoryDto | null>(null)
  const [commentsSelection, setCommentsSelection] = useState<{ memoryId: string; familyId: string; accountId: string; membershipEpoch: number } | null>(null)
  const [reactionPickerRequest, setReactionPickerRequest] = useState<{ memoryId: string; revision: number }>({ memoryId: '', revision: 0 })
  const [mixedViewer, setMixedViewer] = useState<{ memory: MemoryDto; index: number; photoUrl?: string } | null>(null)
  const mixedIndexes = useRef(new Map<string, number>())
  const viewedSlideIndex = useRef<number | null>(null)
  const mixedPhotoUrls = useRef(new Map<string, string>())
  const detailReturnFocusRef = useRef<HTMLElement | null>(null)
  const [addSheetOpen, setAddSheetOpen] = useState(openAddInitially && role === 'full')
  const interruptedDraft = useInterruptedDraft(active && isAppBootstrapped && role === 'full')
  const [composer, setComposer] = useState<ComposerMode | { photoFor: string } | null>(maxVideoUploadAcceptance ? 'video' : null)
  const [editingMemory, setEditingMemory] = useState<MemoryDto | null>(null)
  const [tagsMemory, setTagsMemory] = useState<MemoryDto | null>(null)
  // A role change does not rotate the membership epoch. Drop write-only UI before
  // rendering the new role and refresh capabilities in all cached filters.
  const [previousRole, setPreviousRole] = useState(role)
  if (previousRole !== role) {
    setPreviousRole(role)
    if (role === 'viewer') {
      setAddSheetOpen(false)
      setComposer(null)
      setEditingMemory(null)
      setTagsMemory(null)
      setDeleteTarget(null)
      setDeleteTargetIndex(null)
      setDeleteError(null)
    }
  }
  const lastFeedRole = useRef(role)
  useEffect(() => {
    if (lastFeedRole.current === role) return
    lastFeedRole.current = role
    void queryClient.invalidateQueries({ predicate: (query) => isFeedListKey(query.queryKey, familyId) })
  }, [familyId, queryClient, role])
  const trackUnread = Boolean(onSeenCandidate && membershipEpoch && unreadState !== 'not_enabled')
  const registerSeenContent = useMemorySeenObserver(active && (trackUnread || Boolean(onOwnCardSeen)), Boolean(detail || mixedViewer || addSheetOpen || actionSelection || tagsMemory || deleteTarget || commentsSelection || dateSheetOpen), id => {
    if (id.startsWith('own:')) onOwnCardSeen?.(id.slice(4))
    else if (trackUnread) onSeenCandidate?.(id)
  })
  // Keep the author's own card views separate from the family's unread queue.
  const registerOwn = onOwnCardSeen ? (id: string, layer: 'feed' | 'detail' | 'fullscreen') => registerSeenContent('own:' + id, layer) : undefined
  const observerFor = (authorId: string) => authorId === accountId ? registerOwn : trackUnread ? registerSeenContent : undefined
  const addButtonRef = useRef<HTMLButtonElement | null>(null)
  const feedScope = useMemo(() => ({ familyId, filter: 'all' as const, unreadOnly, unreadCycle, childFilter: activeChildFilter, dateBounds }), [familyId, unreadOnly, unreadCycle, activeChildFilter, dateBounds])
  const [newAvailableFor, setNewAvailableFor] = useState<typeof feedScope | null>(null)
  const [refreshErrorFor, setRefreshErrorFor] = useState<typeof feedScope | null>(null)
  const newAvailable = newAvailableFor === feedScope
  const refreshError = refreshErrorFor === feedScope
  const knownFirstId = useRef<string | null>(null)
  const pendingNewRefresh = useRef(false)
  const currentScope = useRef(feedScope)
  const onAccessLostRef = useRef(onAccessLost)
  useLayoutEffect(() => { onAccessLostRef.current = onAccessLost }, [onAccessLost])
  const onChildFilterMissingRef = useRef(onChildFilterMissing)
  useLayoutEffect(() => { onChildFilterMissingRef.current = onChildFilterMissing }, [onChildFilterMissing])
  // While the family reloads after a 404 on the filtered child, show the skeleton, not an error.
  const missingFilterChildId = onChildFilterMissing ? missingChildFilterId(feed.error, activeChildFilter) : null
  const items = useMemo(() => {
    const unique = new Map<string, MemoryDto>()
    for (const page of feed.data?.pages ?? []) {
      for (const memory of page.items) if (!unique.has(memory.id)) unique.set(memory.id, memory)
    }
    return [...unique.values()]
  }, [feed.data])
  const commentSummaries = useCommentSummaries(transport, familyId, accountId, membershipEpoch ?? 0, items.map((memory) => memory.id), active && isAppBootstrapped)
  const currentCommentsSelection = commentsSelection && commentsSelection.familyId === familyId && commentsSelection.accountId === accountId && commentsSelection.membershipEpoch === (membershipEpoch ?? 0) && items.some((memory) => memory.id === commentsSelection.memoryId) ? commentsSelection : null
  const commentsOpen = Boolean(active && currentCommentsSelection)
  const [nearbyPendingVideoIds, setNearbyPendingVideoIds] = useState<string[]>([])
  useEffect(() => {
    if (!active) return
    const pending = new Set(items.filter(hasPendingPrivateVideo).map((memory) => memory.id))
    if (pending.size === 0 || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      setNearbyPendingVideoIds((current) => {
        const next = new Set(current.filter((id) => pending.has(id)))
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.memoryId
          if (!id || !pending.has(id)) continue
          if (entry.isIntersecting) next.add(id)
          else next.delete(id)
        }
        return current.length === next.size && current.every((id) => next.has(id)) ? current : [...next]
      })
    }, { rootMargin: '600px 0px' })
    document.querySelectorAll<HTMLElement>('.memory-card[data-memory-id]').forEach((card) => {
      if (pending.has(card.dataset.memoryId ?? '')) observer.observe(card)
    })
    return () => observer.disconnect()
  }, [active, items])
  const openedPendingMemories = [detail, mixedViewer?.memory].filter((memory): memory is MemoryDto => Boolean(memory))
  const pendingCandidates = new Set([...items.filter(hasPendingPrivateVideo), ...openedPendingMemories.filter(hasPendingPrivateVideo)].map((memory) => memory.id))
  const retiredPendingIds = new Set([...pendingCandidates].filter((id) => {
    const state = queryClient.getQueryState<MemoryDto>(pendingVideoQueryKey(familyId, accountId, membershipEpoch ?? 0, id))
    return Boolean(state && ((state.data?.id === id && state.data.familyId === familyId && !hasPendingPrivateVideo(state.data)) || state.dataUpdateCount >= MAX_AUTO_PENDING_SUCCESSES || state.errorUpdateCount >= 4))
  }))
  const pendingVideoIds = selectPendingPrivateVideoIds(items, openedPendingMemories, nearbyPendingVideoIds, MAX_AUTO_PENDING_VIDEOS, retiredPendingIds)
  useQueries({ queries: pendingVideoIds.map((memoryId) => ({
    queryKey: pendingVideoQueryKey(familyId, accountId, membershipEpoch ?? 0, memoryId),
    queryFn: ({ signal }: { signal: AbortSignal }) => loadMemory(transport, familyId, memoryId, signal),
    enabled: active && isAppBootstrapped,
    retry: false,
    refetchInterval: (query: { state: { data: MemoryDto | undefined; dataUpdateCount: number; errorUpdateCount: number } }) => {
      if (query.state.data && !hasPendingPrivateVideo(query.state.data)) return false
      if (query.state.dataUpdateCount >= MAX_AUTO_PENDING_SUCCESSES || query.state.errorUpdateCount >= 4) return false
      return 5_000 * 2 ** Math.min(query.state.errorUpdateCount, 3)
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  })) })
  const latestVideoMemories = new Map([...pendingCandidates].map((id) => [id, queryClient.getQueryData<MemoryDto>(pendingVideoQueryKey(familyId, accountId, membershipEpoch ?? 0, id))]))
  const renderedItems = items.map((memory) => withCurrentVideoRenditions(memory, latestVideoMemories.get(memory.id)))
  const visibleItems = (() => {
    if (!deleteTarget || renderedItems.some((memory) => memory.id === deleteTarget.id)) return renderedItems
    const next = [...renderedItems]
    const index = Math.max(0, Math.min(deleteTargetIndex ?? next.length, next.length))
    next.splice(index, 0, deleteTarget)
    return next
  })()
  const actionsMemory = actionSelection && (renderedItems.find((item) => item.id === actionSelection.id) ?? actionSelection)
  const currentDetail = detail && withCurrentVideoRenditions(detail, renderedItems.find((memory) => memory.id === detail.id) ?? latestVideoMemories.get(detail.id))
  const currentMixedViewer = mixedViewer && { ...mixedViewer, memory: withCurrentVideoRenditions(mixedViewer.memory, renderedItems.find((memory) => memory.id === mixedViewer.memory.id) ?? latestVideoMemories.get(mixedViewer.memory.id)) }

  useEffect(() => {
    knownFirstId.current = null
  }, [familyId, accountId, membershipEpoch, activeChildFilter, dateBounds])

  useEffect(() => {
    // Reset transient selection when its private route scope changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCommentsSelection(null)
  }, [familyId, accountId, membershipEpoch, active])

  useEffect(() => {
    if (!unreadOnly && !knownFirstId.current && items[0]) knownFirstId.current = items[0].id
  }, [items, unreadOnly])

  useEffect(() => {
    currentScope.current = feedScope
    if (unreadOnly || !pendingNewRefresh.current) return
    pendingNewRefresh.current = false
    void refreshFromTop(refetch, knownFirstId, () => currentScope.current === feedScope, () => setNewAvailableFor(null))
  }, [feedScope, refetch, unreadOnly])

  useEffect(() => {
    const error = feed.error
    if (!(error instanceof ApiRequestError) || ![403, 404].includes(error.status)) return
    const missingChildId = missingChildFilterId(error, activeChildFilter)
    if (missingChildId && onChildFilterMissingRef.current) {
      onChildFilterMissingRef.current(missingChildId)
      return
    }
    void queryClient.cancelQueries({ queryKey: [...feedQueryKeys.all, familyId] }).finally(() => {
      queryClient.removeQueries({ queryKey: [...feedQueryKeys.all, familyId] })
      onAccessLost()
    })
  }, [activeChildFilter, familyId, feed.error, onAccessLost, queryClient])

  useEffect(() => {
    if (!active) return
    let checking = false
    let rerunRequested = false
    let disposed = false
    const checkForNew = async () => {
      if (checking && !document.hidden) { rerunRequested = true; return }
      if (!shouldCheckForNew({ checking, hidden: document.hidden })) return
      checking = true
      try {
        const latest = await loadFeed(transport, familyId, 'all', null, undefined, false, activeChildFilter, dateBounds)
        if (disposed) return
        const latestFirstId = latest.items[0]?.id ?? null
        if (unreadOnly && knownFirstId.current === null) {
          knownFirstId.current = latestFirstId
          return
        }
        if (!unreadOnly && shouldRefreshInitialEmptyFeed({ knownFirstId: knownFirstId.current, latestFirstId })) {
          await refreshFromTop(refetch, knownFirstId, () => !disposed && currentScope.current === feedScope, () => setNewAvailableFor(null))
        } else if (latestFirstId && latestFirstId !== knownFirstId.current) {
          setNewAvailableFor(feedScope)
        }
      } catch (error) {
        if (disposed || !(error instanceof ApiRequestError) || ![403, 404].includes(error.status)) return
        const missingChildId = missingChildFilterId(error, activeChildFilter)
        if (missingChildId && onChildFilterMissingRef.current) onChildFilterMissingRef.current(missingChildId)
        else onAccessLostRef.current()
      } finally {
        checking = false
        if (rerunRequested && !disposed) {
          rerunRequested = false
          void checkForNew()
        }
      }
    }
    const onVisibility = () => { if (!document.hidden) void checkForNew() }
    const timer = window.setInterval(() => { void checkForNew() }, 15_000)
    document.addEventListener('visibilitychange', onVisibility)
    return () => { disposed = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisibility) }
  }, [active, activeChildFilter, dateBounds, familyId, feedScope, refetch, transport, unreadOnly])

  useEffect(() => {
    if (active) return
    document.querySelectorAll<HTMLMediaElement>('[data-memoly-feed] audio, [data-memoly-feed] video').forEach((element) => element.pause())
    document.dispatchEvent(new Event('memoly:feed-inactive'))
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Reset transients after deactivation so they cannot reopen with the warm surface.
    setAddSheetOpen(false)
    setComposer(null)
    setEditingMemory(null)
    setTagsMemory(null)
    setDetail(null)
    setMixedViewer(null)
    viewedSlideIndex.current = null
    setActionsMemory(null)
    setDeleteTarget(null)
    setDeleteTargetIndex(null)
    setDeleteError(null)
    setDateSheetOpen(false)
  }, [active])

  const closeMixedViewer = () => {
    if (currentMixedViewer && viewedSlideIndex.current !== null) {
      mixedIndexes.current.set(currentMixedViewer.memory.id, viewedSlideIndex.current)
    }
    viewedSlideIndex.current = null
    setMixedViewer(null)
  }

  useEffect(() => {
    if (!active) return
    const target = sentinel.current
    if (!target || !hasNextPage) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage()
    }, { rootMargin: '320px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [active, fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage])

  const closeComposerAfterRefresh = async () => {
    // A new memory can land in several child lists and in «Без отметки»; refresh every list of this family.
    try { await queryClient.invalidateQueries({ predicate: (query) => isFeedListKey(query.queryKey, familyId) }) } finally { setComposer(null); setEditingMemory(null) }
  }
  const selectChildFilter = (next: ChildFilter) => {
    if (next === activeChildFilter) return
    window.scrollTo({ top: 0, behavior: 'auto' })
    onChildFilterChange?.(next)
  }
  const composerChildOptions = multiChild ? childList : undefined
  const composerInitialChildren = composerInitialChildIds(activeChildFilter, childList)

  const cancelDelete = useCallback(() => {
    if (deletion.isPending) return
    setDeleteTarget(null)
    setDeleteTargetIndex(null)
    setDeleteError(null)
    actionTriggerRef.current?.focus({ preventScroll: true })
  }, [deletion.isPending])

  useEffect(() => {
    if (!active || !deleteTarget) return undefined
    return hostBridge.onBack(() => {
      if (!deletion.isPending) cancelDelete()
    })
  }, [active, cancelDelete, deleteTarget, deletion.isPending, hostBridge])

  useEffect(() => {
    if (!active || !actionsMemory) return undefined
    return hostBridge.onBack(() => setActionsMemory(null))
  }, [active, actionsMemory, hostBridge])

  useEffect(() => {
    if (!active || !dateSheetOpen) return undefined
    return hostBridge.onBack(() => setDateSheetOpen(false))
  }, [active, dateSheetOpen, hostBridge])

  if (active && composer === 'video' && childId) {
    return <VideoComposer childId={childId} childOptions={composerChildOptions} initialChildIds={composerInitialChildren} familyId={familyId} familyTimezone={familyTimezone} onCancel={() => { setComposer(null); onMaxVideoLaunchHandled?.() }} onSuccess={async () => { await closeComposerAfterRefresh(); onMaxVideoLaunchHandled?.() }} transport={transport} />
  }

  if (active && composer && typeof composer === 'object' && role === 'full' && childList.some(c => c.id === composer.photoFor)) {
    return <PhotoComposer childId={composer.photoFor} childOptions={composerChildOptions} initialChildIds={[composer.photoFor]}
      familyId={familyId} familyTimezone={familyTimezone} onCancel={() => setComposer(null)} onSuccess={closeComposerAfterRefresh} transport={transport} />
  }

  if (active && composer === 'photo' && childId) {
    return <PhotoComposer childId={childId} childOptions={composerChildOptions} initialChildIds={composerInitialChildren} familyId={familyId} familyTimezone={familyTimezone} onCancel={() => setComposer(null)} onSuccess={closeComposerAfterRefresh} transport={transport} />
  }

  if (active && composer === 'note' && childId) {
    return <NoteComposer childId={childId} childOptions={composerChildOptions} initialChildIds={composerInitialChildren} familyId={familyId} familyTimezone={familyTimezone} onCancel={() => setComposer(null)} onSuccess={closeComposerAfterRefresh} transport={transport} />
  }

  if (active && editingMemory) {
    return <MemoryEditor familyTimezone={familyTimezone} memory={editingMemory} onCancel={() => setEditingMemory(null)} onSuccess={closeComposerAfterRefresh} transport={transport} />
  }

  const feedMenu = <div className="ui-v2-header-actions cinema-feed-actions">
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label="Меню memoLy" ref={dateButtonRef}>
        <BrandLogo className="astryx-header-brand" />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="Меню ленты" className="cinema-feed-menu" collisionPadding={12}>
        <DropdownMenuItem onSelect={onAllFamilies}><WebpIcon decorative name="family" size={20} /><Typography as="span" variant="memoryBody">Мои семьи</Typography></DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setDateSheetOpen(true)}><WebpIcon decorative name="calendar" size={20} /><Typography as="span" variant="memoryBody">Даты</Typography></DropdownMenuItem>
        {books?.full ? <DropdownMenuItem onSelect={() => {
          const period = dateBounds ? {
            from: familyCivilDate(familyTimezone, new Date(dateBounds.occurredFrom)),
            to: familyCivilDate(familyTimezone, new Date(Date.parse(dateBounds.occurredBefore) - 1)),
          } : fiveMonths(familyTimezone)
          books.open({ create: { source: 'feed', ...period, includeUntagged: false, childIds: composerInitialChildIds(activeChildFilter, childList) } })
        }}><WebpIcon decorative name="photo" size={20} /><Typography as="span" variant="memoryBody">Создать книгу</Typography></DropdownMenuItem> : null}
        {onOpenSettings ? <DropdownMenuItem onSelect={onOpenSettings}><WebpIcon decorative name="gear" size={20} /><Typography as="span" variant="memoryBody">Настройки</Typography></DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
  return (
    <VideoQueryScope.Provider value={{ accountId, familyId, membershipEpoch: membershipEpoch ?? 0 }}>
    <FeedSurfaceActive.Provider value={active}>
    <FeedSharedAuthorAvatars authors={visibleItems.map((memory) => ({ id: memory.publicationAttribution?.kind === 'channel' ? null : memory.author.id, path: memory.publicationAttribution?.kind === 'channel' ? null : memory.author.avatarPath }))} enabled={active && isAppBootstrapped && !feed.isPending && visibleItems.length > 0} familyId={familyId} membershipEpoch={membershipEpoch ?? 0} transport={transport} userId={accountId}>
    <MediaPlaybackCoordinator active={active && !commentsOpen}>
    <FeedPresentation activeFilter="all"
      headingAction={feedMenu}
      headingSubline={effectiveDatePeriod ? <span className="astryx-feed-period-chip"><Typography as="span" variant="memoryCaption">{feedDatePeriodLabel(effectiveDatePeriod)}</Typography><button aria-label="Сбросить период дат" onClick={() => setDatePeriod(null)} type="button"><Typography as="span" variant="body">×</Typography></button></span> : null}
      header={multiChild ? selectedChild
        ? <ChildPageHeader child={selectedChild} feedAction={feedMenu} onOpenChild={onOpenChild ? () => onOpenChild(selectedChild.id) : undefined} enabled={childAvatarsEnabled} familyId={familyId} familyTimezone={familyTimezone} membershipEpoch={membershipEpoch} onAllFamilies={onAllFamilies} onOpenSettings={onOpenSettings} transport={transport} />
        : <FamilyHeaderV2 feedAction={feedMenu} childList={childList} familyName={familyName} mode="feed" onAllFamilies={onAllFamilies} onOpenSettings={onOpenSettings} onSelectChild={selectChildFilter} renderChildAvatar={(item) => <FamilyChildAvatar child={item} enabled={childAvatarsEnabled} familyId={familyId} membershipEpoch={membershipEpoch} transport={transport} />} theme={theme} />
        : undefined}
      showUnreadCountInMode={activeChildFilter === null && effectiveDatePeriod === null}
      renderSubheader={multiChild ? () => <>
        <ChildFilterChips chips={childFilterChips(childList, showUntagged)} onChange={selectChildFilter} value={activeChildFilter} />
        {selectedChild ? <ChildAlbumsStrip accountId={accountId} active={active && isAppBootstrapped} child={selectedChild} familyId={familyId} key={selectedChild.id} membershipEpoch={membershipEpoch ?? 0} onChildMissing={onChildFilterMissing ? () => onChildFilterMissingRef.current?.(selectedChild.id) : undefined} onOpenAlbum={onOpenAlbum} role={role} transport={transport} /> : null}
      </> : undefined}
      childAvatarCrop={childAvatarCrop} childAvatarStatus={displayedChildAvatarStatus} childAvatarUrl={displayedChildAvatarUrl} childName={childName} childSubtitle={childSubtitle} familyName={familyName} insets={insets}
      addButtonRef={addButtonRef} onAdd={() => setAddSheetOpen(true)}
      onAllFamilies={onAllFamilies} onFamily={onFamily} onAlbums={onAlbums} onGifts={onGifts} onOpenChild={onOpenChild && childId ? () => onOpenChild(childId) : undefined} onOpenSettings={onOpenSettings} onFeed={() => undefined} onFilterChange={() => { if (unreadOnly) setUnreadCycle((value) => value + 1); onFilterChange('all') }}
      onUnreadChange={(next) => { if (next && !unreadOnly) setUnreadCycle((value) => value + 1); setUnreadOnly(next) }}
      role={role} unreadCount={unreadCount} unreadOnly={unreadOnly} unreadState={unreadState}>
      {active && isAppBootstrapped && role === 'full' && accountId && membershipEpoch !== null &&
        !unreadOnly && !effectiveDatePeriod && isMemoLyApp ? (
          <FirstYearReminders profiles={selectedChild ? [selectedChild] : activeChildFilter ? [] : childList}
            timezone={familyTimezone} scope={[accountId, familyId, membershipEpoch].join(':')}
            onPhoto={photoFor => setComposer({ photoFor })} />
        ) : null}
      {interruptedDraft.visible ? <div className="feed-unread-note" role="status">
        <Typography as="p" variant="memoryMeta">Черновик не сохранился после закрытия приложения. Если вы отправляли запись, проверьте ленту перед повтором.</Typography>
        <Button type="button" variant="outline" onClick={interruptedDraft.dismiss}>Понятно</Button>
      </div> : null}
      {active && isAppBootstrapped ? <PwaInstallPrompt familyId={familyId} hostBridge={hostBridge} /> : null}
      {unreadOnly ? <div className="feed-unread-note"><Typography as="p" variant="memoryMeta">Просмотренные карточки останутся на месте до обновления списка.</Typography><Button onClick={() => { window.scrollTo({ top: 0, behavior: 'auto' }); setUnreadCycle((value) => value + 1) }} type="button" variant="outline">Обновить список</Button></div> : null}
      {newAvailable ? <div className="feed-new-available" role="status"><div><Typography as="span" variant="bodySm">Есть новые воспоминания</Typography>{refreshError ? <Typography as="p" role="alert" variant="bodySm">Не удалось обновить ленту. Повторите попытку.</Typography> : null}</div><Button onClick={() => { if (unreadOnly) { pendingNewRefresh.current = true; setUnreadOnly(false); setNewAvailableFor(null); return } void refreshFromTop(feed.refetch, knownFirstId, () => currentScope.current === feedScope, () => setNewAvailableFor(null)).then((success) => { if (currentScope.current === feedScope) setRefreshErrorFor(success ? null : feedScope) }) }} type="button">Показать новые</Button></div> : null}
      {!isAppBootstrapped || feed.isPending || missingFilterChildId ? <FeedSkeleton /> : null}
      {!missingFilterChildId && shouldRenderInitialFeedError({ isAppBootstrapped, isFeedError: feed.isError, isFeedPending: feed.isPending, itemCount: items.length }) ? <InlineError onRetry={() => void feed.refetch()} /> : null}
      {isAppBootstrapped && !feed.isPending && !feed.isError && visibleItems.length === 0 ? effectiveDatePeriod
        ? <div className="feed-unread-empty" role="status"><Typography as="h2" variant="memoryEmptyTitle">За этот период записей нет</Typography><Button onClick={() => setDatePeriod(null)} type="button" variant="outline"><Typography as="span" variant="memoryButton">Показать всю ленту</Typography></Button></div>
        : unreadOnly
        ? <div className="feed-unread-empty" role="status"><Typography as="h2" variant="memoryEmptyTitle">Все новые воспоминания просмотрены</Typography><Typography as="p" variant="memoryBody">Новых воспоминаний пока нет.</Typography></div>
        : activeChildFilter ? <ChildFeedEmpty childName={selectedChild?.name} onAdd={role === 'full' && selectedChild ? () => setAddSheetOpen(true) : undefined} onShowAll={() => selectChildFilter(null)} />
        : <EmptyState filtered={false} mode={role} onResetFilter={() => onFilterChange('all')} /> : null}
      {isAppBootstrapped && !feed.isPending && visibleItems.length > 0 ? <MemoryList familyTimezone={familyTimezone} items={visibleItems} inlineDates renderCard={(memory, date) => {
        const primary = memory.attachments[0]
        return <MemoryCardPresentation
          actions={<MemoryActions memory={memory} onOpen={(target, trigger) => { actionTriggerRef.current = trigger; setActionsMemory(target) }} />}
          date={date}
          isDeleteSource={deleteTarget?.id === memory.id}
          surfaceActive={active}
          authorInitials={initials(memory.publicationAttribution?.name ?? memory.author.name)}
          authorName={memory.publicationAttribution?.name ?? memory.author.name}
          authorUserId={memory.publicationAttribution?.kind === 'channel' ? null : memory.author.id}
          authorKind={memory.publicationAttribution?.kind ?? 'user'}
          authorAvatarPath={memory.publicationAttribution?.kind === 'channel' ? null : memory.author.avatarPath}
          authorAvatarCrop={memory.publicationAttribution?.kind === 'channel' ? null : memory.author.avatarCrop}
          childName={memory.childId === childId ? childName : undefined}
          childAvatarUrl={memory.childId === childId ? displayedChildAvatarUrl : null}
          childAvatarCrop={memory.childId === childId ? childAvatarCrop : null}
          childAvatarStatus={memory.childId === childId ? displayedChildAvatarStatus : 'absent'}
          body={memory.body}
          kind={memory.kind}
          canReact={memory.capabilities.like}
          reactionCounts={memory.reactionCounts}
          currentUserReaction={memory.currentUserReaction}
          commentCount={commentSummaries.get(memory.id)}
          reactionPickerRequest={reactionPickerRequest.memoryId === memory.id ? reactionPickerRequest.revision : 0}
          onComments={(trigger) => {
            detailReturnFocusRef.current = trigger
            setCommentsSelection({ memoryId: memory.id, familyId, accountId, membershipEpoch: membershipEpoch ?? 0 })
          }}
          media={memory.kind === 'media' || (memory.kind === 'photo' && memory.attachments.length > 0)
            ? <MixedMediaCarousel hostBridge={hostBridge} initialIndex={mixedIndexes.current.get(memory.id) ?? 0} memory={memory} onIndexChange={(index) => mixedIndexes.current.set(memory.id, index)} onPhotoUrlChange={(attachmentId, url) => { const previousUrl = mixedPhotoUrls.current.get(attachmentId); if (url) mixedPhotoUrls.current.set(attachmentId, url); else mixedPhotoUrls.current.delete(attachmentId); setMixedViewer((current) => current?.memory.id === memory.id && current.memory.attachments[current.index]?.id === attachmentId && (current.photoUrl === previousUrl || !url) ? { ...current, photoUrl: url ?? undefined } : current) }} onOpen={(index, trigger, photoUrl) => { detailReturnFocusRef.current = trigger; setMixedViewer({ memory, index, photoUrl: photoUrl ?? mixedPhotoUrls.current.get(memory.attachments[index]?.id) }) }} returnFocusRef={detailReturnFocusRef} transport={transport} />
            : primary ? <Attachment attachment={primary} feedPreview hostBridge={hostBridge} memory={memory} onOpenPhoto={(trigger, photoUrl) => { detailReturnFocusRef.current = trigger; setMixedViewer({ memory, index: 0, photoUrl }) }} transport={transport} /> : null}
          memoryId={memory.id}
          reactionScopeKey={`${familyId}:${accountId}:${membershipEpoch ?? 0}`}
          seenContentRef={observerFor(memory.author.id)?.(memory.id, 'feed')}
          occurredTime={timeLabel(memory.occurredAt, familyTimezone)}
          onReaction={(next) => reaction.setReaction(memory.id, next)}
          onReactionFeedback={(style) => requestReactionHaptic(hostBridge, style)}
          onOpen={() => { detailReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; if (memory.kind === 'media' || (memory.kind === 'photo' && memory.attachments.length > 0)) { const index = mixedIndexes.current.get(memory.id) ?? 0; setMixedViewer({ memory, index, photoUrl: mixedPhotoUrls.current.get(memory.attachments[index]?.id) }) } else setDetail(memory) }}
        />
      }} /> : null}
      <div aria-hidden="true" data-testid="feed-load-more-sentinel" ref={sentinel} />
      {feed.isFetchingNextPage ? <FeedSkeleton /> : null}
      {feed.isFetchNextPageError && items.length > 0 ? unreadOnly && feed.error instanceof ApiRequestError && feed.error.status === 409
        ? <div className="feed-unread-restart" role="status"><Typography as="p" variant="memoryMeta">Список изменился. Обновите непросмотренные, чтобы продолжить.</Typography><Button onClick={() => { window.scrollTo({ top: 0, behavior: 'instant' }); setUnreadCycle((value) => value + 1) }} type="button">Обновить список</Button></div>
        : <InlineError nextPage onRetry={() => void feed.fetchNextPage()} /> : null}
      {active && currentDetail ? <MemoryDetail familyTimezone={familyTimezone} hostBridge={hostBridge} memory={currentDetail} onClose={() => setDetail(null)} onOpenPhoto={(index, trigger, photoUrl) => { detailReturnFocusRef.current = trigger; setMixedViewer({ memory: currentDetail, index, photoUrl }) }} registerSeenContent={observerFor(currentDetail.author.id)} returnFocusRef={detailReturnFocusRef} transport={transport} /> : null}
      {active && currentMixedViewer ? <MixedMediaViewer childAvatarCrop={currentMixedViewer.memory.childId === childId ? childAvatarCrop : null} childAvatarStatus={currentMixedViewer.memory.childId === childId ? displayedChildAvatarStatus : 'absent'} childAvatarUrl={currentMixedViewer.memory.childId === childId ? displayedChildAvatarUrl : null} childName={childName} familyTimezone={familyTimezone} hostBridge={hostBridge} index={currentMixedViewer.index} initialPhotoUrl={currentMixedViewer.photoUrl} memory={currentMixedViewer.memory} onClose={closeMixedViewer} onIndexChange={(index) => { viewedSlideIndex.current = index }} registerSeenContent={observerFor(currentMixedViewer.memory.author.id)?.(currentMixedViewer.memory.id, 'fullscreen')} returnFocusRef={detailReturnFocusRef} transport={transport} /> : null}
      {active && tagsMemory && canEditChildTags(role, childList, tagsMemory) ? <MemoryChildTagsEditor accountId={accountId} childOptions={childList} key={tagsMemory.id} memory={tagsMemory} onClose={() => setTagsMemory(null)} returnFocusRef={detailReturnFocusRef} transport={transport} /> : null}
      {commentsOpen && currentCommentsSelection ? <CommentsPanel familyTimezone={familyTimezone} hostBridge={hostBridge} onClose={() => setCommentsSelection(null)} open scope={currentCommentsSelection} transport={transport} returnFocusRef={detailReturnFocusRef} hostInsets={insets} /> : null}
    </FeedPresentation>
    <DatePeriodSheet active={active} familyTimezone={familyTimezone} key={dateSheetOpen ? JSON.stringify(effectiveDatePeriod) : 'closed'} onApply={setDatePeriod} onOpenChange={setDateSheetOpen} open={dateSheetOpen} period={effectiveDatePeriod} returnFocusRef={dateButtonRef} />
    <AddSheetPresentation
      hostBridge={hostBridge}
      onNote={() => { const next = composerModeForAdd('note', childId); if (next) setComposer(next) }}
      onOpenChange={(open) => { setAddSheetOpen(open); if (!open) onAddRequestHandled?.() }}
      onPhoto={() => { const next = composerModeForAdd('photo', childId); if (next) setComposer(next) }}
      onVideo={() => { const next = composerModeForAdd('video', childId); if (next) setComposer(next) }}
      open={active && role === 'full' && (addSheetOpen || openAddInitially)}
      returnFocusRef={addButtonRef}
      role={role}
    />
    <MemolyBottomSheet
      onOpenChange={(open) => { if (!open) setActionsMemory(null) }}
      open={active && actionsMemory !== null}
      returnFocusRef={actionTriggerRef}
    >
      {actionsMemory ? (
        <MemoryActionsContent
          memory={actionsMemory}
          onChooseReaction={() => { const memoryId = actionsMemory.id; setActionsMemory(null); setReactionPickerRequest((current) => ({ memoryId, revision: current.revision + 1 })) }}
          onDelete={role === 'full' && actionsMemory.capabilities.delete ? () => {
            setActionsMemory(null)
            setDeleteError(null)
            setDeleteTargetIndex(items.findIndex((item) => item.id === actionsMemory.id))
            setDeleteTarget(actionsMemory)
          } : undefined}
          onDetails={() => { detailReturnFocusRef.current = actionTriggerRef.current; setActionsMemory(null); if (actionsMemory.kind === 'media' || (actionsMemory.kind === 'photo' && actionsMemory.attachments.length > 1)) { const index = mixedIndexes.current.get(actionsMemory.id) ?? 0; setMixedViewer({ memory: actionsMemory, index, photoUrl: mixedPhotoUrls.current.get(actionsMemory.attachments[index]?.id) }) } else setDetail(actionsMemory) }}
          onEdit={role === 'full' && actionsMemory.capabilities.edit ? () => { setActionsMemory(null); setEditingMemory(actionsMemory) } : undefined}
          onEditChildTags={canEditChildTags(role, childList, actionsMemory) ? () => { detailReturnFocusRef.current = actionTriggerRef.current; setActionsMemory(null); setTagsMemory(actionsMemory) } : undefined}
        />
      ) : null}
    </MemolyBottomSheet>
    <MemoryDeleteSpotlight
      error={deleteError}
      memory={active ? deleteTarget : null}
      onCancel={cancelDelete}
      onConfirm={() => {
        if (!deleteTarget || deletion.isPending) return
        setDeleteError(null)
        void deletion.mutateAsync({ memoryId: deleteTarget.id, version: deleteTarget.version })
          .then(() => { setDeleteTarget(null); setDeleteTargetIndex(null); setDeleteError(null) })
          .catch(() => { setDeleteError('Не удалось удалить воспоминание. Попробуйте ещё раз.') })
      }}
      open={active && deleteTarget !== null}
      preview={deleteTarget ? <MemoryDeletePreview childAvatarCrop={deleteTarget.childId === childId ? childAvatarCrop : null} childAvatarStatus={deleteTarget.childId === childId ? displayedChildAvatarStatus : 'absent'} childAvatarUrl={deleteTarget.childId === childId ? displayedChildAvatarUrl : null} childName={childName} familyTimezone={familyTimezone} memory={deleteTarget} transport={transport} /> : null}
      submitting={deletion.isPending}
    />
    </MediaPlaybackCoordinator>
    </FeedSharedAuthorAvatars>
    </FeedSurfaceActive.Provider>
    </VideoQueryScope.Provider>
  )
}

/** The child page header: the existing child header with this child's own avatar. */
function ChildPageHeader({ child, feedAction, onOpenChild, enabled, familyId, familyTimezone, membershipEpoch, onAllFamilies, onOpenSettings, transport }: { child: ChildDto; feedAction: ReactNode; onOpenChild?: () => void; enabled: boolean; familyId: string; familyTimezone: string; membershipEpoch: number | null; onAllFamilies: () => void; onOpenSettings?: () => void; transport: AuthenticatedTransport }) {
  const { theme } = useMemolyTheme()
  const avatar = useChildAvatar(transport, familyId, child.avatarMediaId, { childId: child.id, membershipEpoch, enabled })
  return <ChildHeader feedAction={feedAction} onOpenChild={onOpenChild} childAvatarCrop={child.avatarCrop} childAvatarStatus={avatar.status} childAvatarUrl={avatar.url} childName={child.name} childSubtitle={feedChildSubtitle(child.birthDate, familyTimezone)} mode="feed" onAllFamilies={onAllFamilies} onOpenSettings={onOpenSettings} theme={theme} />
}

/** An empty child page invites a Full member to add a memory; an empty «Без отметки» leads back to «Все». */
function ChildFeedEmpty({ childName, onAdd, onShowAll }: { childName?: string; onAdd?: () => void; onShowAll: () => void }) {
  return <div className="feed-child-empty" data-slot={childName ? 'child-feed-empty' : 'untagged-feed-empty'} role="status">
    <span aria-hidden="true" className="feed-child-empty-mark"><WebpIcon decorative name="photo" size={32} state="active" /></span>
    <Typography as="h2" variant="memoryEmptyTitle">{childName ? `Здесь будут воспоминания: ${childName}` : 'Все воспоминания отмечены'}</Typography>
    <Typography as="p" variant="memoryBody">{childName
      ? onAdd ? 'Добавьте первое — оно появится на этой странице и в общей ленте.' : 'Воспоминания появятся, когда их добавят и отметят ребёнка.'
      : 'Неотмеченных воспоминаний больше нет.'}</Typography>
    {onAdd ? <Button onClick={onAdd} type="button">Добавить воспоминание</Button> : <Button onClick={onShowAll} type="button" variant="outline">Показать все</Button>}
  </div>
}

function MixedMediaCarousel({ hostBridge, initialIndex, memory, onIndexChange, onPhotoUrlChange, onOpen, returnFocusRef, transport }: {
  hostBridge: HostBridge
  initialIndex: number
  memory: MemoryDto
  onIndexChange: (index: number) => void
  onPhotoUrlChange: (attachmentId: string, url: string | null) => void
  onOpen: (index: number, trigger: HTMLElement, photoUrl?: string) => void
  returnFocusRef: RefObject<HTMLElement | null>
  transport: AuthenticatedTransport
}) {
  const [startIndex] = useState(() => Math.max(0, Math.min(initialIndex, memory.attachments.length - 1)))
  const reportInitialIndex = useEffectEvent(() => onIndexChange(startIndex))
  const onIndexChangeRef = useRef(onIndexChange)
  useEffect(() => { onIndexChangeRef.current = onIndexChange }, [onIndexChange])
  const [viewportRef, embla] = useEmblaCarousel({
    align: 'start',
    containScroll: 'trimSnaps',
    startIndex,
    watchDrag: (_api, event) => !isSwipeBlockingTarget(event.target),
    watchResize: (_api, entries) => entries.every((entry) => {
      const element = entry.target
      return element.getClientRects().length > 0 && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0
    }),
  })
  const [index, setIndex] = useState(startIndex)
  const [settledIndex, setSettledIndex] = useState(startIndex)
  const isCarousel = memory.attachments.length > 1
  const mediaFrameRatio = useMediaFrameRatio(memory.id, memory.attachments)
  const playbackCoordinator = useContext(PlaybackContext)
  const root = useRef<HTMLDivElement | null>(null)
  const pointerGesture = useRef<{ pointerId: number; x: number; y: number; moved: boolean } | null>(null)
  const latestIndex = useRef(startIndex)
  useEffect(() => { reportInitialIndex() }, [startIndex])
  useLayoutEffect(() => {
    if (!embla || embla.selectedScrollSnap() === initialIndex) return
    embla.scrollTo(Math.max(0, Math.min(initialIndex, memory.attachments.length - 1)), true)
  }, [embla, initialIndex, memory.attachments.length])
  useLayoutEffect(() => {
    const target = root.current?.querySelector<HTMLElement>(`[data-carousel-position="${index + 1}"] button`)
    if (target) returnFocusRef.current = target
  }, [index, returnFocusRef])
  const select = useCallback(() => {
    if (!embla) return
    const next = embla.selectedScrollSnap()
    latestIndex.current = next
    root.current?.querySelectorAll('video').forEach((video) => video.pause())
    setIndex(next)
    onIndexChangeRef.current(next)
    window.__MEMOLY_DIAGNOSTICS__?.record('carousel-selection', 'mounted')
  }, [embla])
  useEffect(() => {
    if (!embla) return
    embla.on('select', select)
    const settle = () => setSettledIndex(latestIndex.current)
    embla.on('settle', settle)
    return () => { embla.off('select', select); embla.off('settle', settle) }
  }, [embla, select])
  const open = (at: number, trigger: HTMLElement, photoUrl?: string) => {
    returnFocusRef.current = trigger
    playbackCoordinator?.pauseAll()
    root.current?.querySelectorAll('video').forEach((video) => video.pause())
    onOpen(at, trigger, photoUrl)
  }
  return <div aria-label={`Медиа воспоминания, ${memory.attachments.length} элементов`} className="memoly-mixed-carousel" data-carousel-memory={memory.id} data-carousel-multiple={isCarousel} data-seen-active-index={index} onClickCapture={(event) => {
    const wasDrag = pointerGesture.current?.moved ?? false
    pointerGesture.current = null
    if (event.detail === 0 || !wasDrag) return
    event.stopPropagation()
    if (!(event.target instanceof HTMLInputElement && event.target.type === 'range')) event.preventDefault()
  }} onKeyDown={(event) => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key === 'ArrowLeft' && index > 0) { event.preventDefault(); embla?.scrollPrev() }
    if (event.key === 'ArrowRight' && index < memory.attachments.length - 1) { event.preventDefault(); embla?.scrollNext() }
  }} onPointerDownCapture={(event) => { pointerGesture.current = event.button === 0 && event.isPrimary !== false ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false } : null }} onPointerMoveCapture={(event) => { const gesture = pointerGesture.current; if (gesture?.pointerId === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 10) gesture.moved = true }} onPointerCancelCapture={(event) => { if (pointerGesture.current?.pointerId === event.pointerId) pointerGesture.current = null }} ref={root} role="group" tabIndex={0}>
    <div className="memoly-mixed-viewport" data-media-stage={isCarousel ? 'feed' : undefined} ref={isCarousel ? viewportRef : undefined} style={{ '--memoly-active-media-aspect': mediaFrameRatio, '--memoly-carousel-aspect': mediaFrameRatio } as CSSProperties}>
      <div className="memoly-mixed-track">
        {memory.attachments.map((attachment, position) => <div aria-hidden={position !== index} aria-label={position === index ? `${position + 1} из ${memory.attachments.length}, ${attachment.kind === 'photo' ? 'фото' : attachment.kind === 'voice' ? 'голосовое' : 'видео'}` : undefined} className="memoly-mixed-slide" data-carousel-active={position === index} data-carousel-position={position + 1} data-media-kind={attachment.kind} inert={position !== index} key={attachment.id} role={position === index ? 'group' : undefined}
          style={isCarousel && attachment.kind === 'video' ? { '--cinema-video-aspect': mediaAspectRatio(attachment.width, attachment.height) } as CSSProperties : undefined}>
          {position === index || position === settledIndex || (Math.abs(position - index) === 1 && (attachment.kind === 'photo' || attachment.kind === 'video'))
            ? <MixedSlideMedia active={position === index} attachment={attachment} hostBridge={hostBridge} memory={memory} multi={isCarousel} onOpen={(trigger, photoUrl) => open(position, trigger, photoUrl)} onPhotoUrlChange={onPhotoUrlChange} transport={transport} />
            : <span aria-hidden="true" className="memoly-mixed-placeholder" />}
        </div>)}
      </div>
      {isCarousel ? <Typography as="span" aria-label={`${index + 1} из ${memory.attachments.length}`} className="memoly-mixed-count" variant="memoryMeta">{index + 1} / {memory.attachments.length}</Typography> : null}
      {isCarousel ? <Typography as="span" aria-live="polite" className="sr-only" variant="memoryMeta">{index + 1} из {memory.attachments.length}</Typography> : null}
    </div>
    {memory.attachments.length > 1 ? <div className="memoly-mixed-controls">
      <div aria-label={`Положение карусели: ${index + 1} из ${memory.attachments.length}`} className="memoly-mixed-dots" role="group">
        <Typography as="span" className="sr-only" variant="memoryMeta">{index + 1} из {memory.attachments.length}</Typography>
        {memory.attachments.map((attachment, position) => <button aria-label={`Показать вложение ${position + 1} из ${memory.attachments.length}`} aria-pressed={position === index} className={position === index ? 'active' : ''} data-carousel-dot={position + 1} key={attachment.id} onClick={() => embla?.scrollTo(position)} type="button" />)}
      </div>
    </div> : null}
  </div>
}

function MixedSlideMedia({ active, attachment, hostBridge, memory, multi, onOpen, onPhotoUrlChange, transport }: { active: boolean; attachment: MemoryAttachment; hostBridge: HostBridge; memory: MemoryDto; multi: boolean; onOpen: (trigger: HTMLElement, photoUrl?: string) => void; onPhotoUrlChange: (attachmentId: string, url: string | null) => void; transport: AuthenticatedTransport }) {
  const root = useRef<HTMLDivElement | null>(null)
  const surfaceActive = useContext(FeedSurfaceActive)
  const { accountId, membershipEpoch } = useContext(VideoQueryScope)
  const posterReadinessPath = attachment.source === 'max' && attachment.posterState === 'pending' ? maxVideoPosterReadinessPath(attachment.playbackPath) : null
  const posterReadinessKey = [...feedQueryKeys.all, 'max-video-poster-readiness', accountId, membershipEpoch, posterReadinessPath] as const
  const queryClient = useQueryClient()
  const posterReadiness = useQuery({
    queryKey: posterReadinessKey,
    queryFn: ({ signal }) => withMaxVideoReadinessSlot(signal, () => transport.request(posterReadinessPath!, maxVideoPosterReadinessSchema, { signal })),
    enabled: surfaceActive && multi && Boolean(posterReadinessPath),
    ...maxVideoPosterReadinessCache(queryClient.getQueryData<MaxVideoPosterReadiness>(posterReadinessKey)),
    refetchInterval: (query) => maxVideoPosterReadinessInterval(query.state),
    refetchIntervalInBackground: false,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  })
  const videoPoster = multi && attachment.kind === 'video' ? attachment.source === 'private_storage' ? attachment.displayPath ?? attachment.previewPath : attachment.source === 'telegram' ? attachment.thumbnailPath : attachment.posterState === 'ready' ? attachment.posterPath ?? null : attachment.posterState === 'pending' ? posterReadiness.data?.state === 'ready' ? posterReadiness.data.posterPath : null : maxVideoPosterPath(attachment.playbackPath) : null
  const posterUrl = usePrivateObjectUrl(videoPoster, transport, surfaceActive)
  useEffect(() => () => { root.current?.querySelectorAll('video').forEach((video) => video.pause()) }, [])
  if (multi && attachment.kind === 'video') {
    if (active && attachment.source !== 'telegram') return <div className="memoly-mixed-slide-media memoly-mixed-slide-inline-video" ref={root}><Attachment attachment={attachment} feedPreview hostBridge={hostBridge} memory={memory} transport={transport} /></div>
    return <div className="memoly-mixed-slide-media memoly-mixed-slide-poster" data-poster-ready={Boolean(posterUrl)}><button aria-label={`Открыть видео, вложение ${attachment.id}`} onClick={(event) => onOpen(event.currentTarget)} style={{ aspectRatio: mediaAspectRatio(attachment.width, attachment.height) ?? '16 / 9' }} type="button">{posterUrl ? <img alt="Кадр видео" src={posterUrl} /> : <Typography as="span" className="memoly-carousel-video-loading" variant="memoryMeta">Загружаем кадр видео…</Typography>}<span aria-hidden="true" className="memoly-carousel-video-play"><WebpIcon decorative name="play" size={24} state="white" /></span></button></div>
  }
  return <div className="memoly-mixed-slide-media" ref={root}><Attachment attachment={attachment} hostBridge={hostBridge} memory={memory} onOpenPhoto={onOpen} onPhotoUrlChange={onPhotoUrlChange} transport={transport} /></div>
}

export function MemoryMediaScope({ accountId, membershipEpoch, children }: { accountId: string; membershipEpoch: number; children: ReactNode }) {
  return <VideoQueryScope.Provider value={{ accountId, familyId: '', membershipEpoch }}>{children}</VideoQueryScope.Provider>
}

export function MixedMediaViewer({ childAvatarCrop, childAvatarStatus, childAvatarUrl, childName, familyTimezone, hostBridge, index: initialIndex, initialPhotoUrl, memory, onClose, onIndexChange, registerSeenContent, returnFocusRef, transport, preferReturnFocus = false, sourceMemories, sourcePresentation, pageWindow }: { childAvatarCrop?: Props['childAvatarCrop']; childAvatarStatus?: Props['childAvatarStatus']; childAvatarUrl?: Props['childAvatarUrl']; childName: string; familyTimezone: string; hostBridge: HostBridge; index: number; initialPhotoUrl?: string; memory: MemoryDto; onClose: () => void; onIndexChange: (index: number) => void; registerSeenContent?: (element: HTMLElement | null) => void; returnFocusRef: RefObject<HTMLElement | null>; transport: AuthenticatedTransport; preferReturnFocus?: boolean; sourceMemories?: Record<string, MemoryDto>; sourcePresentation?: Record<string, { authorLabel: string; dateLabel: string }>; pageWindow?: { offset: number; total: number; onRequestNext: () => void } }) {
  const playbackCoordinator = useContext(PlaybackContext)
  useLayoutEffect(() => { playbackCoordinator?.pauseAll() }, [playbackCoordinator])
  const [startIndex] = useState(() => Math.max(0, Math.min(initialIndex, memory.attachments.length - 1)))
  const [localIndex, setIndex] = useState(startIndex)
  const index = pageWindow ? initialIndex : localIndex
  const offset = pageWindow?.offset ?? 0
  const total = pageWindow?.total ?? memory.attachments.length
  const windowLength = memory.attachments.length
  const [settledIndex, setSettledIndex] = useState(startIndex)
  const indexRef = useRef(startIndex)
  const onIndexChangeRef = useRef(onIndexChange)
  const media = memory.attachments[index]
  const activeMemory = sourceMemories?.[media.id] ?? memory
  const presentation = sourcePresentation?.[media.id]
  const attribution = activeMemory.publicationAttribution
  const authorName = presentation?.authorLabel ?? attribution?.name ?? activeMemory.author.name
  const isChannelAuthor = !presentation && attribution?.kind === 'channel'
  const authorAvatarPath = presentation || attribution?.kind === 'channel' ? null : activeMemory.author.avatarPath
  const authorAvatarCrop = presentation || isChannelAuthor ? null : activeMemory.author.avatarCrop
  const authorAvatarFallback = <span aria-hidden="true" className="author-avatar"><Typography as="span" className="author-initials" variant="memoryMeta">{initials(authorName)}</Typography></span>
  const root = useRef<HTMLDivElement | null>(null)
  const [photoZoom, setPhotoZoom] = useState(1)
  const [photoPan, setPhotoPan] = useState({ x: 0, y: 0 })
  const photoZoomRef = useRef(1)
  const pinchStart = useRef<{ distance: number; zoom: number } | null>(null)
  const swipeStart = useRef<{ id: number; x: number; y: number; axis: 'undecided' | 'horizontal' | 'vertical' | 'cancelled'; direction: -1 | 1 | null } | null>(null)
  const pointerGesture = useRef<{ pointerId: number; x: number; y: number; moved: boolean } | null>(null)
  const onCloseRef = useRef(onClose)
  const historyMarkerId = useId()
  const historyCleanupTimerRef = useRef<number | null>(null)
  const [viewportRef, embla] = useEmblaCarousel({ align: 'center', containScroll: 'keepSnaps', duration: 25, startIndex, watchSlides: !pageWindow, watchDrag: (_api, event) => {
    if (photoZoomRef.current > 1 || pinchStart.current) return false
    if ('touches' in event && event.touches.length !== 1) return false
    return !isSwipeBlockingTarget(event.target)
  } })
  useLayoutEffect(() => {
    if (!embla || !pageWindow) return
    indexRef.current = index
    embla.reInit({ startIndex: index })
    // Changing the selected slide inside the same window uses Embla navigation.
    // Only an offset or length change replaces the mounted window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embla, offset, windowLength])
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  useEffect(() => { onIndexChangeRef.current = onIndexChange }, [onIndexChange])
  useEffect(() => () => { root.current?.querySelectorAll('video').forEach((video) => video.pause()) }, [])
  useEffect(() => {
    if (!embla) return
    const select = () => {
      const next = embla.selectedScrollSnap()
      if (pinchStart.current || swipeStart.current?.axis === 'vertical' || swipeStart.current?.axis === 'cancelled') { embla.scrollTo(indexRef.current, true); return }
      if (next === indexRef.current) return
      swipeStart.current = null
      photoZoomRef.current = 1
      setPhotoZoom(1)
      setPhotoPan({ x: 0, y: 0 })
      root.current?.querySelectorAll('video').forEach((video) => video.pause())
      indexRef.current = next
      setIndex(next)
      onIndexChangeRef.current(next)
    }
    const settle = () => setSettledIndex(indexRef.current)
    const pointerUp = () => { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) embla.scrollTo(embla.selectedScrollSnap(), true) }
    embla.on('select', select)
    embla.on('settle', settle)
    embla.on('pointerUp', pointerUp)
    return () => { embla.off('select', select); embla.off('settle', settle); embla.off('pointerUp', pointerUp) }
  }, [embla])
  const viewerViewportRef = useCallback((element: HTMLDivElement | null) => { viewportRef(element); registerSeenContent?.(element) }, [registerSeenContent, viewportRef])
  const navigate = (next: number) => {
    if (next >= windowLength && offset + next < total) { pageWindow?.onRequestNext(); return }
    if (next < 0 || next >= windowLength || !embla) return
    swipeStart.current = null
    pinchStart.current = null
    photoZoomRef.current = 1
    setPhotoZoom(1)
    setPhotoPan({ x: 0, y: 0 })
    embla.scrollTo(next, window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  }
  const onMediaTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    const target = event.target
    if (media.kind === 'photo' && event.touches.length === 2) {
      embla?.scrollTo(index, true)
      const [a, b] = Array.from(event.touches)
      pinchStart.current = { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), zoom: photoZoom }
      swipeStart.current = null
      return
    }
    if (media.kind === 'photo' && photoZoom > 1 && event.touches.length === 1) {
      const touch = event.touches[0]
      swipeStart.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY, axis: 'cancelled', direction: null }
      return
    }
    if (event.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1 || !(target instanceof Element) || isSwipeBlockingTarget(target)) {
      swipeStart.current = null
      return
    }
    const touch = event.touches[0]
    swipeStart.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY, axis: 'undecided', direction: null }
  }
  const onMediaTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (pinchStart.current && event.touches.length === 2) {
      const [a, b] = Array.from(event.touches)
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
      const zoom = Math.min(4, Math.max(1, pinchStart.current.zoom * distance / pinchStart.current.distance))
      const photo = event.currentTarget.querySelector('[data-carousel-active="true"] img')
      const photoBounds = photo?.getBoundingClientRect()
      const baseWidth = photoBounds ? photoBounds.width / photoZoom : 0
      const baseHeight = photoBounds ? photoBounds.height / photoZoom : 0
      const maxX = Math.max(0, (baseWidth * zoom - event.currentTarget.clientWidth) / 2)
      const maxY = Math.max(0, (baseHeight * zoom - event.currentTarget.clientHeight) / 2)
      photoZoomRef.current = zoom
      setPhotoZoom(zoom)
      setPhotoPan((pan) => ({ x: Math.max(-maxX, Math.min(maxX, pan.x)), y: Math.max(-maxY, Math.min(maxY, pan.y)) }))
      return
    }
    const start = swipeStart.current
    if (!start) return
    if (media.kind === 'photo' && photoZoomRef.current > 1 && event.touches.length === 1) {
      const touch = event.touches[0]
      const photo = event.currentTarget.querySelector('[data-carousel-active="true"] img')
      const photoBounds = photo?.getBoundingClientRect()
      const baseWidth = photoBounds ? photoBounds.width / photoZoom : 0
      const baseHeight = photoBounds ? photoBounds.height / photoZoom : 0
      const maxX = Math.max(0, (baseWidth * photoZoom - event.currentTarget.clientWidth) / 2)
      const maxY = Math.max(0, (baseHeight * photoZoom - event.currentTarget.clientHeight) / 2)
      setPhotoPan((pan) => ({
        x: Math.max(-maxX, Math.min(maxX, pan.x + touch.clientX - start.x)),
        y: Math.max(-maxY, Math.min(maxY, pan.y + touch.clientY - start.y)),
      }))
      start.x = touch.clientX
      start.y = touch.clientY
      return
    }
    if (event.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1 || event.touches[0].identifier !== start.id) {
      start.axis = 'cancelled'
      return
    }
    const dx = event.touches[0].clientX - start.x
    const dy = event.touches[0].clientY - start.y
    if (start.axis === 'undecided') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= 12) return
      if (Math.abs(dx) >= Math.abs(dy) * 1.25) { start.axis = 'horizontal'; start.direction = dx < 0 ? -1 : 1 }
      else if (Math.abs(dy) >= Math.abs(dx) * 1.25) { start.axis = 'vertical'; start.direction = dy < 0 ? -1 : 1; embla?.scrollTo(indexRef.current, true) }
      else { start.axis = 'cancelled'; embla?.scrollTo(indexRef.current, true) }
      return
    }
    const primary = start.axis === 'horizontal' ? dx : dy
    const cross = start.axis === 'horizontal' ? dy : dx
    if (start.axis === 'cancelled' || (start.direction !== null && primary * start.direction < -8) || Math.abs(cross) > Math.abs(primary) * 1.25) {
      start.axis = 'cancelled'
      embla?.scrollTo(indexRef.current, true)
    }
  }
  const onMediaTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length < 2) pinchStart.current = null
    const start = swipeStart.current
    swipeStart.current = null
    if (!start || start.axis === 'cancelled' || (window.visualViewport?.scale ?? 1) > 1 || event.touches.length !== 0 || event.changedTouches.length !== 1 || event.changedTouches[0].identifier !== start.id) return
    const touch = event.changedTouches[0]
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (start.axis === 'horizontal') {
      if (pageWindow && index === windowLength - 1 && offset + index + 1 < total && dx < -48) pageWindow.onRequestNext()
      return
    }
    if (media.kind === 'photo' && start.axis === 'vertical' && start.direction === 1 && dy >= 96 && dy >= Math.abs(dx) * 1.3) onCloseRef.current()
  }
  useEffect(() => {
    if (historyCleanupTimerRef.current !== null) {
      window.clearTimeout(historyCleanupTimerRef.current)
      historyCleanupTimerRef.current = null
    }
    const close = () => onCloseRef.current()
    const onPopState = () => close()
    const unsubscribeBack = hostBridge.onBack(close)
    const currentState = window.history.state ?? {}
    const nextState = { ...currentState, mixedMediaViewer: true, mixedMediaViewerId: historyMarkerId }
    if (currentState.mixedMediaViewer) window.history.replaceState(nextState, '')
    else window.history.pushState(nextState, '')
    window.addEventListener('popstate', onPopState, { once: true })
    return () => {
      window.removeEventListener('popstate', onPopState)
      unsubscribeBack()
      if (window.history.state?.mixedMediaViewerId === historyMarkerId) historyCleanupTimerRef.current = window.setTimeout(() => {
        historyCleanupTimerRef.current = null
        if (window.history.state?.mixedMediaViewerId === historyMarkerId) window.history.back()
      }, 0)
    }
  }, [hostBridge, historyMarkerId])
  return <DialogPrimitive.Root onOpenChange={(open) => { if (!open) onClose() }} open>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="memoly-mixed-viewer-overlay" />
      <DialogPrimitive.Content aria-describedby={undefined} className="memoly-mixed-viewer" data-memoly-feed data-mixed-viewer="" onCloseAutoFocus={(event) => {
        event.preventDefault()
        requestAnimationFrame(() => {
          const carousel = document.querySelector<HTMLElement>(`[data-carousel-memory="${memory.id}"]`)
          const selected = carousel?.querySelector<HTMLElement>(`[data-carousel-position="${index + 1}"] button:not(:disabled):not([aria-disabled="true"])`)
          const supplied = returnFocusRef.current?.isConnected && !returnFocusRef.current.closest('[inert]') ? returnFocusRef.current : null
          const target = preferReturnFocus && supplied ? supplied : selected && !selected.closest('[inert]') ? selected : supplied ?? carousel
          target?.focus({ preventScroll: true })
        })
      }} onKeyDown={(event) => { if (event.target instanceof HTMLInputElement && event.target.type === 'range') return; if (event.key === 'ArrowLeft') { event.preventDefault(); navigate(index - 1) } if (event.key === 'ArrowRight') { event.preventDefault(); navigate(index + 1) } }} ref={root}>
        <DialogPrimitive.Title className="sr-only">Медиа воспоминания</DialogPrimitive.Title>
        <div className="memoly-mixed-viewer-bar">
          <div className="memoly-viewer-author">
            {isChannelAuthor
              ? <span className="author-avatar publication-channel-avatar"><ChildAvatar avatarCrop={childAvatarCrop ?? null} avatarUrl={childAvatarUrl ?? null} name={childName} size="feed-author" status={childAvatarStatus} /></span>
              : <FeedAuthorAvatar userId={isChannelAuthor ? null : activeMemory.author.id} avatarPath={authorAvatarPath} avatarCrop={authorAvatarCrop} className="author-avatar" name={authorName} fallback={authorAvatarFallback} />}
            <div className="memoly-viewer-author-copy">
              <Typography as="span" variant="memoryMeta">{authorName}</Typography>
              <Typography as="span" variant="memoryMeta">{presentation?.dateLabel ?? timeLabel(activeMemory.occurredAt, familyTimezone)}</Typography>
            </div>
          </div>
          <Typography as="span" className="memoly-viewer-count" variant="memoryMeta">{offset + index + 1} / {total}</Typography>
          <button aria-label="Закрыть просмотр" className="memoly-viewer-close" onClick={onClose} type="button">
            <Typography as="span" aria-hidden="true" className="memoly-viewer-close-glyph" variant="memoryMeta">×</Typography>
          </button>
        </div>
        <div aria-label={`${offset + index + 1} из ${total}`} className="memoly-mixed-viewer-media" data-media-kind={media.kind} data-seen-active-index={index} onClickCapture={(event) => {
          // Клик после перетаскивания (мышь или касание) не запускает видео и не открывает медиа.
          const wasDrag = pointerGesture.current?.moved ?? false
          pointerGesture.current = null
          if (event.detail === 0 || !wasDrag) return
          event.stopPropagation()
          if (!(event.target instanceof HTMLInputElement && event.target.type === 'range')) event.preventDefault()
        }} onScroll={(event) => {
          // Положение слайдов задаёт Embla через transform. Прокрутка самого контейнера (фокус или scrollIntoView в WebKit) сдвигает кадр, поэтому сбрасываем её.
          if (event.currentTarget.scrollLeft !== 0) event.currentTarget.scrollLeft = 0
        }} onPointerCancelCapture={(event) => { if (pointerGesture.current?.pointerId === event.pointerId) pointerGesture.current = null }} onPointerDownCapture={(event) => { pointerGesture.current = event.button === 0 && event.isPrimary !== false ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false } : null }} onPointerMoveCapture={(event) => { const gesture = pointerGesture.current; if (gesture?.pointerId === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 10) gesture.moved = true }} onTouchCancel={() => { swipeStart.current = null; pinchStart.current = null }} onTouchCancelCapture={() => { if (swipeStart.current) swipeStart.current.axis = 'cancelled'; embla?.scrollTo(indexRef.current, true) }} onTouchEnd={onMediaTouchEnd} onTouchMoveCapture={onMediaTouchMove} onTouchStart={onMediaTouchStart} role="group" ref={viewerViewportRef}>
          <div className="memoly-mixed-viewer-track">
            {memory.attachments.map((attachment, position) => {
              const active = position === index
              const near = Math.abs(position - index) <= 1 || !pageWindow && position === settledIndex
              return <div aria-hidden={!active} aria-label={active ? `${offset + position + 1} из ${total}, ${attachment.kind === 'photo' ? 'фото' : 'видео'}` : undefined} className="memoly-mixed-viewer-slide" data-carousel-active={active} data-carousel-position={offset + position + 1} inert={!active} key={attachment.id} role={active ? 'group' : undefined}>
                {attachment.kind === 'photo' && near || active
                  ? <div style={attachment.kind === 'photo' ? { transform: `translate(${active ? photoPan.x : 0}px, ${active ? photoPan.y : 0}px) scale(${active ? photoZoom : 1})`, transformOrigin: 'center', touchAction: active && photoZoom > 1 ? 'none' : undefined } : undefined}><Attachment attachment={attachment} autoplay={position === startIndex && attachment.kind === 'video'} borrowedPhotoUrl={position === startIndex ? initialPhotoUrl : undefined} fullscreen hostBridge={hostBridge} memory={sourceMemories?.[attachment.id] ?? memory} photoInteractive={false} transport={transport} /></div>
                  : attachment.kind === 'video' && near
                    ? <ViewerThumbnail attachment={attachment} index={position + 1} total={memory.attachments.length} active={false} onSelect={() => navigate(position)} transport={transport} />
                    : <span aria-hidden="true" className="memoly-mixed-placeholder" />}
              </div>
            })}
          </div>
        </div>
        {activeMemory.body.trim() ? <Typography className="memoly-viewer-caption" variant="memoryMeta">{activeMemory.body}</Typography> : null}
        {windowLength > 1 ? <div aria-label="Вложения воспоминания" className="memoly-viewer-thumbnails">{memory.attachments.map((attachment, thumbnailIndex) => <ViewerThumbnail attachment={attachment} index={offset + thumbnailIndex + 1} total={total} key={attachment.id} active={thumbnailIndex === index} onSelect={() => navigate(thumbnailIndex)} transport={transport} />)}</div>
          // Одиночное фото: место миниатюр и навигации зарезервировано, чтобы кадр стоял так же, как в карусели.
          : <div aria-hidden="true" className="memoly-viewer-thumbnails memoly-viewer-reserved" inert />}
        {total > 1 ? <div className="memoly-mixed-viewer-nav"><button disabled={offset + index === 0} onClick={() => navigate(index - 1)} type="button"><Typography as="span" variant="memoryMeta">Назад</Typography></button><button disabled={offset + index === total - 1} onClick={() => navigate(index + 1)} type="button"><Typography as="span" variant="memoryMeta">Далее</Typography></button></div>
          : <div aria-hidden="true" className="memoly-mixed-viewer-nav memoly-viewer-reserved" inert><button disabled tabIndex={-1} type="button"><Typography as="span" variant="memoryMeta">Назад</Typography></button><button disabled tabIndex={-1} type="button"><Typography as="span" variant="memoryMeta">Далее</Typography></button></div>}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
}

function ViewerThumbnail({ attachment, active, index, onSelect, total, transport }: { attachment: MemoryAttachment; active: boolean; index: number; onSelect: () => void; total: number; transport: AuthenticatedTransport }) {
  const previewPath = attachment.source === 'private_storage'
    ? attachment.kind === 'photo' ? attachment.previewPath ?? attachment.displayPath : attachment.kind === 'video' ? attachment.previewPath ?? attachment.displayPath : null
    : attachment.source === 'telegram' ? attachment.thumbnailPath
      : attachment.posterState === 'ready' ? attachment.posterPath : null
  const url = usePrivateObjectUrl(previewPath ?? null, transport)
  return <button aria-label={`Перейти к вложению ${index} из ${total}`} aria-pressed={active} className="memoly-viewer-thumbnail" onClick={onSelect} type="button">{url ? <img alt="" src={url} /> : <span aria-hidden="true">{attachment.kind === 'video' ? <WebpIcon decorative name="video" size={18} /> : <Typography as="span" variant="memoryMeta">Фото</Typography>}</span>}</button>
}

function Attachment({ attachment, autoplay = false, borrowedPhotoUrl, feedPreview = false, fullscreen = false, hostBridge, memory, onOpenPhoto, onPhotoUrlChange, photoInteractive = true, transport }: {
  attachment: MemoryAttachment
  autoplay?: boolean
  borrowedPhotoUrl?: string
  feedPreview?: boolean
  fullscreen?: boolean
  hostBridge: HostBridge
  memory: MemoryDto
  onOpenPhoto?: (trigger: HTMLElement, photoUrl: string) => void
  onPhotoUrlChange?: (attachmentId: string, url: string | null) => void
  photoInteractive?: boolean
  transport: AuthenticatedTransport
}) {
  const surfaceActive = useContext(FeedSurfaceActive)
  if (!surfaceActive && attachment.kind !== 'photo') return null
  if (attachment.source === 'telegram') return <TelegramVideo attachment={attachment} familyId={memory.familyId} hostBridge={hostBridge} memoryId={memory.id} transport={transport} />
  if (attachment.source === 'max') return <MaxVideo attachment={attachment} autoplay={autoplay} feedPreview={feedPreview} fullscreen={fullscreen} hostBridge={hostBridge} transport={transport} />
  if (attachment.kind === 'photo') return <PrivateImage attachment={attachment} borrowedUrl={borrowedPhotoUrl} onOpenPhoto={onOpenPhoto} onUrlChange={onPhotoUrlChange} interactive={photoInteractive} transport={transport} />
  if (attachment.kind === 'voice') return <AudioPlayer durationMs={attachment.durationMs} path={attachment.playbackPath} waveform={attachment.waveform} />
  return <PrivateVideo attachment={attachment} autoplay={autoplay} feedPreview={feedPreview} fullscreen={fullscreen} memory={memory} transport={transport} />
}

export function TelegramVideo({ attachment, familyId, hostBridge, memoryId, transport }: { attachment: Extract<MemoryAttachment, { source: 'telegram' }>; familyId: string; hostBridge: HostBridge; memoryId: string; transport: AuthenticatedTransport }) {
  const frameRatio = useMediaFrameRatio(memoryId, [attachment])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [posterReadyUrl, setPosterReadyUrl] = useState<string | null>(null)
  const posterUrl = usePrivateObjectUrl(attachment.thumbnailPath, transport)
  const handoff = useSingleFlightTelegramVideoHandoff(async () => {
    setBusy(true); setFailed(false)
    try {
      await navigateToTelegramVideo(hostBridge, () => openTelegramVideo(transport, familyId, memoryId))
    } catch (error) {
      setFailed(true); setBusy(false)
      throw error
    }
  })
  const openHandoff = () => { void handoff().catch(() => undefined) }
  return <div className="ml-media-slot bg-muted">
    <TelegramVideoPoster busy={busy} disabled={busy} durationMs={attachment.durationMs} frameRatio={frameRatio} height={attachment.height} onOpen={openHandoff} onPosterReady={setPosterReadyUrl} posterReady={Boolean(posterUrl && posterReadyUrl === posterUrl)} posterUrl={posterUrl} width={attachment.width} />
    {failed ? <Typography className="px-5 py-3 text-center" role="alert" variant="memoryMeta">Не удалось открыть видео в Telegram. Попробуйте ещё раз.</Typography> : null}
  </div>
}

export function MemoryList({ familyTimezone, items, inlineDates, renderCard }: {
  familyTimezone: string
  items: MemoryDto[]
  inlineDates?: boolean
  renderCard: (memory: MemoryDto, date?: string) => ReactNode
}) {
  return <>{items.map((memory, index) => {
    const date = dayLabel(memory.occurredAt, familyTimezone)
    const previousDate = !inlineDates && index > 0 ? dayLabel(items[index - 1]!.occurredAt, familyTimezone) : null
    const first = memory.attachments[0]
    const lead = index === 0 && inlineDates && (first?.kind === 'photo' || first?.kind === 'video')
    const videoStyle = first?.kind === 'video' && memory.attachments.length === 1
      ? { '--cinema-video-aspect': mediaAspectRatio(first.width, first.height) } as CSSProperties
      : undefined
    return <section className="feed-section" data-kind={memory.kind} data-first-photo={lead || undefined} key={memory.id} style={videoStyle}>
      {!inlineDates && date !== previousDate ? <Typography as="h2" className="date-heading" data-slot="date-heading" variant="memoryDate">{date}</Typography> : null}
      {renderCard(memory, inlineDates ? date : undefined)}
    </section>
  })}</>
}

export function MemoryActions({ memory, onOpen }: { memory: MemoryDto; onOpen: (memory: MemoryDto, trigger: HTMLButtonElement) => void }) {
  return <button aria-label="Действия с воспоминанием" className="flex size-11 items-center justify-center rounded-full text-muted-foreground" onClick={(event) => onOpen(memory, event.currentTarget)} type="button"><WebpIcon decorative name="more" size={24} /></button>
}

export function MemoryActionsContent({ memory, onDelete, onDetails, onEdit, onEditChildTags, onChooseReaction }: { memory: MemoryDto; onDelete?: () => void; onDetails: () => void; onEdit?: () => void; onEditChildTags?: () => void; onChooseReaction: () => void }) {
  return <div className="memoly-memory-actions" data-memory-actions-for={memory.id}>
    <DrawerTitle className="sr-only">Действия с воспоминанием</DrawerTitle>
    <DrawerDescription className="sr-only">Выберите действие для этого воспоминания.</DrawerDescription>
    <div className="memoly-memory-actions-list">
      <button aria-label="Выбрать или изменить реакцию" className="memoly-memory-action" onClick={onChooseReaction} type="button">
        <span className="memoly-memory-action-icon"><WebpIcon decorative name="heart" size={18} /></span>
        <span className="memoly-memory-action-copy"><Typography as="span" className="memoly-memory-action-title" variant="memoryBody">Выбрать или изменить реакцию</Typography><Typography as="span" className="memoly-memory-action-subtitle" variant="memoryMeta">Откликнуться на воспоминание</Typography></span>
        <span className="memoly-memory-action-chevron"><WebpIcon decorative name="chevron" size={16} /></span>
      </button>
      <button className="memoly-memory-action" onClick={onDetails} type="button">
        <span className="memoly-memory-action-icon"><WebpIcon decorative name="circle-info" size={18} /></span>
        <span className="memoly-memory-action-copy"><Typography as="span" className="memoly-memory-action-title" variant="memoryBody">Подробнее</Typography><Typography as="span" className="memoly-memory-action-subtitle" variant="memoryMeta">Открыть публикацию целиком</Typography></span>
        <span className="memoly-memory-action-chevron"><WebpIcon decorative name="chevron" size={16} /></span>
      </button>
      {onEdit ? <button className="memoly-memory-action state-action-row" onClick={onEdit} type="button">
        <span className="memoly-memory-action-icon state-action-icon"><WebpIcon decorative name="pencil" size={18} /></span>
        <span className="memoly-memory-action-copy state-action-copy"><Typography as="span" className="memoly-memory-action-title" variant="memoryBody">Редактировать</Typography><Typography as="span" className="memoly-memory-action-subtitle" variant="memoryMeta">Изменить подпись или дату</Typography></span>
        <span className="memoly-memory-action-chevron state-chevron"><WebpIcon decorative name="chevron" size={16} /></span>
      </button> : null}
      {onEditChildTags ? <button className="memoly-memory-action" data-memory-action="child-tags" onClick={onEditChildTags} type="button">
        <span className="memoly-memory-action-icon"><WebpIcon decorative name="family" size={18} /></span>
        <span className="memoly-memory-action-copy"><Typography as="span" className="memoly-memory-action-title" variant="memoryBody">Отметить детей</Typography><Typography as="span" className="memoly-memory-action-subtitle" variant="memoryMeta">Кто на фото и видео</Typography></span>
        <span className="memoly-memory-action-chevron"><WebpIcon decorative name="chevron" size={16} /></span>
      </button> : null}
      {onDelete ? <button className="memoly-memory-action is-danger" onClick={onDelete} type="button">
        <span className="memoly-memory-action-icon"><WebpIcon decorative name="trash-can" size={18} /></span>
        <span className="memoly-memory-action-copy"><Typography as="span" className="memoly-memory-action-title" variant="memoryBody">Удалить воспоминание</Typography><Typography as="span" className="memoly-memory-action-subtitle" variant="memoryMeta">Удалить из семейной ленты</Typography></span>
        <span className="memoly-memory-action-chevron"><WebpIcon decorative name="chevron" size={16} /></span>
      </button> : null}
    </div>
  </div>
}

function MemoryDeletePreview({ childAvatarCrop, childAvatarStatus, childAvatarUrl, childName, familyTimezone, memory, transport }: { childAvatarCrop: Props['childAvatarCrop']; childAvatarStatus: Props['childAvatarStatus']; childAvatarUrl: Props['childAvatarUrl']; childName: string; familyTimezone: string; memory: MemoryDto; transport: AuthenticatedTransport }) {
  const primary = memory.attachments[0]
  return <div className="memoly-delete-preview-card" data-memoly-feed>
    <MemoryCardPresentation
      actions={null}
      authorInitials={initials(memory.publicationAttribution?.name ?? memory.author.name)}
      authorName={memory.publicationAttribution?.name ?? memory.author.name}
      authorUserId={memory.publicationAttribution?.kind === 'channel' ? null : memory.author.id}
      authorKind={memory.publicationAttribution?.kind ?? 'user'}
      authorAvatarPath={memory.publicationAttribution?.kind === 'channel' ? null : memory.author.avatarPath}
      authorAvatarCrop={memory.publicationAttribution?.kind === 'channel' ? null : memory.author.avatarCrop}
      childName={childName}
      childAvatarUrl={childAvatarUrl}
      childAvatarCrop={childAvatarCrop}
      childAvatarStatus={childAvatarStatus}
      body={memory.body}
      kind={memory.kind}
      reactionCounts={memory.reactionCounts}
      currentUserReaction={memory.currentUserReaction}
      media={primary ? <MemoryDeletePreviewMedia attachment={primary} transport={transport} /> : null}
      memoryId={memory.id}
      mode="delete-preview"
      occurredTime={timeLabel(memory.occurredAt, familyTimezone)}
      onReaction={() => undefined}
      onOpen={() => undefined}
    />
  </div>
}

function MemoryDeletePreviewMedia({ attachment, transport }: { attachment: MemoryAttachment; transport: AuthenticatedTransport }) {
  const path = attachment.source === 'telegram'
    ? attachment.thumbnailPath
    : attachment.source === 'private_storage' && attachment.kind === 'photo'
      ? attachment.displayPath ?? attachment.previewPath
      : null
  const url = usePrivateObjectUrl(path, transport)
  if (attachment.source === 'telegram') {
    return <div className="memoly-delete-static-media memoly-delete-static-video" style={{ aspectRatio: videoPosterAspectRatio(attachment.width, attachment.height) }}>
      {url ? <img alt="" className="size-full object-cover" src={url} /> : <Typography as="span" tone="muted" variant="memoryBody">Видео</Typography>}
      <WebpIcon decorative name="play" size={24} state="white" />
    </div>
  }
  if (attachment.source === 'private_storage' && attachment.kind === 'photo') {
    return url ? <img alt="" className="block h-auto max-h-[62dvh] w-full object-contain" src={url} /> : <div aria-hidden="true" className="memoly-delete-static-media" style={{ aspectRatio: mediaAspectRatio(attachment.width, attachment.height) ?? '4 / 3' }} />
  }
  if (attachment.kind === 'voice') {
    const peaks = attachment.waveform?.length === 48 ? attachment.waveform : Array.from({ length: 32 }, () => .35)
    return <div className="memoly-delete-static-media memoly-delete-static-voice"><div className="memoly-delete-static-waveform">{peaks.map((peak, index) => <span key={index} style={{ height: `${Math.max(10, Math.min(100, peak * 100))}%` }} />)}</div><Typography as="span" tone="muted" variant="memoryMeta">Голосовое сообщение</Typography></div>
  }
  return <div aria-hidden="true" className="memoly-delete-static-media memoly-delete-static-video" style={{ aspectRatio: videoPosterAspectRatio(attachment.width, attachment.height) }}><WebpIcon decorative name="play" size={24} state="white" /></div>
}

export function TelegramVideoPoster({ durationMs, frameRatio, posterUrl, posterReady = false, onPosterReady, width, height, onOpen = () => undefined, disabled = false, busy = false }: {
  frameRatio?: number
  durationMs: number | null; posterUrl: string | null; width: number | null; height: number | null
  onOpen?: () => void; onPosterReady?: (url: string | null) => void; posterReady?: boolean; disabled?: boolean; busy?: boolean
}) {
  const aspectRatio = frameRatio ?? videoPosterAspectRatio(width, height)
  return <button aria-label="Смотреть видео в Telegram" className="relative isolate block w-full overflow-hidden bg-muted text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-60" data-seen-ready={posterReady} disabled={disabled} onClick={onOpen} style={{ aspectRatio }} type="button">
    {posterUrl
      ? <img alt="Кадр видео" className="size-full object-contain" data-slot="telegram-video-poster" onError={() => onPosterReady?.(null)} onLoad={(event) => { const image = event.currentTarget; void image.decode().then(() => onPosterReady?.(posterUrl)).catch(() => onPosterReady?.(null)) }} src={posterUrl} />
      : <span className="absolute inset-0 flex items-center justify-center"><Typography as="span" tone="muted" variant="memoryBody">Видео</Typography></span>}
    <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center" data-slot="telegram-video-play-control">
      {busy
        ? <Typography as="span" className="rounded-full bg-black/65 px-4 py-2 text-white shadow-sm backdrop-blur-[1px]" variant="memoryMeta">Открываем видео…</Typography>
        : <span className="flex size-14 items-center justify-center rounded-full bg-black/65 shadow-sm backdrop-blur-[1px]"><WebpIcon decorative name="play" size={24} state="white" /></span>}
    </span>
    <Typography as="span" className="pointer-events-none absolute bottom-3 right-3 z-20 rounded bg-black/70 px-2 py-1 text-white" variant="memoryMeta">{formatDuration(durationMs)}</Typography>
  </button>
}

function MaxVideo({ attachment, autoplay = false, feedPreview, fullscreen, hostBridge, transport }: {
  attachment: Extract<MemoryAttachment, { source: 'max' }>
  autoplay?: boolean
  feedPreview: boolean
  fullscreen?: boolean
  hostBridge: HostBridge
  transport: AuthenticatedTransport
}) {
  const root = useRef<HTMLDivElement | null>(null)
  const [nearViewport, setNearViewport] = useState(false)
  const [readinessClock, setReadinessClock] = useState(() => Date.now())
  const { accountId, membershipEpoch } = useContext(VideoQueryScope)
  const queryClient = useQueryClient()
  const readinessPath = maxVideoReadinessPath(attachment.playbackPath)
  const posterReadinessPath = maxVideoPosterReadinessPath(attachment.playbackPath)
  const posterReadinessKey = [...feedQueryKeys.all, 'max-video-poster-readiness', accountId, membershipEpoch, posterReadinessPath] as const
  const posterReadiness = useQuery({
    queryKey: posterReadinessKey,
    queryFn: ({ signal }) => withMaxVideoReadinessSlot(signal, () => transport.request(posterReadinessPath!, maxVideoPosterReadinessSchema, { signal })),
    enabled: nearViewport && Boolean(posterReadinessPath) && attachment.posterState === 'pending',
    ...maxVideoPosterReadinessCache(queryClient.getQueryData<MaxVideoPosterReadiness>(posterReadinessKey)),
    refetchInterval: (query) => maxVideoPosterReadinessInterval(query.state),
    refetchIntervalInBackground: false,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  })
  const posterPath = attachment.posterState === undefined
    ? maxVideoPosterPath(attachment.playbackPath)
    : attachment.posterState === 'ready' ? attachment.posterPath ?? null
      : posterReadiness.data?.state === 'ready' ? posterReadiness.data.posterPath : null
  const posterUrl = useFeedVideoPosterUrl(posterPath, transport, nearViewport, feedPreview)
  const readinessKey = [...feedQueryKeys.all, 'max-video-readiness', accountId, membershipEpoch, readinessPath] as const
  const cachedReadiness = queryClient.getQueryState<MaxVideoReadiness>(readinessKey)
  const checkInterval = cachedReadiness ? maxVideoReadinessInterval(cachedReadiness) : 0
  const nextCheckAt = checkInterval === false ? null : Math.max(cachedReadiness?.dataUpdatedAt ?? 0, cachedReadiness?.errorUpdatedAt ?? 0) + checkInterval
  useEffect(() => {
    const element = root.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setNearViewport(Boolean(entry?.isIntersecting)), { rootMargin: '600px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!nearViewport || nextCheckAt === null || nextCheckAt <= readinessClock) return
    const timer = window.setTimeout(() => setReadinessClock(Date.now()), Math.max(0, nextCheckAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [nearViewport, nextCheckAt, readinessClock])
  const readiness = useQuery({
    queryKey: readinessKey,
    queryFn: ({ signal }) => withMaxVideoReadinessSlot(signal, () => transport.request(readinessPath!, maxVideoReadinessSchema, { signal })),
    enabled: nearViewport && Boolean(readinessPath) && nextCheckAt !== null && nextCheckAt <= readinessClock,
    ...maxVideoReadinessCache(cachedReadiness?.data),
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  })
  const readinessState = !readinessPath ? 'unknown' : readiness.data?.state ?? (readiness.isError ? 'check-error' : 'checking')
  const [sourceRequested, setSourceRequested] = useState(autoplay)
  const source = useMaxVideoSource(readinessState === 'ready' ? attachment.playbackPath : null, sourceRequested)
  const frameRatio = useMediaFrameRatio(attachment.id, [attachment])
  return <div className="memoly-max-video-readiness" ref={root}><MaxVideoPreview autoplay={autoplay} durationMs={attachment.durationMs} frameRatio={frameRatio} fullscreen={fullscreen} height={attachment.height} onCheckReadiness={readinessPath ? () => void readiness.refetch() : undefined} onOpen={() => hostBridge.openBot()} onReleaseSource={() => setSourceRequested(false)} onRequestSource={() => { if (source.resolved) source.retry(); setSourceRequested(true) }} onRetry={readinessState === 'ready' ? source.retry : undefined} poster={posterUrl ?? undefined} readinessState={readinessState} sourceStatus={readinessState === 'ready' ? source.status : 'loading'} src={readinessState === 'ready' && sourceRequested ? source.url : null} width={attachment.width} /></div>
}

type MaxVideoPreviewProps = {
  autoplay?: boolean
  durationMs: number | null
  frameRatio?: number
  fullscreen?: boolean
  height: number | null
  onOpen: () => void
  onCheckReadiness?: () => void
  onRetry?: () => void
  onRequestSource?: () => void
  onReleaseSource?: () => void
  poster?: string
  readinessState?: MaxVideoReadiness['state'] | 'checking' | 'check-error'
  sourceStatus?: 'loading' | 'ready' | 'error'
  src: string | null
  width: number | null
}

export function MaxVideoPreview(props: MaxVideoPreviewProps) {
  return <MaxVideoPreviewContent {...props} />
}

function MaxVideoPreviewContent({ autoplay = false, durationMs, frameRatio, fullscreen = false, height, onCheckReadiness, onOpen, onReleaseSource, onRequestSource, onRetry, poster, readinessState, sourceStatus, src, width }: MaxVideoPreviewProps) {
  const video = useRef<HTMLVideoElement | null>(null)
  const stage = useRef<HTMLDivElement | null>(null)
  const [sourceRequested, setSourceRequested] = useState(autoplay || Boolean(src))
  const clearPlayback = useRef<() => void>(() => undefined)
  const pendingPlay = useRef(false)
  const [started, setStarted] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(durationMs ? durationMs / 1_000 : 0)
  const [failed, setFailed] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)
  const [decodedPosterUrl, setDecodedPosterUrl] = useState<string | null>(null)
  const [mediaErrorCode, setMediaErrorCode] = useState(0)
  const loadedSource = useRef<string | null>(null)
  const autoplayIntentConsumed = useRef(false)
  const onReleaseSourceRef = useRef(onReleaseSource)
  useEffect(() => { onReleaseSourceRef.current = onReleaseSource }, [onReleaseSource])
  const stopVideo = useCallback(() => {
    clearPlayback.current()
    pendingPlay.current = false
    setSourceRequested(false)
    onReleaseSourceRef.current?.()
    setStarted(false); setPlaying(false); setCurrent(0)
    setFailed(false); setPreviewReady(false); setMediaErrorCode(0)
    loadedSource.current = null
    if (video.current) releaseVideoSource(video.current)
  }, [])
  const playback = usePlaybackRegistration(`max-video:${src ?? 'missing'}`, video, stopVideo)
  useEffect(() => { clearPlayback.current = playback.clear }, [playback.clear])
  const activate = playback.activate
  const sourceFailed = sourceStatus === 'error'
  const hasDecodedPoster = Boolean(poster && decodedPosterUrl === poster)
  const viewerState = readinessState === 'processing' || readinessState === 'unknown' || readinessState === 'unavailable' || readinessState === 'checking' || readinessState === 'check-error'
    ? readinessState
    : sourceFailed || failed ? 'error' : src ? 'ready' : sourceRequested ? 'loading' : 'ready'
  const frameStyle = videoFrameStyle(width, height, fullscreen, frameRatio)
  useEffect(() => {
    const element = video.current
    if (!sourceRequested || !element || !src) return
    loadedSource.current = loadMaxVideoSourceOnce(element, src, loadedSource.current)
  }, [src, sourceRequested])
  useVideoViewportLifecycle(stage, video, fullscreen, sourceRequested, stopVideo)
  useEffect(() => {
    if (!autoplay || autoplayIntentConsumed.current) return
    autoplayIntentConsumed.current = true
    pendingPlay.current = true
    activate()
  }, [autoplay, activate])
  useEffect(() => {
    if (!pendingPlay.current || !src) return
    const element = video.current
    if (!element) return
    pendingPlay.current = false
    void element.play().catch(() => { if (!element.paused) return; setFailed(false); setPlaying(false) })
  }, [src])
  return <div aria-label="Видео" className="ml-media-slot memoly-video-viewer-v2 w-full" data-seen-ready={mediaCardSeenReady({ kind: 'video', viewerState: viewerState === 'ready' || viewerState === 'error' ? viewerState : 'loading', previewReady: previewReady || decodedPosterUrl === poster })} data-video-started={started} data-video-viewer-state={viewerState}>
    <div className="relative isolate max-h-[75dvh] w-full overflow-hidden memoly-video-viewer-v2-frame" data-media-error-code={mediaErrorCode} data-slot="max-video-frame" ref={stage} style={frameStyle}>
      <video aria-label="Предпросмотр видео" className="absolute inset-0 z-10 size-full object-contain" onEnded={(event) => { setCurrent(event.currentTarget.currentTime); setPlaying(false) }} onError={(event) => { if (!sourceRequested) return; const code = event.currentTarget.error?.code; const sanitizedCode = typeof code === 'number' && Number.isInteger(code) && code >= 0 ? code : 0; setMediaErrorCode(sanitizedCode); setFailed(true); setPlaying(false); setPreviewReady(false) }} onLoadedData={() => { if (sourceRequested) setPreviewReady(true) }} onLoadedMetadata={(event) => {
        if (Number.isFinite(event.currentTarget.duration) && event.currentTarget.duration > 0) setDuration(event.currentTarget.duration)
        const element = event.currentTarget
        const seekableEnd = element.seekable.length > 0 ? element.seekable.end(element.seekable.length - 1) : 0
        if (started && ((Number.isFinite(element.duration) && element.duration > 0.001) || seekableEnd > 0.001)) {
          try { element.currentTime = 0.001 } catch { /* Some WebViews reject a seek before the first frame is buffered. */ }
        }
      }} onPause={(event) => { setCurrent(event.currentTarget.currentTime); setPlaying(false) }} onPlay={(event) => { if (!sourceRequested) { event.currentTarget.pause(); releaseVideoSource(event.currentTarget); return }; activate(); setStarted(true); setPlaying(true) }} onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)} poster={started ? undefined : poster} preload="none" playsInline ref={video} />
      {!started && !failed && !sourceFailed && readinessState !== 'processing' && readinessState !== 'unknown' && readinessState !== 'unavailable' && readinessState !== 'check-error' ? <button aria-label="Смотреть видео" className="absolute inset-0 z-20 flex items-center justify-center outline-none focus-visible:ring-3 focus-visible:ring-ring/50" data-slot="max-video-play" disabled={!src && !onRequestSource} onClickCapture={(event) => { event.stopPropagation(); void (async () => {
        const element = video.current
        if (!element) return
        if (src && loadedSource.current === src && element.src) {
          pendingPlay.current = false
          activate()
          try { await element.play() } catch (error) { if ((error as Error)?.name !== 'NotAllowedError' && (error as Error)?.name !== 'AbortError') setFailed(true) }
          return
        }
        activate()
        pendingPlay.current = true
        setSourceRequested(true)
        onRequestSource?.()
        if (!src) return
        try { await element.play() } catch (error) { if ((error as Error)?.name !== 'NotAllowedError' && (error as Error)?.name !== 'AbortError') setFailed(true) }
      })() }} type="button">
        <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-full bg-black/65 shadow-sm backdrop-blur-[1px]"><WebpIcon decorative name="play" size={24} state="white" /></span>
      </button> : null}
      {viewerState !== 'ready' && !hasDecodedPoster ? <div aria-hidden="true" className="memoly-video-viewer-v2-placeholder"><WebpIcon decorative name="video" size={48} /></div> : null}
      {!started && poster && !previewReady ? <img alt="Кадр видео" className="pointer-events-none absolute inset-0 z-0 size-full object-contain" onLoad={(event) => {
        const image = event.currentTarget
        void image.decode().then(() => { setDecodedPosterUrl(poster) }).catch(() => undefined)
      }} src={poster} /> : null}
      {!started ? <Typography as="span" className="pointer-events-none absolute bottom-3 right-3 z-20 rounded bg-black/70 px-2 py-1 text-white" variant="memoryMeta">{formatDuration(durationMs)}</Typography> : null}
      {started && viewerState === 'ready' ? <VideoPlaybackControls available={Boolean(src)} current={current} duration={duration} onSeek={(position) => { if (video.current) video.current.currentTime = position; setCurrent(position) }} onToggle={() => void (async () => { const element = video.current; if (!element) return; if (element.paused) { try { await element.play() } catch { setFailed(true) } } else element.pause() })()} playing={playing} stageRef={stage} videoRef={video} /> : null}
    </div>
    {viewerState === 'loading' || viewerState === 'checking' || viewerState === 'processing' || viewerState === 'unknown' || viewerState === 'check-error' ? <div className="memoly-video-viewer-v2-status" role="status">{viewerState !== 'unknown' && viewerState !== 'check-error' ? <span className="memoly-video-viewer-v2-spinner" aria-hidden="true" /> : null}<Typography as="span" variant="memoryMeta">{viewerState === 'processing' ? 'Видео обрабатывается…' : viewerState === 'unknown' ? 'Готовность видео пока неизвестна' : viewerState === 'check-error' ? 'Не удалось проверить готовность видео' : viewerState === 'checking' ? 'Проверяем готовность видео…' : 'Загружаем видео…'}</Typography></div> : null}
    {viewerState === 'unavailable' ? <div className="memoly-video-viewer-v2-error" role="alert"><Typography as="strong" variant="memoryBodyMedium">Видео недоступно</Typography></div> : null}
    {viewerState === 'error' ? <div className="memoly-video-viewer-v2-error" role="alert"><Typography as="strong" variant="memoryBodyMedium">Не удалось загрузить видео</Typography><Typography as="span" variant="memoryMeta">Попробуйте открыть оригинал в MAX.</Typography></div> : null}
    {(viewerState === 'processing' || viewerState === 'unknown' || viewerState === 'check-error') && onCheckReadiness ? <Button className="memoly-video-viewer-v2-retry" onClick={onCheckReadiness} type="button">Проверить готовность</Button> : null}
    {viewerState === 'error' && (onRetry || src) ? <Button className="memoly-video-viewer-v2-retry" onClick={() => { setPreviewReady(false); if (sourceFailed) onRetry?.(); else { setFailed(false); video.current?.load() } }} type="button">Повторить</Button> : null}
    {viewerState === 'error' || viewerState === 'unavailable' ? <Button className="memoly-video-viewer-v2-open" onClickCapture={(event) => { event.stopPropagation(); onOpen() }} type="button" variant="outline">Открыть в MAX</Button> : null}
  </div>
}

function useMaxVideoSource(path: string | null, enabled = true) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ path: string | null; status: 'loading' | 'ready' | 'error'; url: string | null }>({ path: null, status: 'loading', url: null })
  useEffect(() => {
    let cancelled = false
    if (!path || !enabled) return () => { cancelled = true }
    const controller = new AbortController()
    void privateMediaSource(path, controller.signal).then((url) => {
      if (!cancelled) setState({ path, status: url ? 'ready' : 'error', url })
    }).catch((error) => {
      if (!cancelled && (error as Error)?.name !== 'AbortError') setState({ path, status: 'error', url: null })
    })
    return () => { cancelled = true; controller.abort() }
  }, [path, attempt, enabled])
  const current = !path ? { path, status: 'error' as const, url: null } : !enabled ? { path, status: 'loading' as const, url: null } : state.path === path ? state : { path, status: 'loading' as const, url: null }
  return { ...current, resolved: state.path === path, retry: () => { setState({ path: null, status: 'loading', url: null }); setAttempt((value) => value + 1) } }
}

function videoPosterAspectRatio(width: number | null, height: number | null) {
  return mediaAspectRatio(width, height) ?? '16 / 9'
}

function videoFrameStyle(width: number | null, height: number | null, fullscreen = false, frameRatio?: number) {
  if (fullscreen) return { width: '100%', height: '100%', maxHeight: '100%', marginInline: 'auto' }
  return {
    aspectRatio: frameRatio ?? getMediaFrameRatio([{ id: 'video', kind: 'video', width, height }]),
    marginInline: 'auto',
    width: '100%',
  }
}

function mediaAspectRatio(width: number | null, height: number | null) {
  return Number.isFinite(width) && Number.isFinite(height) && width! > 0 && height! > 0
    ? `${width} / ${height}`
    : undefined
}

function PrivateImage({ attachment, borrowedUrl, onOpenPhoto, onUrlChange, interactive = true, transport }: {
  attachment: Extract<MemoryAttachment, { source: 'private_storage' }>
  borrowedUrl?: string
  onOpenPhoto?: (trigger: HTMLElement, photoUrl: string) => void
  onUrlChange?: (attachmentId: string, url: string | null) => void
  interactive?: boolean
  transport: AuthenticatedTransport
}) {
  const path = attachment.displayPath ?? attachment.previewPath
  const surfaceActive = useContext(FeedSurfaceActive)
  const { accountId, familyId, membershipEpoch } = useContext(VideoQueryScope)
  const scopeKey = accountId ? `${accountId}:${familyId}:${membershipEpoch}` : ''
  // A photo that leaves the screen stays decoded in the idle pool of its scope and returns without a reload.
  const ownedUrl = usePrivateObjectUrl(path, transport, surfaceActive && !borrowedUrl, undefined, scopeKey, scopeKey ? 'feed-photo' : undefined)
  const url = borrowedUrl ?? ownedUrl
  const [readyUrl, setReadyUrl] = useState<string | null>(null)
  const notifyUrlChange = useEffectEvent((nextUrl: string | null) => onUrlChange?.(attachment.id, nextUrl))
  useLayoutEffect(() => {
    notifyUrlChange(ownedUrl)
    return () => notifyUrlChange(null)
  }, [attachment.id, ownedUrl])
  if (!url) return <div aria-label="Загрузка фотографии" className="w-full bg-muted" style={{ aspectRatio: mediaAspectRatio(attachment.width, attachment.height) ?? '16 / 9' }} />
  const onImageLoad: React.ReactEventHandler<HTMLImageElement> = (event) => { const loadedImage = event.currentTarget; void loadedImage.decode().then(() => setReadyUrl(url)).catch(() => setReadyUrl(null)) }
  if (!interactive) return <div className="ml-media-button block w-full" data-seen-ready={readyUrl === url}><PhotoImage alt="Воспоминание" height={attachment.height} onError={() => setReadyUrl(null)} onLoad={onImageLoad} src={url} width={attachment.width} /></div>
  return <button aria-label="Открыть фото" className="ml-media-button block w-full" data-seen-ready={readyUrl === url} onClick={(event) => onOpenPhoto?.(event.currentTarget, url)} type="button"><PhotoImage alt="Воспоминание" height={attachment.height} onError={() => setReadyUrl(null)} onLoad={onImageLoad} src={url} width={attachment.width} /></button>
}

export function PhotoImage({ alt, height, onError, onLoad, src, width }: {
  alt: string
  height: number | null
  onError?: React.ReactEventHandler<HTMLImageElement>
  onLoad?: React.ReactEventHandler<HTMLImageElement>
  src: string
  width: number | null
}) {
  return <img alt={alt} className="block h-auto w-full" decoding="async" height={height ?? undefined} onError={onError} onLoad={onLoad} src={src} width={width ?? undefined} />
}

const VOICE_FALLBACK_WAVEFORM = Array.from({ length: 48 }, (_, index) => 0.18 + ((index * 7) % 11) / 20)

function AudioPlayer({ durationMs, path, waveform }: { durationMs: number | null; path: string | null; waveform: number[] | null }) {
  const { url } = usePrivateMediaSource(path)
  const audio = useRef<HTMLAudioElement | null>(null)
  const playbackAttempt = useRef(0)
  const { activate } = usePlaybackRegistration(`audio:${path ?? 'missing'}`, audio)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(() => durationMs ? durationMs / 1_000 : 0)
  useEffect(() => {
    playbackAttempt.current += 1
    return () => { playbackAttempt.current += 1 }
  }, [url])
  const updateDuration = (element: HTMLAudioElement) => { if (Number.isFinite(element.duration) && element.duration >= 0) setDuration(element.duration) }
  const syncCurrent = (element: HTMLAudioElement) => setCurrent(element.currentTime)
  return <div className="ml-audio p-4" data-seen-ready={mediaCardSeenReady({ kind: 'voice', objectUrl: url })}><audio onDurationChange={(e) => updateDuration(e.currentTarget)} onEnded={(e) => { if (!e.currentTarget.ended) return; if (Number.isFinite(e.currentTarget.duration)) setCurrent(e.currentTarget.duration); playbackAttempt.current += 1; setPlaying(false) }} onLoadedMetadata={(e) => updateDuration(e.currentTarget)} onPause={(e) => { if (!e.currentTarget.paused) return; playbackAttempt.current += 1; setPlaying(false) }} onPlay={(e) => { if (e.currentTarget.paused) return; activate(); syncCurrent(e.currentTarget); setPlaying(true) }} onSeeking={(e) => syncCurrent(e.currentTarget)} onTimeUpdate={(e) => syncCurrent(e.currentTarget)} preload="none" ref={audio} src={url ?? undefined} />
    <div className="memoly-voice-player" data-slot="voice-player"><Button aria-label={playing ? 'Приостановить голосовое' : 'Воспроизвести голосовое'} className="memoly-voice-play" disabled={!url} onClick={() => { const element = audio.current; if (!element) return; const attempt = ++playbackAttempt.current; void toggleAudioPlayback(element, () => playbackAttempt.current === attempt, setPlaying) }} type="button"><WebpIcon decorative name={playing ? 'pause' : 'play'} size={24} /></Button><div className="memoly-voice-track"><VoiceSeek current={current} duration={duration} onSeek={(position) => { if (audio.current) audio.current.currentTime = position; setCurrent(position) }} waveform={waveform} /><Typography className="memoly-voice-time" tone="muted" variant="memoryMeta">{seconds(current)} / {roundedSeconds(duration)}</Typography></div></div>
  </div>
}

export function VoiceSeek({ current, duration, onSeek, waveform }: { current: number; duration: number; onSeek: (position: number) => void; waveform: number[] | null }) {
  const peaks = waveform?.length === 48 ? waveform : VOICE_FALLBACK_WAVEFORM
  const progress = voiceWaveformProgress(current, duration)
  return <div className="relative flex h-10 items-center gap-px" data-slot="voice-waveform">
    {peaks.map((peak, index) => {
      const played = isVoiceWaveformPeakPlayed(index, peaks.length, progress)
      return <span aria-hidden="true" className="min-h-1 flex-1 rounded-full" data-waveform-peak="" data-waveform-played={played} key={index} style={{ backgroundColor: played ? 'var(--astryx-accent)' : 'var(--astryx-line)', height: `${Math.max(10, Math.min(100, peak * 100))}%` }} />
    })}
    <div className="absolute inset-0 flex h-11 items-center opacity-0 focus-within:opacity-100"><input aria-label="Позиция голосового сообщения" className="h-11 w-full" max={Number.isFinite(duration) ? duration : 0} min="0" onChange={(event) => onSeek(Number(event.target.value))} step="0.1" type="range" value={current} /></div>
  </div>
}

function PrivateVideo({ attachment, autoplay = false, feedPreview, fullscreen = false, memory, transport }: { attachment: Extract<MemoryAttachment, { source: 'private_storage' }>; autoplay?: boolean; feedPreview: boolean; fullscreen?: boolean; memory: MemoryDto; transport: AuthenticatedTransport }) {
  const frameRatio = useMediaFrameRatio(memory.id, [attachment])
  const { accountId, membershipEpoch } = useContext(VideoQueryScope)
  const rendition = useQuery({
    queryKey: pendingVideoQueryKey(memory.familyId, accountId, membershipEpoch, memory.id),
    queryFn: ({ signal }) => loadMemory(transport, memory.familyId, memory.id, signal),
    enabled: false,
    retry: false,
  })
  const currentAttachment = rendition.data?.id === memory.id && rendition.data.familyId === memory.familyId
    ? rendition.data.attachments.find((item) => item.id === attachment.id)
    : undefined
  const privateVideoUpdate = currentAttachment?.source === 'private_storage' && currentAttachment.kind === 'video' ? currentAttachment : undefined
  const posterArrived = !attachment.previewPath && !attachment.displayPath && Boolean(privateVideoUpdate?.previewPath || privateVideoUpdate?.displayPath)
  const renditionFinished = attachment.renditionStatus === 'pending' && privateVideoUpdate?.renditionStatus !== undefined && privateVideoUpdate.renditionStatus !== 'pending'
  const effective = privateVideoUpdate && (posterArrived || renditionFinished) ? privateVideoUpdate : attachment
  const { playbackPath: path, renditionStatus } = effective
  const playablePath = renditionStatus === 'ready' ? path : null
  const [sourceRequested, setSourceRequested] = useState(autoplay)
  const source = usePrivateMediaSource(playablePath, sourceRequested)
  const url = source.url
  const posterPath = effective.displayPath ?? effective.previewPath
  const video = useRef<HTMLVideoElement | null>(null)
  const stage = useRef<HTMLDivElement | null>(null)
  const [nearViewport, setNearViewport] = useState(false)
  const posterUrl = useFeedVideoPosterUrl(posterPath, transport, nearViewport, feedPreview)
  useEffect(() => {
    const element = stage.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setNearViewport(Boolean(entry?.isIntersecting)), { rootMargin: '600px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const pendingPlay = useRef(false)
  const autoplayIntentConsumed = useRef(false)
  const clearPlayback = useRef<() => void>(() => undefined)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(effective.durationMs ? effective.durationMs / 1_000 : 0)
  const [failed, setFailed] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)
  const [started, setStarted] = useState(false)
  const stopVideo = useCallback(() => {
    clearPlayback.current()
    pendingPlay.current = false
    setSourceRequested(false); setStarted(false); setPlaying(false); setCurrent(0)
    setFailed(false); setPreviewReady(false)
    if (video.current) releaseVideoSource(video.current)
  }, [])
  const playback = usePlaybackRegistration(`video:${path ?? 'missing'}`, video, stopVideo)
  useEffect(() => { clearPlayback.current = playback.clear }, [playback.clear])
  const activate = playback.activate
  const viewerState = renditionStatus === 'pending' ? 'loading' : renditionStatus === 'failed' || failed || (sourceRequested && source.status === 'error') ? 'error' : sourceRequested ? source.status : 'ready'
  useVideoViewportLifecycle(stage, video, fullscreen, sourceRequested, stopVideo)
  useEffect(() => {
    if (!pendingPlay.current || !url) return
    const element = video.current
    if (!element) return
    pendingPlay.current = false
    void element.play().catch(() => { setFailed(false); setPlaying(false) })
  }, [url])
  useEffect(() => {
    if (!autoplay || autoplayIntentConsumed.current) return
    autoplayIntentConsumed.current = true
    pendingPlay.current = true
    activate()
  }, [autoplay, activate])
  return <div className="ml-video-row memoly-private-video-v2" data-seen-ready={mediaCardSeenReady({ kind: 'video', viewerState, previewReady })} data-video-viewer-state={viewerState}><div className="memoly-private-video-v2-frame" data-video-poster-state={posterUrl ? 'ready' : 'pending'} ref={stage} style={videoFrameStyle(attachment.width, attachment.height, fullscreen, frameRatio)}><video aria-label="Видео воспоминания" className="h-full w-full" onEnded={(e) => { setCurrent(e.currentTarget.currentTime); setPlaying(false) }} onError={() => { if (!sourceRequested) return; setFailed(true); setPlaying(false); setPreviewReady(false) }} onLoadedData={() => { if (sourceRequested) setPreviewReady(true) }} onLoadedMetadata={(e) => { if (!sourceRequested) return; setDuration(e.currentTarget.duration) }} onPause={(e) => { setCurrent(e.currentTarget.currentTime); setPlaying(false) }} onPlay={(e) => { if (!sourceRequested) { e.currentTarget.pause(); releaseVideoSource(e.currentTarget); return }; setFailed(false); setStarted(true); activate(); setPlaying(true) }} onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)} playsInline poster={started ? undefined : posterUrl ?? undefined} preload="none" ref={video} src={url ?? undefined} />
    {!started ? <div aria-hidden="true" className="memoly-private-video-v2-poster" data-slot="private-video-poster">{posterUrl ? <img alt="" className="size-full object-contain" src={posterUrl} /> : null}</div> : null}
    {!started && viewerState !== 'error' ? <button aria-label="Воспроизвести видео" className="memoly-private-video-v2-play" disabled={!playablePath} onClickCapture={(event) => { event.stopPropagation(); const element = video.current; if (!element) return; if (url && source.resolved && element.getAttribute('src') === url) { pendingPlay.current = false; activate(); void element.play().catch((error) => { if ((error as Error)?.name !== 'NotAllowedError' && (error as Error)?.name !== 'AbortError') setFailed(true) }); return }; activate(); pendingPlay.current = true; if (source.resolved) source.retry(); setSourceRequested(true); if (url) void element.play().catch((error) => { if ((error as Error)?.name !== 'NotAllowedError' && (error as Error)?.name !== 'AbortError') setFailed(true) }) }} type="button"><WebpIcon decorative name="play" size={24} state="white" /></button> : null}
    {!started ? <Typography as="span" className="memoly-private-video-v2-duration" variant="memoryMeta">{formatDuration(effective.durationMs)}</Typography> : null}
    {viewerState === 'loading' ? <Typography as="p" className="memoly-private-video-v2-state" role="status" variant="memoryMeta">{renditionStatus === 'pending' ? 'Подготавливаем видео…' : 'Загружаем видео…'}</Typography> : null}
    {viewerState === 'error' ? <div className="memoly-private-video-v2-state" role="alert"><Typography as="p" variant="memoryBodyMedium">Не удалось загрузить видео</Typography>{playablePath ? <Button onClick={() => { setFailed(false); source.retry(); video.current?.load() }} type="button">Повторить</Button> : null}</div> : null}
    {started && viewerState !== 'error' ? <VideoPlaybackControls available={Boolean(url)} current={current} duration={duration} onSeek={(position) => { if (video.current) video.current.currentTime = position; setCurrent(position) }} onToggle={() => void (async () => { const element = video.current; if (!element) return; if (element.paused) { try { await element.play() } catch { setFailed(true) } } else element.pause() })()} playing={playing} stageRef={stage} videoRef={video} /> : null}</div>
    {renditionStatus === 'pending' ? <div className="memoly-private-video-v2-readiness"><Button disabled={rendition.isFetching} onClick={() => void rendition.refetch()} type="button" variant="outline">{rendition.isFetching ? 'Проверяем…' : 'Проверить готовность'}</Button>{rendition.isError ? <Typography as="p" role="alert" variant="memoryMeta">Не удалось проверить видео. Попробуйте ещё раз.</Typography> : null}</div> : null}
  </div>
}

function MemoryDetail({ familyTimezone, hostBridge, memory, onClose, onOpenPhoto, registerSeenContent, returnFocusRef, transport }: { familyTimezone: string; hostBridge: HostBridge; memory: MemoryDto; onClose: () => void; onOpenPhoto: (index: number, trigger: HTMLElement, photoUrl: string) => void; registerSeenContent?: (memoryId: string, layer: 'feed' | 'detail' | 'fullscreen') => (element: HTMLElement | null) => void; returnFocusRef: RefObject<HTMLElement | null>; transport: AuthenticatedTransport }) {
  return <DialogPrimitive.Root onOpenChange={(open) => { if (!open) onClose() }} open>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
      <DialogPrimitive.Content
        className="fixed inset-0 z-50 flex items-end p-3 outline-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus({ preventScroll: true })
        }}
      >
        <section className="memoly-detail-surface max-h-[90dvh] w-full overflow-y-auto rounded-[var(--radius-card)] bg-card p-5" data-memoly-feed>
          <div className="flex justify-between gap-3">
            <DialogPrimitive.Title asChild><Typography as="h2" variant="memoryHero">Воспоминание</Typography></DialogPrimitive.Title>
            <Button onClick={onClose} type="button">Закрыть</Button>
          </div>
          <DialogPrimitive.Description asChild><Typography className="mt-2" tone="muted" variant="memoryMeta">{dateTimeLabel(memory.occurredAt, familyTimezone)}</Typography></DialogPrimitive.Description>
          {memory.attachments.map((item, index) => <div className="mt-4" key={item.id} ref={index === 0 ? registerSeenContent?.(memory.id, 'detail') : undefined}><Attachment attachment={item} hostBridge={hostBridge} memory={memory} onOpenPhoto={(trigger, photoUrl) => onOpenPhoto(index, trigger, photoUrl)} transport={transport} /></div>)}
          {memory.body ? <div data-seen-ready={memory.kind === 'note' && memory.body.trim().length > 0 ? 'true' : undefined} ref={memory.attachments.length === 0 ? registerSeenContent?.(memory.id, 'detail') : undefined}><Typography className="mt-4 whitespace-pre-wrap" variant="memoryBody">{memory.body}</Typography></div> : null}
        </section>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
}

function usePrivateObjectUrl(path: string | null, transport?: AuthenticatedTransport, enabled = true, onSettled?: () => void, scopeKey = '', poolMode?: 'feed-photo') {
  const auth = useContext(AuthContext)
  const mediaTransport = transport ?? auth?.transport
  return usePrivateImageResource(auth?.user?.id ?? '', path, mediaTransport, enabled && Boolean(mediaTransport), onSettled, scopeKey, poolMode).url
}

function useFeedVideoPosterUrl(path: string | null, transport: AuthenticatedTransport, nearViewport: boolean, feedPreview: boolean) {
  const auth = useContext(AuthContext)
  const { accountId, familyId, membershipEpoch } = useContext(VideoQueryScope)
  const userId = auth?.user?.id ?? ''
  const reuse = feedPreview && userId === accountId && membershipEpoch > 0 &&
    path?.startsWith(`/api/v1/families/${encodeURIComponent(familyId)}/media/`)
  return usePrivateImageResource(userId, path, transport, nearViewport, undefined, reuse ? String(membershipEpoch) : '', reuse ? 'feed-poster' : undefined).url
}

function usePrivateMediaSource(path: string | null, enabled = true) {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ path: string; status: 'ready' | 'error'; url: string | null } | null>(null)
  useEffect(() => {
    let cancelled = false
    if (!path || !enabled) return
    const controller = new AbortController()
    void privateMediaSource(path, controller.signal).then((source) => { if (!cancelled) setLoaded({ path, status: source ? 'ready' : 'error', url: source }) }).catch((error) => { if (!cancelled && (error as Error)?.name !== 'AbortError') setLoaded({ path, status: 'error', url: null }) })
    return () => { cancelled = true; controller.abort() }
  }, [path, attempt, enabled])
  const current = !path ? { status: 'error' as const, url: null } : !enabled ? { status: 'loading' as const, url: null } : loaded?.path === path ? loaded : { status: 'loading' as const, url: null }
  return { ...current, resolved: loaded?.path === path, retry: () => { setLoaded(null); setAttempt((value) => value + 1) } }
}

function dateTimeLabel(value: string, timezone: string) { return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short', timeZone: timezone }).format(new Date(value)) }
function dayLabel(value: string, timezone: string) {
  const formatter = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: timezone })
  const calendar = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: timezone })
  const calendarDay = (date: Date) => {
    const parts = Object.fromEntries(calendar.formatToParts(date).map(({ type, value: part }) => [type, Number(part)]))
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!) / 86_400_000
  }
  const occurred = new Date(value)
  const daysAgo = calendarDay(new Date()) - calendarDay(occurred)
  if (daysAgo === 0) return 'Сегодня'
  if (daysAgo === 1) return 'Вчера'
  return formatter.format(occurred)
}
function timeLabel(value: string, timezone: string) { return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(new Date(value)) }
function initials(name: string) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '•' }
function seconds(value: number) { return Number.isFinite(value) ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}` : '0:00' }
function roundedSeconds(value: number) { return Number.isFinite(value) ? seconds(Math.round(value)) : '0:00' }
function formatDuration(value: number | null) { return value ? seconds(value / 1_000) : 'Длительность уточняется' }
