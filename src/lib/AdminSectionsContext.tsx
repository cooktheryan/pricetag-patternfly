import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useSession } from './session'
import {
  AdminSectionsContext,
  isAdminPath,
  probeAdminCapabilities,
  visibleAdminSections,
} from './adminSections'
import type { AdminCapabilities } from './adminSections'

/**
 * Probes managed admin endpoint availability lazily per super-admin session —
 * only once the user visits `/admin` or expands the Admin sidebar section — and
 * shares the result between `AppShell` and `AdminPage`.
 */
export function AdminSectionsProvider({ children }: { children: ReactNode }) {
  const { who } = useSession()
  const { pathname } = useLocation()
  const isSuperAdmin = who?.isSuperAdmin === true
  const sessionKey = isSuperAdmin
    ? `${who.user}\0${who.impersonating === true}\0${who.real_user}`
    : ''
  const onAdmin = isAdminPath(pathname)

  const [requestedForSession, setRequestedForSession] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [resolved, setResolved] = useState<{
    sessionKey: string
    attempt: number
    capabilities: AdminCapabilities
  } | null>(null)

  const shouldProbe = Boolean(sessionKey) && (onAdmin || requestedForSession === sessionKey)
  const forAttempt =
    resolved?.sessionKey === sessionKey && resolved.attempt === attempt ? resolved : null
  const current = forAttempt?.capabilities ?? null

  useEffect(() => {
    if (!shouldProbe) return
    const controller = new AbortController()
    void probeAdminCapabilities(controller.signal)
      .then((capabilities) => {
        if (!controller.signal.aborted) {
          setResolved({ sessionKey, attempt, capabilities })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResolved({
            sessionKey,
            attempt,
            capabilities: {
              userKeys: 'unknown',
              userQuota: 'unknown',
              modelPricing: 'unknown',
            },
          })
        }
      })
    return () => controller.abort()
  }, [shouldProbe, sessionKey, attempt])

  const ensureProbed = useCallback(() => {
    if (sessionKey) setRequestedForSession(sessionKey)
  }, [sessionKey])

  const retry = useCallback(() => {
    if (sessionKey) setRequestedForSession(sessionKey)
    setAttempt((value) => value + 1)
  }, [sessionKey])

  const value = useMemo(
    () => ({
      sections: visibleAdminSections(current),
      capabilities: current,
      probing: shouldProbe && current === null,
      ensureProbed,
      retry,
    }),
    [current, shouldProbe, ensureProbed, retry],
  )

  return <AdminSectionsContext.Provider value={value}>{children}</AdminSectionsContext.Provider>
}
