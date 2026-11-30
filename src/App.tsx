import { Component, lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import { Link, Navigate, Outlet, Route, Routes } from 'react-router'
import { Bullseye, Button, EmptyState, EmptyStateBody, Spinner } from '@patternfly/react-core'
import { homePathFor, SessionProvider, useSession } from './lib/session'
import { AdminSectionsProvider } from './lib/AdminSectionsContext'
import { AppShell } from './components/AppShell'

const loadAuxModule = () => import('./pages/AuxPages')

const LoginPage = lazy(() => import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })))
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })),
)
const ManagerPage = lazy(() =>
  import('./pages/ManagerPage').then((m) => ({ default: m.ManagerPage })),
)
const KeysPage = lazy(() => import('./pages/KeysPage').then((m) => ({ default: m.KeysPage })))
const KeysUnavailablePage = lazy(() =>
  loadAuxModule().then((m) => ({ default: m.KeysUnavailablePage })),
)
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })))
const RoutingPage = lazy(() =>
  import('./pages/RoutingPage').then((m) => ({ default: m.RoutingPage })),
)
const AccountPage = lazy(() =>
  import('./pages/AccountPage').then((m) => ({ default: m.AccountPage })),
)
const WelcomePage = lazy(() => loadAuxModule().then((m) => ({ default: m.WelcomePage })))
const ComingSoonPage = lazy(() => loadAuxModule().then((m) => ({ default: m.ComingSoonPage })))
const BlockedPage = lazy(() => loadAuxModule().then((m) => ({ default: m.BlockedPage })))

function RouteFallback() {
  return (
    <Bullseye>
      <Spinner size="xl" aria-label="Loading page" />
    </Bullseye>
  )
}

/**
 * Catch lazy chunk load failures (for example after a deployment replaces old
 * hashed bundles) and offer a clean full-page reload instead of a blank view.
 */
class RouteErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  render() {
    if (this.state.hasError) {
      return (
        <Bullseye>
          <EmptyState titleText="This page could not be loaded" headingLevel="h2">
            <EmptyStateBody>
              The application may have been updated in the background. Reload to fetch the latest
              version.
            </EmptyStateBody>
            <Button variant="primary" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </EmptyState>
        </Bullseye>
      )
    }
    return this.props.children
  }
}

function SessionErrorView({ onRetry }: { onRetry: () => void }) {
  return (
    <Bullseye>
      <EmptyState titleText="Cannot reach the gateway" icon={undefined} headingLevel="h2">
        <EmptyStateBody>
          The usage service did not answer. Your session was kept; retry to continue.
        </EmptyStateBody>
        <Button variant="primary" onClick={onRetry}>
          Retry
        </Button>
      </EmptyState>
    </Bullseye>
  )
}

/** Gate shell routes on an established gateway session. */
function RequireSession() {
  const { who, status, refresh } = useSession()

  if (status === 'loading') {
    return (
      <Bullseye>
        <Spinner size="xl" />
      </Bullseye>
    )
  }
  if (status === 'error') {
    return <SessionErrorView onRetry={() => void refresh()} />
  }
  if (!who?.user) {
    return <Navigate to="/login" replace />
  }
  return (
    <AdminSectionsProvider>
      <AppShell>
        <Suspense fallback={<RouteFallback />}>
          <Outlet />
        </Suspense>
      </AppShell>
    </AdminSectionsProvider>
  )
}

/**
 * Route-level role guard, mirroring the legacy RequireSuperAdmin behavior:
 * privileged pages bounce unauthorized (but signed-in) users to their role's
 * home instead of relying on sidebar visibility.
 */
function RequireRole({
  allow,
  redirectTo,
  children,
}: {
  allow: (who: NonNullable<ReturnType<typeof useSession>['who']>) => boolean
  redirectTo?: string
  children: React.ReactNode
}) {
  const { who } = useSession()
  if (!who || !allow(who)) {
    return <Navigate to={redirectTo ?? homePathFor(who)} replace />
  }
  return <>{children}</>
}

/**
 * The standalone `/management` key surface requires the key service to be
 * enabled (`whoami.keyServiceEnabled`). Rendered inside `RequireSession`,
 * which already wraps the outlet in `AppShell`.
 */
function RequireKeyService({ children }: { children: React.ReactNode }) {
  const { who } = useSession()
  if (!who?.keyServiceEnabled) {
    return <KeysUnavailablePage />
  }
  return <>{children}</>
}

/**
 * "/" lands the user on their role's home (legacy loginDestination logic):
 * administrators get the org-wide usage dashboard, managers get `/manager`,
 * everyone else their personal account page. Signed-out users flow through the
 * session gate to the login page.
 */
function LandingRedirect() {
  const { who, status, refresh } = useSession()

  if (status === 'authed') {
    return <Navigate to={homePathFor(who)} replace />
  }
  if (status === 'unauthed') {
    return <Navigate to="/login" replace />
  }
  if (status === 'error') {
    return <SessionErrorView onRetry={() => void refresh()} />
  }
  return (
    <Bullseye>
      <Spinner size="xl" />
    </Bullseye>
  )
}

function NotFoundPage() {
  return (
    <Bullseye>
      <EmptyState titleText="Page not found" headingLevel="h2">
        <EmptyStateBody>
          The page you requested does not exist. <Link to="/">Return home</Link>.
        </EmptyStateBody>
      </EmptyState>
    </Bullseye>
  )
}

export default function App() {
  return (
    <SessionProvider>
      <RouteErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route element={<RequireSession />}>
              <Route
                path="/dashboard"
                element={
                  // Legacy: the org-wide usage page is administrator-only;
                  // non-admins are redirected to their role's home.
                  <RequireRole allow={(who) => who.isAdmin || who.isSuperAdmin}>
                    <DashboardPage />
                  </RequireRole>
                }
              />
              <Route
                path="/manager"
                element={
                  <RequireRole allow={(who) => who.isManager || who.isSuperAdmin}>
                    <ManagerPage />
                  </RequireRole>
                }
              />
              <Route
                path="/management"
                element={
                  <RequireKeyService>
                    <KeysPage />
                  </RequireKeyService>
                }
              />
              <Route
                path="/routing"
                element={
                  // UX gate only; the gateway enforces RequirePartnerSuperAdmin
                  // independently on /api/v1/admin/{models,providers,config,models/*/weights}.
                  <RequireRole allow={(who) => who.isSuperAdmin}>
                    <RoutingPage />
                  </RequireRole>
                }
              />
              <Route
                path="/admin"
                element={
                  <RequireRole allow={(who) => who.isSuperAdmin}>
                    <AdminPage />
                  </RequireRole>
                }
              />
              <Route
                path="/admin/:section"
                element={
                  <RequireRole allow={(who) => who.isSuperAdmin}>
                    <AdminPage />
                  </RequireRole>
                }
              />
              <Route path="/account" element={<AccountPage />} />
            </Route>
            <Route path="/welcome" element={<WelcomePage />} />
            <Route path="/coming-soon" element={<ComingSoonPage />} />
            <Route path="/blocked" element={<BlockedPage />} />
            <Route path="/" element={<LandingRedirect />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </RouteErrorBoundary>
    </SessionProvider>
  )
}
