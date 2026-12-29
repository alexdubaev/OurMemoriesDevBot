/* eslint-disable react-refresh/only-export-components -- browser fixture */
import '../src/production.css'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AuthContext, type AuthContextValue } from '@/features/auth'
import { ThemeProvider } from '@/features/theme'
import { CinemaAccentPicker } from '@/features/theme/CinemaAccentPicker'
import { DiagnosticsReportAction } from '@/platform/diagnostics/DiagnosticsReportAction'
import type { AuthenticatedTransport } from '@/platform/api'

const transport: AuthenticatedTransport = {
  async request(path, schema, options) {
    const response = await fetch(path, {
      method: options?.method,
      body: JSON.stringify(options?.body),
      signal: options?.signal,
    })
    if (!response.ok) throw new Error('test server unavailable')
    return schema.parse(await response.json())
  },
  raw: () => { throw new Error('unexpected raw request') },
}

function Fixture() {
  const [account, setAccount] = useState('owner')
  const id = account === 'other' ? '22222222-2222-4222-8222-222222222222' : '11111111-1111-4111-8111-111111111111'
  const auth = {
    user: account === 'guest' ? null : { id, theme: 'rose' },
    isBootstrapping: account === 'pending',
    sessionError: account === 'error' ? new Error('test authorization error') : null,
    isAuthenticated: account !== 'guest',
    transport,
  } as AuthContextValue
  return <AuthContext.Provider value={auth}><ThemeProvider>
    {['owner', 'other', 'guest', 'pending', 'error'].map((name) =>
      <button key={name} onClick={() => setAccount(name)} type="button">{name}</button>)}
    <CinemaAccentPicker />
    <DiagnosticsReportAction />
  </ThemeProvider></AuthContext.Provider>
}

createRoot(document.getElementById('root')!).render(<Fixture />)
