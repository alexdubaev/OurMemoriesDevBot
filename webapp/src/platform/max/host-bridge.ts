import type {
  InviteLaunch,
  HostBridge,
  TelegramHostMetadata,
  TelegramInsets,
} from '../host-bridge'
import { isSafeExternalLink } from '../external-link'
import { createMaxInviteLink } from '../max-invite-link'

type MaxWebApp = {
  initData?: unknown
  initDataUnsafe?: { start_param?: unknown }
  version?: unknown
  platform?: unknown
  colorScheme?: unknown
  safeAreaInset?: unknown
  contentSafeAreaInset?: unknown
  ready?: unknown
  close?: unknown
  openLink?: unknown
  openMaxLink?: unknown
  enableClosingConfirmation?: unknown
  BackButton?: unknown
}

type MaxBackButton = {
  show?: unknown
  hide?: unknown
  onClick?: unknown
  offClick?: unknown
}

type BrowserHost = {
  WebApp?: unknown
  history?: { back?: unknown }
  location?: { pathname?: unknown; search?: unknown; origin?: unknown }
}

export type MaxHostBridgeOptions = { maxBotUsername?: string }

export type MaxInviteLaunch = InviteLaunch

export type MaxRuntimeDiagnostic = {
  hostDetected: boolean
  webAppPresent: boolean
  initDataPresent: boolean
  signedStartParamPresent: boolean
  signedStartParamValue: string | null
  initDataUnsafePresent: boolean
  unsafeStartParamPresent: boolean
  unsafeStartParamValue: string | null
  webAppStartParamPresent: boolean
  webAppStartParamValue: string | null
  locationPathname: string
  locationQueryKeys: string[]
  resolvedStartParam: string | null
  isMaxVideoUploadAcceptanceLaunch: boolean
}

const zeroInsets: TelegramInsets = { top: 0, right: 0, bottom: 0, left: 0 }
const configuredClosingConfirmation = new WeakSet<object>()

export function createMaxHostBridge(host: unknown, options: MaxHostBridgeOptions = {}): HostBridge {
  const browserHost = isRecord(host) ? host as BrowserHost : null
  const webApp = isRecord(browserHost?.WebApp) ? browserHost.WebApp as MaxWebApp : null
  const backButton = isRecord(webApp?.BackButton) ? webApp.BackButton as MaxBackButton : null
  const available = isMeaningfulMaxWebApp(host)
  const backHandlers: Array<{ handler: () => void }> = []
  let nativeBackHandlerAttached = false
  const nativeBackHandler = () => backHandlers.at(-1)?.handler()
  const supportsBackButton = backButton !== null
    && typeof backButton.show === 'function'
    && typeof backButton.hide === 'function'
    && typeof backButton.onClick === 'function'
    && typeof backButton.offClick === 'function'

  return {
    kind: 'max',
    isAvailable: available,
    initData: () => rawInitData(webApp),
    rawAuthData: () => rawInitData(webApp),
    inviteLaunch: () => resolveMaxInviteLaunch(webApp, browserHost?.location),
    inviteToken: () => {
      const launch = resolveMaxInviteLaunch(webApp, browserHost?.location)
      return launch.kind === 'valid' ? launch.token : null
    },
    inviteLink: (rawToken) => createMaxInviteLink(rawToken, options.maxBotUsername),
    metadata: (): TelegramHostMetadata | null => {
      if (!webApp) return null
      return {
        version: stringValue(webApp.version),
        platform: stringValue(webApp.platform),
        colorScheme: webApp.colorScheme === 'dark' ? 'dark' : 'light',
        safeAreaInset: insets(webApp.safeAreaInset),
        contentSafeAreaInset: insets(webApp.contentSafeAreaInset),
      }
    },
    ready: () => {
      configureClosingConfirmation(webApp)
      if (typeof webApp?.ready === 'function') webApp.ready()
    },
    close: () => {
      if (typeof webApp?.close === 'function') webApp.close()
    },
    back: () => {
      if (typeof browserHost?.history?.back === 'function') browserHost.history.back()
    },
    onBack: (handler) => {
      if (!supportsBackButton || !backButton) return () => undefined
      if (!nativeBackHandlerAttached) {
        try {
          ;(backButton.onClick as (callback: () => void) => void).call(backButton, nativeBackHandler)
          nativeBackHandlerAttached = true
        } catch {
          return () => undefined
        }
      }

      const subscription = { handler }
      backHandlers.push(subscription)
      if (backHandlers.length === 1) {
        try { (backButton.show as () => void).call(backButton) } catch { /* Optional host UI method. */ }
      }

      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        const index = backHandlers.indexOf(subscription)
        if (index < 0) return
        backHandlers.splice(index, 1)
        if (backHandlers.length !== 0) return
        try {
          (backButton.offClick as (callback: () => void) => void).call(backButton, nativeBackHandler)
          nativeBackHandlerAttached = false
        } catch {
          // Retain the attached-state flag so a later subscription never adds a duplicate listener.
        }
        try { (backButton.hide as () => void).call(backButton) } catch { /* Optional host UI method. */ }
      }
    },
    openBot: () => {
      // Direct bot navigation is supported by MAX openLink. openMaxLink is reserved for
      // mini-app startapp links and must not receive an arbitrary direct-chat URL.
      if (!webApp || !isValidMaxBotUsername(options.maxBotUsername) || typeof webApp.openLink !== 'function') return
      webApp.openLink.call(webApp, `https://max.ru/${options.maxBotUsername}`)
    },
    openExternalUrl: (url: string) => {
      if (!webApp || typeof webApp.openLink !== 'function' || !isOwnHttpsUrl(url, browserHost?.location?.origin)) return false
      try {
        webApp.openLink.call(webApp, url)
        return true
      } catch {
        return false
      }
    },
    openExternalLink: (url: string) => {
      if (!webApp || typeof webApp.openLink !== 'function' || !isSafeExternalLink(url)) return false
      try {
        webApp.openLink.call(webApp, url)
        return true
      } catch {
        return false
      }
    },
    openTelegramVideo: () => false,
    openInvite: () => undefined,
    getInsets: () => normalizedInsets(webApp),
  }
}

function configureClosingConfirmation(webApp: MaxWebApp | null) {
  if (!webApp || configuredClosingConfirmation.has(webApp)) return
  // Mark first so a throwing host method cannot be retried on every ready()/mount.
  configuredClosingConfirmation.add(webApp)
  try {
    if (typeof webApp.enableClosingConfirmation === 'function') {
      webApp.enableClosingConfirmation.call(webApp)
    }
  } catch {
    // This optional one-way host request must not prevent normal bridge startup.
  }
}

/** A raw initData string alone is not enough to identify MAX; require a documented surface too. */
export function isMeaningfulMaxWebApp(host: unknown): boolean {
  if (!isRecord(host) || !isRecord(host.WebApp)) return false
  const webApp = host.WebApp
  const raw = webApp.initData
  if (typeof raw !== 'string' || raw.trim().length === 0) return false

  return typeof webApp.ready === 'function'
    || typeof webApp.close === 'function'
    || typeof webApp.version === 'string'
    || typeof webApp.platform === 'string'
    || typeof webApp.colorScheme === 'string'
}

/** Resolves invite intent from supported launch carriers without treating hints as identity data. */
export function readMaxInviteLaunch(host: unknown): MaxInviteLaunch {
  const browserHost = isRecord(host) ? host as BrowserHost : null
  const webApp = isRecord(browserHost?.WebApp) ? browserHost.WebApp as MaxWebApp : null
  return resolveMaxInviteLaunch(webApp, browserHost?.location)
}

function resolveMaxInviteLaunch(webApp: MaxWebApp | null, location: BrowserHost['location']): MaxInviteLaunch {
  const search = location?.search
  const carriers = [
    startParamResult(rawInitData(webApp)),
    unsafeStartParamResult(webApp),
    queryStartParamResult(search, 'WebAppStartParam'),
    queryStartParamResult(search, 'startapp'),
  ]
  for (let index = 0; index < carriers.length; index += 1) {
    const carrier = carriers[index]!
    if (!carrier.present) continue
    const launch = inviteLaunchFromCarrier(carrier)
    if (launch.kind !== 'none') return launch
    if (carrier.value !== null && carrier.value !== '') return launch

    const lowerInviteHint = carriers.slice(index + 1).some((lower) => lower.present && hasInviteIntent(lower))
    return lowerInviteHint ? { kind: 'invalid' } : launch
  }
  return { kind: 'none' }
}

/** The direct video composer is intentionally reachable only from the acceptance launch. */
export function isMaxVideoUploadAcceptanceLaunch(host: unknown): boolean {
  if (!isMeaningfulMaxWebApp(host)) return false
  const browserHost = isRecord(host) ? host as BrowserHost : null
  const webApp = isRecord(browserHost?.WebApp) ? browserHost.WebApp as MaxWebApp : null
  const signed = startParamResult(rawInitData(webApp))
  if (signed.present) return signed.value === 'max-video-upload-acceptance'

  const unsafe = unsafeStartParamResult(webApp)
  if (unsafe.present) return unsafe.value === 'max-video-upload-acceptance'

  const documented = queryStartParamResult(browserHost?.location?.search, 'WebAppStartParam')
  return documented.present && documented.value === 'max-video-upload-acceptance'
}

/** Returns an on-screen-only snapshot of safe MAX launch diagnostics. */
export function readMaxRuntimeDiagnostic(host: unknown): MaxRuntimeDiagnostic {
  const browserHost = isRecord(host) ? host as BrowserHost : null
  const webAppPresent = isRecord(browserHost?.WebApp)
  const webApp = webAppPresent ? browserHost?.WebApp as MaxWebApp : null
  const raw = rawInitData(webApp)
  const signed = startParamResult(raw)
  const unsafe = unsafeStartParamResult(webApp)
  const documented = queryStartParamResult(browserHost?.location?.search, 'WebAppStartParam')
  const resolved = resolveStartParam(signed, unsafe, documented)

  return {
    hostDetected: isMeaningfulMaxWebApp(host),
    webAppPresent,
    initDataPresent: raw !== null,
    signedStartParamPresent: signed.present,
    signedStartParamValue: redactGuestLink(signed.value),
    initDataUnsafePresent: isRecord(webApp?.initDataUnsafe),
    unsafeStartParamPresent: unsafe.present,
    unsafeStartParamValue: redactGuestLink(unsafe.value),
    webAppStartParamPresent: documented.present,
    webAppStartParamValue: redactGuestLink(documented.value),
    locationPathname: stringValue(browserHost?.location?.pathname),
    locationQueryKeys: queryKeys(browserHost?.location?.search),
    resolvedStartParam: redactGuestLink(resolved),
    isMaxVideoUploadAcceptanceLaunch: isMaxVideoUploadAcceptanceLaunch(host),
  }
}

export function isMaxRuntimeDiagnosticLaunch(host: unknown): boolean {
  if (!isMeaningfulMaxWebApp(host)) return false
  const diagnostic = readMaxRuntimeDiagnostic(host)
  if (diagnostic.resolvedStartParam === 'max-start-param-debug') return true
  const browserHost = isRecord(host) ? host as BrowserHost : null
  const internalDebug = queryStartParamResult(browserHost?.location?.search, 'startapp')
  return internalDebug.present && internalDebug.value === 'max-start-param-debug'
}

export function shouldShowMaxRuntimeDiagnostic(hostKind: HostBridge['kind'], host: unknown): boolean {
  return hostKind === 'max' && isMaxRuntimeDiagnosticLaunch(host)
}

/** Returns only the validated browser pairing challenge carried by signed MAX launch data. */
export function maxBrowserLinkChallengeId(host: unknown): string | null {
  if (!isMeaningfulMaxWebApp(host)) return null
  const browserHost = isRecord(host) ? host as BrowserHost : null
  const webApp = isRecord(browserHost?.WebApp) ? browserHost.WebApp as MaxWebApp : null
  const signed = startParamResult(rawInitData(webApp))
  const match = signed.value?.match(/^browser_(\d{24})$/)
  return signed.present && match ? match[1] ?? null : null
}

function redactGuestLink(value: string | null) {
  return value?.startsWith('wish_') ? null : value
}

export function createMaxGiftLink(token: string, username: string | undefined) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) || !isValidMaxBotUsername(username)) return null
  return `https://max.ru/${username}?startapp=wish_${token}`
}

/** A launch hint can select an error screen, but only the authenticated envelope can select a list. */
export function readMaxGiftLaunch(initData: string | null, host: unknown): { token: string | null } | null {
  const signed = queryStartParamResult(initData, 'start_param')
  const browser = isRecord(host) ? host as BrowserHost : null
  const webApp = isRecord(browser?.WebApp) ? browser.WebApp as MaxWebApp : null
  const carriers = [
    signed, unsafeStartParamResult(webApp),
    queryStartParamResult(browser?.location?.search, 'WebAppStartParam'),
    queryStartParamResult(browser?.location?.search, 'startapp'),
  ]
  for (const carrier of carriers) {
    if (carrier.values.some((value) => value.startsWith('wish_'))) {
      return { token: signed.value?.match(/^wish_([A-Za-z0-9_-]{43})$/)?.[1] ?? null }
    }
    if (carrier.value) return null
  }
  return null
}

export function createMaxBrowserLink(startParam: string, username: string | undefined) {
  if (!/^browser_\d{24}$/.test(startParam) || !isValidMaxBotUsername(username)) return null
  return `https://max.ru/${username}?startapp=${encodeURIComponent(startParam)}`
}

function rawInitData(webApp: MaxWebApp | null) {
  return typeof webApp?.initData === 'string' && webApp.initData.length > 0
    ? webApp.initData
    : null
}

function stringValue(value: unknown) {
  return typeof value === 'string' ? value : ''
}

function insets(value: unknown): TelegramInsets {
  if (!isRecord(value)) return zeroInsets
  return {
    top: finiteNumber(value.top),
    right: finiteNumber(value.right),
    bottom: finiteNumber(value.bottom),
    left: finiteNumber(value.left),
  }
}

function normalizedInsets(webApp: MaxWebApp | null): TelegramInsets {
  if (!webApp) return zeroInsets
  const safe = insets(webApp.safeAreaInset)
  const content = insets(webApp.contentSafeAreaInset)
  return {
    top: Math.max(safe.top, content.top),
    right: Math.max(safe.right, content.right),
    bottom: Math.max(safe.bottom, content.bottom),
    left: Math.max(safe.left, content.left),
  }
}

function finiteNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function startParamResult(initData: string | null) {
  if (!initData) return { present: false, value: null as string | null }
  return queryStartParamResult(initData, 'start_param')
}

function unsafeStartParamResult(webApp: MaxWebApp | null) {
  const value = webApp?.initDataUnsafe?.start_param
  return typeof value === 'string'
    ? { present: true, value, values: [value] }
    : { present: false, value: null as string | null, values: [] as string[] }
}

function queryStartParamResult(search: unknown, name: string) {
  if (typeof search !== 'string') return { present: false, value: null as string | null, values: [] as string[] }
  const values = new URLSearchParams(search).getAll(name)
  return { present: values.length > 0, value: values.length === 1 ? values[0] ?? null : null, values }
}

function inviteLaunchFromCarrier(carrier: { present: boolean; value: string | null; values?: string[] }): MaxInviteLaunch {
  if (!carrier.present) return { kind: 'none' }
  const value = carrier.value
  if (!hasInviteIntent(carrier)) return { kind: 'none' }
  if (!value) return { kind: 'invalid' }
  const token = inviteTokenFromStartParam(value)
  return token ? { kind: 'valid', token } : { kind: 'invalid' }
}

function hasInviteIntent(carrier: { value: string | null; values?: string[] }) {
  return carrier.value?.startsWith('invite_')
    || carrier.values?.some((candidate) => candidate.startsWith('invite_')) === true
}

function resolveStartParam(
  signed: { present: boolean; value: string | null },
  unsafe: { present: boolean; value: string | null },
  documented: { present: boolean; value: string | null },
) {
  if (signed.present) return signed.value
  if (unsafe.present) return unsafe.value
  if (documented.present) return documented.value
  return null
}

function queryKeys(search: unknown) {
  if (typeof search !== 'string') return []
  return [...new Set([...new URLSearchParams(search).keys()])]
}

function inviteTokenFromStartParam(startParam: string | null) {
  if (!startParam?.startsWith('invite_')) return null
  const token = startParam.slice('invite_'.length)
  return /^[A-Za-z0-9_-]{32,128}$/.test(token) ? token : null
}

function isValidMaxBotUsername(username: string | undefined) {
  return typeof username === 'string' && /^[A-Za-z0-9_]{5,32}$/.test(username)
}

function isOwnHttpsUrl(value: string, origin: unknown) {
  if (typeof origin !== 'string') return false
  try {
    const expected = new URL(origin)
    const target = new URL(value)
    return expected.protocol === 'https:' && target.protocol === 'https:' && target.origin === expected.origin &&
      !target.username && !target.password
  } catch { return false }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
