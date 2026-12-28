export const MEMOLY_THEMES = ['mint', 'rose', 'sky', 'lavender', 'apricot', 'sand'] as const

export type MemolyTheme = (typeof MEMOLY_THEMES)[number]

export type MemolyThemeConfig = {
  label: string
}

export const MEMOLY_THEME_CONFIG: Record<MemolyTheme, MemolyThemeConfig> = {
  mint: { label: 'Луг' },
  rose: { label: 'Роза' },
  sky: { label: 'Небо' },
  lavender: { label: 'Лаванда' },
  apricot: { label: 'Абрикос' },
  sand: { label: 'Песок' },
}

export function isMemolyTheme(value: string | null | undefined): value is MemolyTheme {
  return value != null && (MEMOLY_THEMES as readonly string[]).includes(value)
}

export function getMemolyThemeConfig(theme: MemolyTheme): MemolyThemeConfig {
  return MEMOLY_THEME_CONFIG[theme]
}
