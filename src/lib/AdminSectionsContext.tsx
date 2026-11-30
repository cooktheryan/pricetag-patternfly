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

function AdminSectionsInner({
  isSuperAdmin,
  children,
}: {
  isSuperAdmin: boolean
  children: ReactNode
}) {
  const { pathname } = useLocation()
  const onAdmin = isAdminPath(pathname)
  const [requested, setRequested] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [capabilities, setCapabilities] = useState<AdminCapabilities | null>(null)
  const [probeFailed, setProbeFailed] = useState(false)

  const shouldProbe = isSuperAdmin && (onAdmin || requested)

  useEffect(() => {
    if (!shouldProbe) return
    const controller = new AbortController()
    void probeAdminCapabilities(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setCapabilities(next)
          setProbeFailed(false)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setProbeFailed(true)
        }
      })
    return () => controller.abort()
  }, [shouldProbe, attempt])

  const ensureProbed = useCallback(() => {
    if (isSuperAdmin) setRequested(true)
  }, [isSuperAdmin])

  const retry = useCallback(() => {
    if (!isSuperAdmin) return
    setRequested(true)
    setCapabilities(null)
    setProbeFailed(false)
    setAttempt((n) => n + 1)
  }, [isSuperAdmin])

  const value = useMemo(
    () => ({
      sections: visibleAdminSections(capabilities),
      probing: shouldProbe && capabilities === null && !probeFailed,
      probeFailed,
      ensureProbed,
      retry,
    }),
    [capabilities, shouldProbe, probeFailed, ensureProbed, retry],
  )

  return <AdminSectionsContext.Provider value={value}>{children}</AdminSectionsContext.Provider>
}

/**
 * Probes managed admin endpoint availability lazily per super-admin session —
 * only once the user visits `/admin` or expands the Admin sidebar section — and
 * shares the result between `AppShell` and `AdminPage`. Keyed by session identity
 * so logout or impersonation switches discard previous probe state cleanly.
 */
export function AdminSectionsProvider({ children }: { children: ReactNode }) {
  const { who } = useSession()
  const isSuperAdmin = who?.isSuperAdmin === true
  const sessionKey = isSuperAdmin
    ? `${who.user}\0${who.impersonating === true}\0${who.real_user}`
    : 'non-admin'

  return (
    <AdminSectionsInner key={sessionKey} isSuperAdmin={isSuperAdmin}>
      {children}
    </AdminSectionsInner>
  )
}
